import type { CheckResult } from '../types/check.js';
import type { ScoreBreakdownEntry } from '../types/report.js';
import type { ReviewDebtConfig } from '../types/config.js';

export interface ScoringOutcome {
  score: number;
  breakdown: ScoreBreakdownEntry[];
}

export function applyCapsAndScore(
  results: CheckResult[],
  config: ReviewDebtConfig,
): ScoringOutcome {
  const breakdown: ScoreBreakdownEntry[] = [];
  let sum = 0;
  for (const r of results) {
    const cap = config.checks[r.id]?.scoreCap;
    const rawImpact = r.scoreImpact;
    const applied = typeof cap === 'number' ? Math.min(rawImpact, cap) : rawImpact;
    breakdown.push({
      id: r.id,
      title: r.title,
      rawImpact,
      appliedImpact: applied,
      capped: applied < rawImpact,
      severity: r.severity,
    });
    sum += applied;
  }
  const score = Math.max(0, Math.min(100, Math.round(sum)));
  return { score, breakdown };
}

export interface MinuteInputs {
  changedFileCount: number;
  totalLines: number;
  riskyCategoriesHit: number;
  missingTestEvidence: boolean;
  contradictedClaimCount: number;
  dependencyManifestTypesChanged: number;
  publicApiTouched: boolean;
  ciFailed: boolean;
  ciPendingOrMissing: boolean;
}

export function computeReviewMinutes(input: MinuteInputs, cfg: ReviewDebtConfig): number {
  const t = cfg.thresholds;
  const raw =
    t.baseMinutes +
    t.minutesPerFile * input.changedFileCount +
    t.minutesPerLine * input.totalLines +
    t.minutesPerRiskCategory * input.riskyCategoriesHit +
    (input.missingTestEvidence ? t.minutesForMissingTests : 0) +
    t.minutesPerContradictedClaim * input.contradictedClaimCount +
    t.minutesPerDependencyManifest * input.dependencyManifestTypesChanged +
    (input.publicApiTouched ? t.minutesForPublicApi : 0) +
    (input.ciFailed ? t.minutesForCiFailed : 0) +
    (input.ciPendingOrMissing ? t.minutesForCiPendingOrMissing : 0);
  return Math.max(t.baseMinutes, Math.round(raw));
}
