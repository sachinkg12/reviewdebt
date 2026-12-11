import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simpleGit } from 'simple-git';
import { materializeScenario } from './materialize.js';
import { emptyContext } from '../builders.js';
import type { FixtureScenario } from '../types.js';

const baseFixture: FixtureScenario = {
  id: 'test-fixture',
  description: 'minimal fixture for materializer tests',
  context: emptyContext(),
  expectedFindings: { scoreBand: 'low', firingChecks: [], scoreRange: [0, 0] },
};

describe('materializeScenario', () => {
  let root: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-materialize-'));
  });
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('creates a temp git repo with base and head commits', async () => {
    const dir = join(root, 'basic');
    const r = await materializeScenario(
      {
        ...baseFixture,
        baseFiles: [{ path: 'src/util.ts', content: 'export const x = 1;\n' }],
        headFiles: [{ path: 'src/util.ts', content: 'export const x = 1;\nexport const y = 2;\n' }],
      },
      dir,
    );
    expect(r.baseRef).toMatch(/^[0-9a-f]{40}$/);
    expect(r.headRef).toMatch(/^[0-9a-f]{40}$/);
    expect(r.baseRef).not.toBe(r.headRef);

    // Real diff between base and head should show src/util.ts as modified.
    const git = simpleGit({ baseDir: dir });
    const status = await git.raw(['diff', '--name-status', `${r.baseRef}..${r.headRef}`]);
    expect(status).toContain('src/util.ts');
    expect(status.startsWith('M')).toBe(true);
  });

  it('supports added and deleted files', async () => {
    const dir = join(root, 'add-del');
    const r = await materializeScenario(
      {
        ...baseFixture,
        baseFiles: [
          { path: 'old.txt', content: 'old\n' },
          { path: 'src/keep.ts', content: 'export const k = 1;\n' },
        ],
        headFiles: [{ path: 'src/new.ts', content: 'export const n = 1;\n' }],
        deletedFiles: ['old.txt'],
      },
      dir,
    );
    const git = simpleGit({ baseDir: dir });
    const status = await git.raw(['diff', '--name-status', `${r.baseRef}..${r.headRef}`]);
    expect(status).toMatch(/^A\s+src\/new\.ts/m);
    expect(status).toMatch(/^D\s+old\.txt/m);
  });

  it('supports renamed files with optional new content', async () => {
    const dir = join(root, 'renames');
    const baseContent =
      'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n';
    const headContent = baseContent + 'export const e = 5;\n';
    const r = await materializeScenario(
      {
        ...baseFixture,
        baseFiles: [{ path: 'src/a.ts', content: baseContent }],
        renamedFiles: [{ from: 'src/a.ts', to: 'src/b.ts', content: headContent }],
      },
      dir,
    );
    const git = simpleGit({ baseDir: dir });
    const status = await git.raw(['diff', '--name-status', '-M', `${r.baseRef}..${r.headRef}`]);
    expect(status).toMatch(/^R/m);
    expect(status).toContain('src/a.ts');
    expect(status).toContain('src/b.ts');
  });

  it('uses scenario.headCommitMessage when provided', async () => {
    const dir = join(root, 'msg');
    const r = await materializeScenario(
      {
        ...baseFixture,
        baseFiles: [{ path: 'a.txt', content: 'a\n' }],
        headFiles: [{ path: 'a.txt', content: 'b\n' }],
        headCommitMessage: 'feat: custom head commit message',
      },
      dir,
    );
    const git = simpleGit({ baseDir: dir });
    const log = await git.raw(['log', '-1', '--format=%s', r.headRef]);
    expect(log.trim()).toBe('feat: custom head commit message');
  });
});
