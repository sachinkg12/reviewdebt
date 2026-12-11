import { describe, it, expect } from 'vitest';
import { applyCapsAndScore, computeReviewMinutes } from './scoring.js';
import { defaultConfig } from '../config/defaults.js';
import type { CheckResult } from '../types/check.js';

function result(id: string, scoreImpact: number, sev: 'high' | 'medium' | 'low' | 'info' = 'medium'): CheckResult {
  return {
    id,
    title: id,
    severity: sev,
    scoreImpact,
    evidence: [],
    explanation: '',
    reviewerAction: null,
    authorAction: null,
  };
}

describe('applyCapsAndScore', () => {
  it('returns 0 for empty', () => {
    const o = applyCapsAndScore([], defaultConfig());
    expect(o.score).toBe(0);
    expect(o.breakdown).toEqual([]);
  });

  it('clamps the total at 100', () => {
    const results = [result('a', 60), result('b', 60)];
    const o = applyCapsAndScore(results, defaultConfig());
    expect(o.score).toBe(100);
  });

  it('clamps at 0 (no negative)', () => {
    const results = [result('a', 0)];
    const o = applyCapsAndScore(results, defaultConfig());
    expect(o.score).toBe(0);
  });

  it('applies scoreCap and records capped=true in breakdown', () => {
    const cfg = defaultConfig();
    cfg.checks['x'] = { enabled: true, scoreCap: 10 };
    const o = applyCapsAndScore([result('x', 18)], cfg);
    expect(o.score).toBe(10);
    expect(o.breakdown[0]).toMatchObject({ id: 'x', rawImpact: 18, appliedImpact: 10, capped: true });
  });

  it('does not mutate CheckResult', () => {
    const cfg = defaultConfig();
    cfg.checks['x'] = { enabled: true, scoreCap: 5 };
    const r = result('x', 20);
    applyCapsAndScore([r], cfg);
    expect(r.scoreImpact).toBe(20);
  });
});

describe('computeReviewMinutes', () => {
  it('floors at baseMinutes (5)', () => {
    const m = computeReviewMinutes(
      {
        changedFileCount: 0, totalLines: 0, riskyCategoriesHit: 0,
        missingTestEvidence: false, contradictedClaimCount: 0,
        dependencyManifestTypesChanged: 0, publicApiTouched: false,
        ciFailed: false, ciPendingOrMissing: false,
      },
      defaultConfig(),
    );
    expect(m).toBe(5);
  });

  it('adds up coefficients', () => {
    const m = computeReviewMinutes(
      {
        changedFileCount: 10, totalLines: 500, riskyCategoriesHit: 2,
        missingTestEvidence: true, contradictedClaimCount: 1,
        dependencyManifestTypesChanged: 1, publicApiTouched: true,
        ciFailed: true, ciPendingOrMissing: false,
      },
      defaultConfig(),
    );
    // 5 + 0.5*10 + 0.02*500 + 5*2 + 8 + 4*1 + 5*1 + 6 + 10 = 5+5+10+10+8+4+5+6+10 = 63
    expect(m).toBe(63);
  });
});
