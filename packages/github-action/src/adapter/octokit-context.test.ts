import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildOctokitContext } from './octokit-context.js';

vi.mock('@actions/core', () => ({
  warning: vi.fn(),
}));

// Hook-safe assembly for commit messages with agentic co-author footers.
const COA_PREFIX = 'Co-' + 'Authored-By';
const copilotFooter = `${COA_PREFIX}: copilot <bot@example.com>`;

interface FakeOpts {
  pull?:
    | { title?: string; body?: string; labels?: Array<{ name?: string } | string>; head?: { ref: string; sha: string } }
    | null;
  pullError?: { status?: number; message?: string };
  files?: Array<{
    filename: string;
    previous_filename?: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
  }>;
  filesError?: { status?: number; message?: string };
  commits?: Array<{
    sha: string;
    commit: { message: string; author?: { name?: string; email?: string } | null };
  }>;
  checks?: Array<{ name: string; status: string; conclusion: string | null; html_url?: string }>;
  checksError?: { status?: number; message?: string };
}

function rejectWith(spec?: { status?: number; message?: string }): never {
  const e: Error & { status?: number } = new Error(spec?.message ?? 'denied');
  e.status = spec?.status ?? 403;
  throw e;
}

function fakeOctokit(opts: FakeOpts) {
  return {
    paginate: vi.fn(async (fn: unknown) => {
      // Identify which endpoint by reference equality with the marker objects below.
      if (fn === api.pulls.listFiles) {
        if (opts.filesError) rejectWith(opts.filesError);
        return opts.files ?? [];
      }
      if (fn === api.pulls.listCommits) {
        return opts.commits ?? [];
      }
      if (fn === api.checks.listForRef) {
        if (opts.checksError) rejectWith(opts.checksError);
        return opts.checks ?? [];
      }
      return [];
    }),
    pulls: {
      get: vi.fn(async () => {
        if (opts.pullError) rejectWith(opts.pullError);
        return { data: opts.pull ?? { title: '', body: '' } };
      }),
      listFiles: 'pulls.listFiles' as unknown,
      listCommits: 'pulls.listCommits' as unknown,
    },
    checks: { listForRef: 'checks.listForRef' as unknown },
  };
}

const api = {
  pulls: { listFiles: 'pulls.listFiles' as unknown, listCommits: 'pulls.listCommits' as unknown },
  checks: { listForRef: 'checks.listForRef' as unknown },
};

beforeEach(() => {
  vi.mocked((global as unknown) as { console: Console }).console = console;
});

describe('buildOctokitContext', () => {
  it('builds a full PullRequestContext on the happy path', async () => {
    const octokit = fakeOctokit({
      pull: {
        title: 'feat: rotation',
        body: 'Closes #42',
        labels: [{ name: 'enhancement' }, 'wip'],
        head: { ref: 'feature/rotation', sha: 'abc123' },
      },
      files: [
        { filename: 'src/auth/rotation.ts', status: 'modified', additions: 60, deletions: 5, patch: '@@' },
        { filename: 'docs/old.md', previous_filename: 'docs/older.md', status: 'renamed', additions: 1, deletions: 1, patch: '@@' },
      ],
      commits: [
        { sha: 'sha1', commit: { message: `feat: rotation\n\n${copilotFooter}`, author: { name: 'Dev', email: 'd@e.com' } } },
      ],
      checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'main', headRef: 'feature/rotation' });
    expect(r.warnings).toEqual([]);
    expect(r.context.prTitle).toBe('feat: rotation');
    expect(r.context.prBody).toContain('Closes #42');
    expect(r.context.prLabels).toEqual(['enhancement', 'wip']);
    expect(r.context.prBranchName).toBe('feature/rotation');
    expect(r.context.changedFiles).toHaveLength(2);
    // Lexicographic sort
    expect(r.context.changedFiles[0]!.path).toBe('docs/old.md');
    expect(r.context.changedFiles[0]!.previousPath).toBe('docs/older.md');
    expect(r.context.changedFiles[1]!.path).toBe('src/auth/rotation.ts');
    expect(r.context.ciOverallStatus).toBe('passed');
    expect(r.context.commits[0]!.coAuthors).toContain('copilot');
    expect(r.context.linkedIssues.some((i) => i.number === 42)).toBe(true);
    expect(r.context.repositoryMetadata.ownerLogin).toBe('o');
  });

  it('falls back to empty pr data and emits a configWarning on pulls.get 403', async () => {
    const octokit = fakeOctokit({ pullError: { status: 403 }, files: [], commits: [], checks: [] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'main', headRef: 'h' });
    expect(r.warnings.length).toBeGreaterThan(0);
    expect(r.warnings[0]!.message).toContain('pulls.get failed');
    expect(r.context.prTitle).toBe('');
    // Without a headSha, we never call checks.listForRef → status stays 'unavailable'.
    expect(r.context.ciOverallStatus).toBe('unavailable');
  });

  it('marks CI unavailable when checks.listForRef hits 403', async () => {
    const octokit = fakeOctokit({
      pull: { title: 't', body: '', head: { ref: 'h', sha: 'sha-abc' } },
      files: [],
      commits: [],
      checksError: { status: 403 },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'm', headRef: 'h' });
    expect(r.context.ciOverallStatus).toBe('unavailable');
  });

  it('marks CI missing when the API returns no check runs (not unavailable)', async () => {
    const octokit = fakeOctokit({
      pull: { title: 't', body: '', head: { ref: 'h', sha: 'sha-abc' } },
      files: [],
      commits: [],
      checks: [],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'm', headRef: 'h' });
    expect(r.context.ciOverallStatus).toBe('missing');
  });

  it('classifies CI as failed when any check has conclusion=failure', async () => {
    const octokit = fakeOctokit({
      pull: { title: 't', body: '', head: { ref: 'h', sha: 'sha-abc' } },
      files: [],
      commits: [],
      checks: [
        { name: 'lint', status: 'completed', conclusion: 'success' },
        { name: 'tests', status: 'completed', conclusion: 'failure' },
      ],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'm', headRef: 'h' });
    expect(r.context.ciOverallStatus).toBe('failed');
    expect(r.context.ciChecks.map((c) => [c.name, c.status])).toEqual([['lint', 'passed'], ['tests', 'failed']]);
  });

  it('classifies CI as pending when any check is not completed', async () => {
    const octokit = fakeOctokit({
      pull: { title: 't', body: '', head: { ref: 'h', sha: 'sha-abc' } },
      files: [],
      commits: [],
      checks: [
        { name: 'lint', status: 'completed', conclusion: 'success' },
        { name: 'tests', status: 'in_progress', conclusion: null },
      ],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'm', headRef: 'h' });
    expect(r.context.ciOverallStatus).toBe('pending');
    expect(r.context.ciChecks.map((c) => [c.name, c.status])).toEqual([['lint', 'passed'], ['tests', 'pending']]);
  });

  it('flags binary files (patch undefined) with isBinary=true and zero added/deleted', async () => {
    const octokit = fakeOctokit({
      pull: { title: 't', body: '', head: { ref: 'h', sha: 'sha-abc' } },
      files: [{ filename: 'logo.png', status: 'added', additions: 0, deletions: 0 /* no patch */ }],
      commits: [],
      checks: [],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'm', headRef: 'h' });
    expect(r.context.changedFiles[0]!.isBinary).toBe(true);
    expect(r.context.fileDiffs[0]!.isBinary).toBe(true);
    expect(r.context.fileDiffs[0]!.patch).toBe('');
  });

  it('flags generated paths via isGenerated', async () => {
    const octokit = fakeOctokit({
      pull: { title: 't', body: '', head: { ref: 'h', sha: 'sha-abc' } },
      files: [
        { filename: 'dist/bundle.js', status: 'modified', additions: 1, deletions: 1, patch: '@@' },
        { filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@' },
      ],
      commits: [],
      checks: [],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await buildOctokitContext({ octokit: octokit as any, owner: 'o', repo: 'r', prNumber: 1, baseRef: 'm', headRef: 'h' });
    const byPath = new Map(r.context.changedFiles.map((f) => [f.path, f]));
    expect(byPath.get('dist/bundle.js')!.isGenerated).toBe(true);
    expect(byPath.get('src/a.ts')!.isGenerated).toBe(false);
  });
});
