import { describe, it, expect } from 'vitest';
import { ciConfidenceCheck } from './ci-confidence.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { CiStatus, PullRequestContext } from '../types/context.js';

function ctx(status: CiStatus): PullRequestContext {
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
    ciOverallStatus: status,
    repositoryMetadata: {},
    ignoredPathCount: 0,
  };
}

describe('ciConfidenceCheck', () => {
  it('returns null when CI passed', () => {
    expect(ciConfidenceCheck.run(ctx('passed'), defaultConfig())).toBeNull();
  });

  it('returns null when CI is unavailable (local CLI mode)', () => {
    expect(ciConfidenceCheck.run(ctx('unavailable'), defaultConfig())).toBeNull();
  });

  it('fires +20 high when CI failed', () => {
    const r = ciConfidenceCheck.run(ctx('failed'), defaultConfig());
    expect(r?.scoreImpact).toBe(20);
    expect(r?.severity).toBe('high');
  });

  it('fires +8 medium when CI pending', () => {
    const r = ciConfidenceCheck.run(ctx('pending'), defaultConfig());
    expect(r?.scoreImpact).toBe(8);
    expect(r?.severity).toBe('medium');
  });

  it('fires +12 medium when CI missing (Action with no checks)', () => {
    const r = ciConfidenceCheck.run(ctx('missing'), defaultConfig());
    expect(r?.scoreImpact).toBe(12);
    expect(r?.severity).toBe('medium');
  });

  it('records status in evidence meta', () => {
    const r = ciConfidenceCheck.run(ctx('failed'), defaultConfig());
    expect(r?.evidence[0]?.meta?.status).toBe('failed');
    expect(r?.evidence[0]?.kind).toBe('ci-status');
  });

  it('uses "Fix" action only for failed status', () => {
    const failed = ciConfidenceCheck.run(ctx('failed'), defaultConfig());
    expect(failed?.authorAction).toContain('Fix');

    const pending = ciConfidenceCheck.run(ctx('pending'), defaultConfig());
    expect(pending?.authorAction).not.toContain('Fix');
    expect(pending?.authorAction?.toLowerCase()).toContain('wait');

    const missing = ciConfidenceCheck.run(ctx('missing'), defaultConfig());
    expect(missing?.authorAction).not.toContain('Fix');
    expect(missing?.authorAction?.toLowerCase()).toContain('wait');
  });

  it('does not blame author for missing CI (no "Fix" wording)', () => {
    // "missing" usually means the Action ran but no check runs are visible —
    // not the author's fault. Verify the action strings reflect that.
    const r = ciConfidenceCheck.run(ctx('missing'), defaultConfig());
    expect(r?.authorAction?.toLowerCase()).not.toContain('fix');
    expect(r?.authorAction?.toLowerCase()).not.toContain('wrong');
  });

  it('produces identical output for identical input (determinism)', () => {
    const a = ciConfidenceCheck.run(ctx('failed'), defaultConfig());
    const b = ciConfidenceCheck.run(ctx('failed'), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: enabled=false skips entirely', () => {
    const cfg = defaultConfig();
    cfg.checks['ci-confidence'] = { enabled: false };
    const r = scan({
      context: ctx('failed'),
      config: cfg,
      checks: [ciConfidenceCheck],
    });
    expect(r.reviewDebtScore).toBe(0);
    expect(r.checkResults.find((c) => c.id === 'ci-confidence')).toBeUndefined();
  });

  it('integrates with scan: scoreCap caps the impact and breakdown reflects it', () => {
    const cfg = defaultConfig();
    cfg.checks['ci-confidence'] = { enabled: true, scoreCap: 10 };
    const r = scan({
      context: ctx('failed'),
      config: cfg,
      checks: [ciConfidenceCheck],
    });
    expect(r.reviewDebtScore).toBe(10);
    const entry = r.scoreBreakdown.find((e) => e.id === 'ci-confidence');
    expect(entry?.rawImpact).toBe(20);
    expect(entry?.appliedImpact).toBe(10);
    expect(entry?.capped).toBe(true);
  });
});
