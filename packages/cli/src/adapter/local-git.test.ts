import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { materializeScenario, scenario03 } from '@reviewdebt/fixtures';
import type { FixtureScenario } from '@reviewdebt/fixtures';
import { buildLocalContext, resolveNumstatPath } from './local-git.js';

let root: string;

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-local-git-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function materialize(scenario: FixtureScenario, name: string) {
  const dir = join(root, name);
  const refs = await materializeScenario(scenario, dir);
  return { dir, ...refs };
}

const tinyScenario: FixtureScenario = {
  id: 'tiny',
  description: 'minimal scenario used to exercise local-git adapter',
  context: {} as never,
  expectedFindings: { scoreBand: 'low', firingChecks: [], scoreRange: [0, 0] },
};

describe('buildLocalContext', () => {
  it('reports CI as unavailable in local mode (never missing)', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'README.md', content: '# base\n' }],
        headFiles: [{ path: 'README.md', content: '# base\n## head\n' }],
      },
      'ci-unavailable',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    expect(ctx.ciOverallStatus).toBe('unavailable');
    expect(ctx.ciChecks).toEqual([]);
  });

  it('classifies added/modified/deleted file statuses correctly', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [
          { path: 'modify.ts', content: 'export const a = 1;\n' },
          { path: 'remove.ts', content: 'export const r = 1;\n' },
        ],
        headFiles: [
          { path: 'modify.ts', content: 'export const a = 2;\n' },
          { path: 'added.ts', content: 'export const x = 3;\n' },
        ],
        deletedFiles: ['remove.ts'],
      },
      'add-mod-del',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    const byPath = new Map(ctx.changedFiles.map((f) => [f.path, f]));
    expect(byPath.get('added.ts')?.status).toBe('added');
    expect(byPath.get('modify.ts')?.status).toBe('modified');
    expect(byPath.get('remove.ts')?.status).toBe('deleted');
  });

  it('detects renames and exposes previousPath', async () => {
    const longContent = Array.from({ length: 30 }, (_, i) => `export const a${i} = ${i};`).join(
      '\n',
    );
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'src/a.ts', content: longContent + '\n' }],
        renamedFiles: [
          { from: 'src/a.ts', to: 'src/b.ts', content: longContent + '\n// new line\n' },
        ],
      },
      'rename',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    const renamed = ctx.changedFiles.find((f) => f.path === 'src/b.ts');
    expect(renamed?.status).toBe('renamed');
    expect(renamed?.previousPath).toBe('src/a.ts');
  });

  it('counts added/deleted lines for a modified text file', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'a.ts', content: 'line1\nline2\nline3\n' }],
        headFiles: [{ path: 'a.ts', content: 'line1\nline2\nline3\nline4\nline5\n' }],
      },
      'numstat',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    const file = ctx.changedFiles.find((f) => f.path === 'a.ts');
    expect(file?.addedLines).toBe(2);
    expect(file?.deletedLines).toBe(0);
    expect(file?.isBinary).toBe(false);
  });

  it('marks binary files with isBinary=true and zero added/deleted', async () => {
    const dir = join(root, 'binary');
    await fs.mkdir(dir, { recursive: true });
    const { simpleGit: sg } = await import('simple-git');
    const g = sg({ baseDir: dir, allowConfig: ['commit.gpgsign'] });
    await g.init(['--initial-branch=main']);
    await g.addConfig('user.email', 'fixture@example.com', false, 'local');
    await g.addConfig('user.name', 'Fixture Bot', false, 'local');
    await g.addConfig('commit.gpgsign', 'false', false, 'local');
    // Base: one text file.
    await fs.writeFile(join(dir, 'README.md'), '# base\n');
    await g.add('.');
    await g.commit('base');
    const baseRef = (await g.revparse(['HEAD'])).trim();
    // Head: add a binary file (random bytes).
    await g.checkoutLocalBranch('pr/fixture');
    const bin = Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 7, 7, 0, 0]);
    await fs.writeFile(join(dir, 'icon.bin'), bin);
    await g.add('.');
    await g.commit('add binary');
    const headRef = (await g.revparse(['HEAD'])).trim();

    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    const f = ctx.changedFiles.find((x) => x.path === 'icon.bin');
    expect(f?.isBinary).toBe(true);
    expect(f?.addedLines).toBe(0);
    expect(f?.deletedLines).toBe(0);
    // Its fileDiff should have isBinary=true and empty patch.
    const d = ctx.fileDiffs.find((x) => x.path === 'icon.bin');
    expect(d?.isBinary).toBe(true);
    expect(d?.patch).toBe('');
  });

  it('sorts changedFiles and fileDiffs lexicographically by path', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'README.md', content: '# base\n' }],
        headFiles: [
          { path: 'zeta.ts', content: 'z\n' },
          { path: 'alpha.ts', content: 'a\n' },
          { path: 'mu.ts', content: 'm\n' },
        ],
      },
      'sort',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    const paths = ctx.changedFiles.map((f) => f.path).filter((p) => p !== 'README.md');
    expect(paths).toEqual(['alpha.ts', 'mu.ts', 'zeta.ts']);
    expect(ctx.fileDiffs.map((d) => d.path)).toEqual(ctx.changedFiles.map((f) => f.path));
  });

  it('flags generated paths via isGenerated', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'README.md', content: '# base\n' }],
        headFiles: [
          { path: 'dist/output.js', content: '// generated\n' },
          { path: 'src/handwritten.ts', content: 'export const x = 1;\n' },
        ],
      },
      'generated',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    const distFile = ctx.changedFiles.find((f) => f.path === 'dist/output.js');
    const srcFile = ctx.changedFiles.find((f) => f.path === 'src/handwritten.ts');
    expect(distFile?.isGenerated).toBe(true);
    expect(srcFile?.isGenerated).toBe(false);
  });

  it('captures commit metadata between base and head', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'README.md', content: '# base\n' }],
        headFiles: [{ path: 'README.md', content: '# base\n## head\n' }],
        headCommitMessage: 'feat: nice change\n\nDetails here.',
      },
      'commits',
    );
    const ctx = await buildLocalContext({ cwd: dir, baseRef, headRef });
    expect(ctx.commits.length).toBe(1);
    const c = ctx.commits[0]!;
    expect(c.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(c.message).toContain('feat: nice change');
    expect(c.authorEmail).toBe('fixture@example.com');
  });

  it('parses linked issues from the PR body and commit messages', async () => {
    const { dir, baseRef, headRef } = await materialize(
      {
        ...tinyScenario,
        baseFiles: [{ path: 'README.md', content: '# base\n' }],
        headFiles: [{ path: 'README.md', content: '# base\n## head\n' }],
        headCommitMessage: 'fix: rounding (closes #42)',
      },
      'linked-issues',
    );
    const ctx = await buildLocalContext({
      cwd: dir,
      baseRef,
      headRef,
      prBody: 'Implements #7 and references #99.',
    });
    const numbers = ctx.linkedIssues.map((i) => i.number).sort((a, b) => a - b);
    expect(numbers).toContain(7);
    expect(numbers).toContain(42);
    expect(numbers).toContain(99);
    const bodySources = ctx.linkedIssues.filter((i) => i.source === 'pr-body').map((i) => i.number);
    expect(bodySources).toContain(7);
    expect(bodySources).toContain(99);
    expect(ctx.linkedIssues.find((i) => i.number === 42)?.source).toBe('commit-message');
  });

  it('builds a PullRequestContext that the scan engine can consume', async () => {
    const { dir, baseRef, headRef } = await materialize(scenario03, 'engine-consume');
    const ctx = await buildLocalContext({
      cwd: dir,
      baseRef,
      headRef,
      prTitle: scenario03.prTitle,
      prBody: scenario03.prBody,
    });
    const { scan, defaultConfig, builtinChecks } = await import('@reviewdebt/core');
    const report = scan({ context: ctx, config: defaultConfig(), checks: builtinChecks });
    // scenario03 (source-no-tests) → missing-tests should fire, score in low band.
    const firing = new Set(report.checkResults.map((r) => r.id));
    expect(firing.has('missing-tests')).toBe(true);
    expect(report.admissibility).toBe('low');
  });
});

describe('resolveNumstatPath', () => {
  it('returns a plain path unchanged', () => {
    expect(resolveNumstatPath('src/foo.ts')).toBe('src/foo.ts');
  });

  it('resolves brace-collapse rename to the new path', () => {
    expect(resolveNumstatPath('src/{old.ts => new.ts}')).toBe('src/new.ts');
  });

  it('resolves brace-collapse with embedded directory rename', () => {
    expect(resolveNumstatPath('src/{utils/old => utils/new}/foo.ts')).toBe(
      'src/utils/new/foo.ts',
    );
  });

  it('resolves brace-collapse when the new portion is empty (file moves OUT of a subdirectory)', () => {
    // This is the latent bug. `src/utils/helpers/foo.ts` → `src/foo.ts` produces
    // `src/{utils/helpers => }/foo.ts` in --numstat -M output. The correct new
    // path is `src/foo.ts`, not `}/foo.ts`.
    expect(resolveNumstatPath('src/{utils/helpers => }/foo.ts')).toBe('src/foo.ts');
  });

  it('resolves brace-collapse when the old portion would be empty (file moves INTO a subdirectory)', () => {
    // Symmetric to the above: `src/foo.ts` → `src/utils/helpers/foo.ts` produces
    // `src/{ => utils/helpers}/foo.ts`.
    expect(resolveNumstatPath('src/{ => utils/helpers}/foo.ts')).toBe(
      'src/utils/helpers/foo.ts',
    );
  });

  it('resolves a plain " => " rename without braces', () => {
    expect(resolveNumstatPath('old/path.ts => new/path.ts')).toBe('new/path.ts');
  });

  it('does NOT use the " => " fallback when braces are also present (defensive)', () => {
    // If a malformed brace path slips through, the fallback should not corrupt it.
    // Without the guard, this would slice at " => " and produce something like
    // `bad}/foo.ts`. With the guard, the path is returned as-is.
    const malformed = 'src/{unbalanced => bad/foo.ts';
    expect(resolveNumstatPath(malformed)).toBe(malformed);
  });

  it('trims surrounding whitespace from raw numstat input', () => {
    expect(resolveNumstatPath('  src/foo.ts  ')).toBe('src/foo.ts');
  });
});
