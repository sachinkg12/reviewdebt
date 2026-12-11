import type { Check, CheckResult } from '../types/check.js';
import type { PullRequestContext } from '../types/context.js';
import type { ReviewDebtConfig } from '../types/config.js';
import type { ConfigWarning, Report } from '../types/report.js';
import { SEVERITY_ORDER } from '../types/severity.js';
import { applyCapsAndScore, computeReviewMinutes } from './scoring.js';
import { admissibilityFor } from './admissibility.js';
import { normalizeIgnoredPaths } from './ignored-paths.js';

export interface ScanArgs {
  context: Omit<PullRequestContext, 'ignoredPathCount'>;
  config: ReviewDebtConfig;
  checks: Check[];
  configWarnings?: ConfigWarning[];
}

function orderResults(a: CheckResult, b: CheckResult): number {
  const sevDelta = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
  if (sevDelta !== 0) return sevDelta;
  const impactDelta = b.scoreImpact - a.scoreImpact;
  if (impactDelta !== 0) return impactDelta;
  return a.id.localeCompare(b.id);
}

function topReasonsFrom(results: CheckResult[]): string[] {
  return results.slice(0, 6).map((r) => r.explanation || r.title);
}

function evidenceGapsFrom(results: CheckResult[]): string[] {
  const out: string[] = [];
  for (const r of results) {
    for (const e of r.evidence) {
      if (e.kind === 'evidence-gap' || e.kind === 'missing-tests' || e.kind === 'unsupported-claim') {
        out.push(e.detail);
      }
    }
  }
  return out;
}

function listFrom<T>(arr: T[], pick: (x: T) => string | null): string[] {
  return arr.map(pick).filter((s): s is string => typeof s === 'string' && s.length > 0);
}

function deriveMinuteInputs(results: CheckResult[], ctx: PullRequestContext) {
  const totalLines = ctx.changedFiles.reduce((s, f) => s + f.addedLines + f.deletedLines, 0);
  const riskyHit = results.find((r) => r.id === 'risk-paths');
  const riskyCategoriesHit = riskyHit
    ? new Set(riskyHit.evidence.map((e) => e.meta?.category as string).filter(Boolean)).size
    : 0;
  const missingTestEvidence = results.some((r) => r.id === 'missing-tests');
  const contradictedClaimCount = results
    .filter((r) => r.id === 'claim-evidence')
    .reduce((s, r) => s + r.evidence.filter((e) => e.kind === 'contradicted-claim').length, 0);
  const dependencyManifestTypesChanged = results
    .filter((r) => r.id === 'dependency')
    .reduce((s, r) => s + new Set(r.evidence.map((e) => e.meta?.ecosystem as string).filter(Boolean)).size, 0);
  const publicApiTouched = results.some((r) => r.id === 'public-api');
  const ciFailed = results.some(
    (r) => r.id === 'ci-confidence' && r.evidence.some((e) => e.meta?.status === 'failed'),
  );
  const ciPendingOrMissing = results.some(
    (r) =>
      r.id === 'ci-confidence' &&
      r.evidence.some((e) => e.meta?.status === 'pending' || e.meta?.status === 'missing'),
  );

  return {
    changedFileCount: ctx.changedFiles.length,
    totalLines,
    riskyCategoriesHit,
    missingTestEvidence,
    contradictedClaimCount,
    dependencyManifestTypesChanged,
    publicApiTouched,
    ciFailed,
    ciPendingOrMissing,
  };
}

export function scan(args: ScanArgs): Report {
  const ctx = normalizeIgnoredPaths(args.context, args.config.ignorePaths);
  const enabled = args.checks.filter((c) => args.config.checks[c.id]?.enabled !== false);

  const results: CheckResult[] = [];
  for (const check of enabled) {
    const r = check.run(ctx, args.config);
    if (r !== null) {
      const sortedEvidence = [...r.evidence].sort((x, y) =>
        x.kind === y.kind ? x.detail.localeCompare(y.detail) : x.kind.localeCompare(y.kind),
      );
      results.push({ ...r, evidence: sortedEvidence });
    }
  }
  results.sort(orderResults);

  const { score, breakdown } = applyCapsAndScore(results, args.config);
  const minutes = computeReviewMinutes(deriveMinuteInputs(results, ctx), args.config);

  return {
    reviewDebtScore: score,
    estimatedReviewMinutes: minutes,
    admissibility: admissibilityFor(score),
    topReasons: topReasonsFrom(results),
    evidenceGaps: evidenceGapsFrom(results),
    reviewerFocus: listFrom(results, (r) => r.reviewerAction),
    authorNextActions: listFrom(results, (r) => r.authorAction),
    checkResults: results,
    scoreBreakdown: breakdown,
    configWarnings: args.configWarnings ?? [],
    ignoredPathCount: ctx.ignoredPathCount,
    jsonSchemaVersion: '1.0.0',
  };
}
