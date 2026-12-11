import { describe, it, expect } from 'vitest';
import { scan } from './scan.js';
import { defaultConfig } from '../config/defaults.js';
import { builtinChecks } from '../checks/index.js';
import type { Check } from '../types/check.js';
import type { PullRequestContext } from '../types/context.js';

function emptyCtx(): Omit<PullRequestContext, 'ignoredPathCount'> {
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: [],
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
  };
}

const stubA: Check = {
  id: 'a-check',
  title: 'A',
  run: () => ({
    id: 'a-check',
    title: 'A',
    severity: 'medium',
    scoreImpact: 20,
    evidence: [{ kind: 'demo', detail: 'demo' }],
    explanation: 'a explained',
    reviewerAction: 'do A review',
    authorAction: 'do A fix',
  }),
};

const stubB: Check = {
  id: 'b-check',
  title: 'B',
  run: () => ({
    id: 'b-check',
    title: 'B',
    severity: 'high',
    scoreImpact: 15,
    evidence: [],
    explanation: 'b explained',
    reviewerAction: null,
    authorAction: null,
  }),
};

const nullCheck: Check = {
  id: 'null-check',
  title: 'N',
  run: () => null,
};

describe('scan', () => {
  it('runs all enabled checks and aggregates the score', () => {
    const r = scan({
      context: emptyCtx(),
      config: defaultConfig(),
      checks: [stubA, stubB, nullCheck],
    });
    expect(r.reviewDebtScore).toBe(35);
    expect(r.admissibility).toBe('normal');
    expect(r.checkResults.map((c) => c.id)).toEqual(['b-check', 'a-check']);
    expect(r.jsonSchemaVersion).toBe('1.0.0');
  });

  it('skips disabled checks', () => {
    const cfg = defaultConfig();
    cfg.checks['a-check'] = { enabled: false };
    const r = scan({ context: emptyCtx(), config: cfg, checks: [stubA, stubB] });
    expect(r.checkResults.map((c) => c.id)).toEqual(['b-check']);
  });

  it('produces deterministic output for identical input', () => {
    const r1 = JSON.stringify(scan({ context: emptyCtx(), config: defaultConfig(), checks: [stubA, stubB] }));
    const r2 = JSON.stringify(scan({ context: emptyCtx(), config: defaultConfig(), checks: [stubA, stubB] }));
    expect(r1).toBe(r2);
  });

  it('passes configWarnings through unchanged', () => {
    const r = scan({
      context: emptyCtx(),
      config: defaultConfig(),
      checks: [],
      configWarnings: [{ kind: 'unknown-key', message: 'foo', path: 'foo' }],
    });
    expect(r.configWarnings).toEqual([{ kind: 'unknown-key', message: 'foo', path: 'foo' }]);
  });

  it('sets ignoredPathCount from normalization', () => {
    const ctx = emptyCtx();
    ctx.changedFiles = [
      { path: 'src/a.ts', status: 'modified', addedLines: 1, deletedLines: 0, isBinary: false, isGenerated: false },
      { path: 'dist/b.js', status: 'added', addedLines: 1, deletedLines: 0, isBinary: false, isGenerated: false },
    ];
    const cfg = defaultConfig();
    cfg.ignorePaths = ['dist/**'];
    const r = scan({ context: ctx, config: cfg, checks: [] });
    expect(r.ignoredPathCount).toBe(1);
  });

  it('handles the empty builtinChecks registry and returns a valid low-burden report', () => {
    const r = scan({
      context: emptyCtx(),
      config: defaultConfig(),
      checks: builtinChecks,
    });
    expect(r.reviewDebtScore).toBe(0);
    expect(r.admissibility).toBe('low');
    expect(r.checkResults).toEqual([]);
    expect(r.scoreBreakdown).toEqual([]);
    expect(r.topReasons).toEqual([]);
    expect(r.evidenceGaps).toEqual([]);
    expect(r.reviewerFocus).toEqual([]);
    expect(r.authorNextActions).toEqual([]);
    expect(r.configWarnings).toEqual([]);
    expect(r.ignoredPathCount).toBe(0);
    expect(r.jsonSchemaVersion).toBe('1.0.0');
    expect(r.estimatedReviewMinutes).toBe(5);
  });
});
