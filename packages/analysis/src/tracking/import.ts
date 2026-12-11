import type { ChangeAnalysis } from '../types.js';
import type { ReviewDebtSnapshot } from './types.js';
import { defaultTrackingPolicy, trackReviewDebt } from './score.js';
import { defaultTrackingSourcePolicy } from './source.js';
/** Recompute from bounded, source-bound admitted records; serialized totals are never authority. */
export function importTrackingReport(analysis: ChangeAnalysis, input: unknown, scope: string): ReviewDebtSnapshot {
  const snapshot = input as ReviewDebtSnapshot;
  if (!snapshot || snapshot.version !== 1 || snapshot.repositoryId !== analysis.repositoryId || snapshot.baseRef !== analysis.graph.baseRef || snapshot.headRef !== analysis.graph.headRef || snapshot.sourcePolicy?.id !== defaultTrackingSourcePolicy.id || snapshot.sourcePolicy.version !== defaultTrackingSourcePolicy.version || snapshot.score?.policy?.id !== defaultTrackingPolicy.id || snapshot.score.policy.version !== defaultTrackingPolicy.version || !snapshot.input) throw new Error('Tracking report needs current repository/revision/policy-bound evidence; re-export a compatible report.');
  const recomputed = trackReviewDebt(analysis, { scope, evidence: snapshot.input, policy: snapshot.score.policy, state:snapshot.state });
  if (JSON.stringify(snapshot.counts) !== JSON.stringify(recomputed.counts) || snapshot.score.value !== recomputed.score.value || snapshot.score.lower !== recomputed.score.lower || snapshot.score.upper !== recomputed.score.upper || snapshot.score.policyDigest !== recomputed.score.policyDigest) throw new Error('Tracking report totals do not match the admitted current-source evidence.');
  recomputed.limitations.push('Recomputed from imported normalized producer records. Matching source and totals do not authenticate authorship, human attention or test execution.');
  return recomputed;
}
