import { describe, it, expect } from 'vitest';
import { missingTestsCheck } from './missing-tests.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, PullRequestContext } from '../types/context.js';

function ctx(paths: string[]): PullRequestContext {
  const files: ChangedFile[] = paths.map((p) => ({
    path: p,
    status: 'modified',
    addedLines: 5,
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

describe('missingTestsCheck', () => {
  it('returns null when no source files changed (README, etc.)', () => {
    expect(missingTestsCheck.run(ctx(['README.md', 'docs/usage.md']), defaultConfig())).toBeNull();
  });

  it('returns null when source and tests change at healthy ratio', () => {
    const r = missingTestsCheck.run(
      ctx(['src/foo.ts', 'src/bar.ts', 'tests/foo.test.ts', 'tests/bar.test.ts']),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('fires +12 when source changed and no tests changed', () => {
    const r = missingTestsCheck.run(ctx(['src/foo.ts', 'src/bar.ts']), defaultConfig());
    expect(r?.scoreImpact).toBe(12);
    expect(r?.severity).toBe('medium');
  });

  it('fires +5 when source/test ratio > 5:1', () => {
    const r = missingTestsCheck.run(
      ctx([
        'src/a.ts',
        'src/b.ts',
        'src/c.ts',
        'src/d.ts',
        'src/e.ts',
        'src/f.ts',
        'src/g.ts', // 7 source files
        'tests/a.test.ts', // 1 test file → ratio 7:1
      ]),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(5);
    expect(r?.severity).toBe('low');
  });

  it('recognizes __tests__ pattern', () => {
    const r = missingTestsCheck.run(
      ctx(['src/foo.ts', 'src/__tests__/foo.test.ts']),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('recognizes spec pattern', () => {
    const r = missingTestsCheck.run(
      ctx(['src/foo.ts', 'src/foo.spec.ts']),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('recognizes src/test/** pattern', () => {
    const r = missingTestsCheck.run(
      ctx(['src/foo.ts', 'src/test/foo.test.ts']),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('attaches missing-tests evidence kind', () => {
    const r = missingTestsCheck.run(ctx(['src/foo.ts']), defaultConfig());
    expect(r?.evidence.some((e) => e.kind === 'missing-tests')).toBe(true);
  });

  it('exposes sourceCount and testCount in evidence meta', () => {
    const r = missingTestsCheck.run(ctx(['src/a.ts', 'src/b.ts', 'src/c.ts']), defaultConfig());
    const evidence = r?.evidence[0];
    expect(evidence?.meta?.sourceCount).toBe(3);
    expect(evidence?.meta?.testCount).toBe(0);
  });

  it('recognizes Python test files via spec pattern', () => {
    const r = missingTestsCheck.run(
      ctx(['src/app.py', 'tests/test_app.py']),
      defaultConfig(),
    );
    // tests/test_app.py — does it match any default test pattern?
    // Defaults include '**/tests/**' which should match 'tests/test_app.py'.
    expect(r).toBeNull();
  });

  it('produces identical output for identical input (determinism)', () => {
    const a = missingTestsCheck.run(ctx(['src/foo.ts']), defaultConfig());
    const b = missingTestsCheck.run(ctx(['src/foo.ts']), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: scoreCap caps and enabled=false skips', () => {
    const cfg = defaultConfig();
    cfg.checks['missing-tests'] = { enabled: true, scoreCap: 6 };
    const r1 = scan({
      context: ctx(['src/foo.ts']),
      config: cfg,
      checks: [missingTestsCheck],
    });
    expect(r1.reviewDebtScore).toBe(6);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'missing-tests');
    expect(entry?.rawImpact).toBe(12);
    expect(entry?.appliedImpact).toBe(6);
    expect(entry?.capped).toBe(true);

    cfg.checks['missing-tests'] = { enabled: false };
    const r2 = scan({
      context: ctx(['src/foo.ts']),
      config: cfg,
      checks: [missingTestsCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
    expect(r2.checkResults.find((c) => c.id === 'missing-tests')).toBeUndefined();
  });

  it('supports custom testPathPatterns (additive over defaults)', () => {
    const cfg = defaultConfig();
    cfg.testPathPatterns = [...cfg.testPathPatterns, '**/integration/**'];
    const r = missingTestsCheck.run(
      ctx(['src/foo.ts', 'integration/foo-flow.ts']),
      cfg,
    );
    expect(r).toBeNull();
  });
});
