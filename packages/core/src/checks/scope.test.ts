import { describe, it, expect } from 'vitest';
import { scopeCheck } from './scope.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, LinkedIssue, PullRequestContext } from '../types/context.js';

function ctx(opts: {
  prTitle?: string;
  paths?: string[];
  linkedIssues?: LinkedIssue[];
} = {}): PullRequestContext {
  const files: ChangedFile[] = (opts.paths ?? []).map((p) => ({
    path: p,
    status: 'modified',
    addedLines: 1,
    deletedLines: 0,
    isBinary: false,
    isGenerated: false,
  }));
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: files,
    fileDiffs: [],
    commits: [],
    prTitle: opts.prTitle ?? '',
    prBody: '',
    prLabels: [],
    prBranchName: '',
    linkedIssues: opts.linkedIssues ?? [],
    ciChecks: [],
    ciOverallStatus: 'unavailable',
    repositoryMetadata: {},
    ignoredPathCount: 0,
  };
}

const issue: LinkedIssue = { number: 1, raw: '#1', source: 'pr-body' };

describe('scopeCheck', () => {
  it('returns null when no linked issue is present (no signal)', () => {
    const r = scopeCheck.run(
      ctx({ prTitle: 'Fix auth bug', paths: ['src/billing/x.ts'] }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('returns null when overlap is healthy (>=30%)', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'Fix auth login bug',
        paths: ['src/auth/login.ts', 'src/auth/session.ts', 'src/auth/cookies.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('fires +5 when overlap < 30% but >= 10%', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'auth bug',
        paths: ['src/auth/a.ts', 'src/billing/b.ts', 'src/billing/c.ts', 'src/billing/d.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    // 1 of 4 files matches "auth" → overlap = 0.25 → +5
    expect(r?.scoreImpact).toBe(5);
    expect(r?.severity).toBe('medium');
  });

  it('fires +10 when overlap < 10%', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'auth issue',
        paths: Array.from({ length: 20 }, (_, i) => `src/billing/f${i}.ts`),
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    // 0 of 20 files match → overlap = 0 < 0.1 → +10
    expect(r?.scoreImpact).toBe(10);
    expect(r?.severity).toBe('high');
  });

  it('returns null when title tokens are all stop-words (no signal)', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'fix bug',
        paths: ['src/billing/x.ts', 'src/billing/y.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    // "fix" and "bug" are stop-words; tokens are empty → null
    expect(r).toBeNull();
  });

  it('drops short tokens (<3 chars) from title', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'go to db',
        paths: ['src/billing/x.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    // "go", "to", "db" all < 3 chars → no tokens → null
    expect(r).toBeNull();
  });

  it('matches by tokenizing file paths (segments + extensions stripped)', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'authentication overhaul',
        paths: ['src/authentication/session.ts', 'src/billing/x.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    // 1 of 2 files matches "authentication" → overlap 0.5 → null (healthy)
    expect(r).toBeNull();
  });

  it('attaches overlap, matched, total to evidence meta', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'auth bug',
        paths: ['src/auth/a.ts', 'src/billing/b.ts', 'src/billing/c.ts', 'src/billing/d.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    const evidence = r?.evidence[0];
    expect(evidence?.meta?.overlap).toBe(0.25);
    expect(evidence?.meta?.matched).toBe(1);
    expect(evidence?.meta?.total).toBe(4);
  });

  it('uses neutral wording (no "wrong"/"incorrect")', () => {
    const r = scopeCheck.run(
      ctx({
        prTitle: 'auth bug',
        paths: ['src/billing/x.ts'],
        linkedIssues: [issue],
      }),
      defaultConfig(),
    );
    const allText = [r?.explanation, r?.reviewerAction, r?.authorAction, ...(r?.evidence.map((e) => e.detail) ?? [])].join(' ').toLowerCase();
    expect(allText).not.toContain('wrong');
    expect(allText).not.toContain('incorrect');
    expect(allText).toContain('possible scope expansion');
  });

  it('produces identical output for identical input (determinism)', () => {
    const input = {
      prTitle: 'auth bug',
      paths: ['src/billing/a.ts', 'src/billing/b.ts'],
      linkedIssues: [issue],
    };
    const a = scopeCheck.run(ctx(input), defaultConfig());
    const b = scopeCheck.run(ctx(input), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: scoreCap caps and enabled=false skips', () => {
    const cfg = defaultConfig();
    cfg.checks['scope'] = { enabled: true, scoreCap: 4 };
    const r1 = scan({
      context: ctx({
        prTitle: 'auth issue',
        paths: Array.from({ length: 20 }, (_, i) => `src/billing/f${i}.ts`),
        linkedIssues: [issue],
      }),
      config: cfg,
      checks: [scopeCheck],
    });
    expect(r1.reviewDebtScore).toBe(4);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'scope');
    expect(entry?.rawImpact).toBe(10);
    expect(entry?.capped).toBe(true);

    cfg.checks['scope'] = { enabled: false };
    const r2 = scan({
      context: ctx({
        prTitle: 'auth issue',
        paths: ['src/billing/x.ts'],
        linkedIssues: [issue],
      }),
      config: cfg,
      checks: [scopeCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
  });
});
