import { describe, it, expect } from 'vitest';
import { reviewConcentrationCheck } from './review-concentration.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, PullRequestContext } from '../types/context.js';

function ctx(files: ChangedFile[]): PullRequestContext {
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: files,
    fileDiffs: [],
    commits: [],
    prTitle: '',
    prBody: '',
    prLabels: [],
    prBranchName: '',
    linkedIssues: [],
    ciChecks: [],
    ciOverallStatus: 'unavailable',
    repositoryMetadata: {},
    ignoredPathCount: 0,
  };
}

function file(path: string, added: number): ChangedFile {
  return {
    path,
    status: 'modified',
    addedLines: added,
    deletedLines: 0,
    isBinary: false,
    isGenerated: false,
  };
}

describe('reviewConcentrationCheck', () => {
  it('returns null for small focused PR', () => {
    expect(reviewConcentrationCheck.run(ctx([file('src/a.ts', 10)]), defaultConfig())).toBeNull();
  });

  it('returns null when single file has exactly 300 added lines (boundary)', () => {
    // 300 is NOT > 300; threshold is strict.
    expect(reviewConcentrationCheck.run(ctx([file('src/big.ts', 300)]), defaultConfig())).toBeNull();
  });

  it('+5 when a single file has > 300 added lines', () => {
    const r = reviewConcentrationCheck.run(ctx([file('src/big.ts', 400)]), defaultConfig());
    expect(r?.scoreImpact).toBe(5);
  });

  it('+5 when > 5 unrelated top-level directories touched', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f'].map((d) => file(`${d}/foo.ts`, 1));
    expect(reviewConcentrationCheck.run(ctx(files), defaultConfig())?.scoreImpact).toBe(5);
  });

  it('returns null when exactly 5 top-level directories touched (boundary)', () => {
    // 5 is NOT > 5; threshold is strict.
    const files = ['a', 'b', 'c', 'd', 'e'].map((d) => file(`${d}/foo.ts`, 1));
    expect(reviewConcentrationCheck.run(ctx(files), defaultConfig())).toBeNull();
  });

  it('caps at 8 when both triggers fire', () => {
    const files = [
      file('src/big.ts', 400),
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((d) => file(`${d}/x.ts`, 1)),
    ];
    expect(reviewConcentrationCheck.run(ctx(files), defaultConfig())?.scoreImpact).toBe(8);
  });

  it('picks the largest file when multiple qualify as oversized', () => {
    const files = [file('src/a.ts', 350), file('src/b.ts', 700), file('src/c.ts', 500)];
    const r = reviewConcentrationCheck.run(ctx(files), defaultConfig());
    const evidence = r?.evidence.find((e) => e.kind === 'single-large-file');
    expect(evidence?.path).toBe('src/b.ts');
    expect(evidence?.meta?.addedLines).toBe(700);
  });

  it('records dirCount in wide-spread evidence meta', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((d) => file(`${d}/x.ts`, 1));
    const r = reviewConcentrationCheck.run(ctx(files), defaultConfig());
    const evidence = r?.evidence.find((e) => e.kind === 'wide-spread');
    expect(evidence?.meta?.dirCount).toBe(7);
  });

  it('handles paths with empty top-level segment (no leading slash)', () => {
    // Edge case: 'a.ts' has no slash; first segment is 'a.ts', not empty.
    const files = [file('a.ts', 5), file('b.ts', 5), file('c.ts', 5), file('d.ts', 5), file('e.ts', 5), file('f.ts', 5)];
    const r = reviewConcentrationCheck.run(ctx(files), defaultConfig());
    // 6 distinct top-level "directories" (each is the file itself) > 5 → +5
    expect(r?.scoreImpact).toBe(5);
  });

  it('produces identical output for identical input (determinism)', () => {
    const files = [file('src/big.ts', 400), file('a/x.ts', 1), file('b/y.ts', 1), file('c/z.ts', 1), file('d/w.ts', 1), file('e/v.ts', 1), file('f/u.ts', 1)];
    const a = reviewConcentrationCheck.run(ctx(files), defaultConfig());
    const b = reviewConcentrationCheck.run(ctx(files), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: scoreCap and enabled=false', () => {
    const cfg = defaultConfig();
    cfg.checks['review-concentration'] = { enabled: true, scoreCap: 3 };
    const r1 = scan({
      context: ctx([file('src/big.ts', 400)]),
      config: cfg,
      checks: [reviewConcentrationCheck],
    });
    expect(r1.reviewDebtScore).toBe(3);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'review-concentration');
    expect(entry?.rawImpact).toBe(5);
    expect(entry?.capped).toBe(true);

    cfg.checks['review-concentration'] = { enabled: false };
    const r2 = scan({
      context: ctx([file('src/big.ts', 400)]),
      config: cfg,
      checks: [reviewConcentrationCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
  });
});
