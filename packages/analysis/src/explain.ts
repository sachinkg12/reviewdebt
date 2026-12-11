/** Backward-compatible exports; adapters, validation, and execution now have separate modules. */
import { createHash } from 'node:crypto';
import type { ReviewUnit } from '@reviewdebt/graph';
import type { Analysis, ChangeAnalysis, Explanation } from './types.js';
import { REVIEW_INSTRUCTIONS } from './domain/prompt.js';
import type { ModelInvocation } from './ports/review.js';
import { assertReviewRequestSharing, type SourceSharingPolicy } from './domain/source-policy.js';
export interface ProviderStatus { id: string; label: string; ready: boolean; detail: string }
export interface ExplanationProvider { id: string; sourceSharingPolicy?: SourceSharingPolicy; explain(unit: ReviewUnit, options?: ModelInvocation): Promise<Explanation> }
export function promptFor(unit: ReviewUnit): string { return `${REVIEW_INSTRUCTIONS}\n\nINPUT DATA:\n${unit.payload}`; }
export { validateExplanation } from './validation/explanation.js';
export { makeProvider, makeConfiguredProvider, providerStatus } from './adapters/providers/index.js';
export function localBrief(analysis: ChangeAnalysis): Explanation {
  const m = analysis.graph.metrics, r = analysis.graph.review;
  const changes: Explanation['changes'] = [
    ...(r?.callChecks.map((c) => ({ statement: c.statement, evidenceIds: [...new Set(c.evidence.map((e) => `file:${e.path}`))] })) ?? []),
    ...(r?.functions.filter((f) => f.signatureChanged).map((f) => ({ statement: `${f.before?.signature ?? '(new function)'} → ${f.after?.signature ?? '(removed)'}.`, evidenceIds: [`file:${f.path}`] })) ?? []),
    ...(r?.observations.filter((o) => o.kind !== 'call-added').slice(0, 6).map((o) => ({ statement: `${o.statement}: ${o.evidence.code}`, evidenceIds: [`file:${o.evidence.path}`] })) ?? []),
  ];
  return { provider: 'local', summary: `${m.changedFiles} files change across ${m.changedComponents} components. ${r?.callChecks.filter((c) => c.status === 'too-few').length ?? 0} missing-argument findings in the limited changed-interface check. Inspect signatures, callers, and new branches together.`,
    changes: changes.length ? changes : analysis.graph.nodes.filter((n) => ['file', 'test'].includes(n.kind) && n.change !== 'unchanged').map((n) => ({ statement: `${n.path}: ${n.change}. Inspect its source; no supported function change was resolved.`, evidenceIds: [n.id] })),
    questions: 'report' in analysis ? (analysis as Analysis).report.reviewerFocus : [],
    unknowns: ['No LLM review has been performed by this local brief.', 'Business intent, argument types, external API consumers, runtime behavior, and defect absence are not established by these source checks.', ...(r?.limitations ?? []), ...analysis.warnings] };
}
export interface ReviewExecution {
  provider: string;
  completedUnitIds: string[];
  pendingUnitIds: string[];
  results: { unitId: string; explanation: Explanation }[];
  failures: { unitId: string; reason: string }[];
  complete: boolean;
}
/** One consolidated result, bounded sequential requests, and no silent claim of complete review. */
export async function executeReview(analysis: ChangeAnalysis, provider: ExplanationProvider, maxUnits: number,
  cache: Map<string, Explanation> = new Map()): Promise<ReviewExecution> {
  if (!Number.isSafeInteger(maxUnits) || maxUnits < 1 || maxUnits > 100) throw new Error('Select between 1 and 100 requests per run.');
  const results: ReviewExecution['results'] = [], failures: ReviewExecution['failures'] = [];
  const completed = new Set<string>();
  let calls = 0;
  for (const unit of analysis.plan.units) {
    const key = createHash('sha256').update(provider.id + '\0' + JSON.stringify([...(provider.sourceSharingPolicy?.deniedPaths ?? [])].sort()) + '\0' + promptFor(unit)).digest('hex');
    try { assertReviewRequestSharing(unit, provider.sourceSharingPolicy); } catch { failures.push({unitId:unit.id,reason:'Source-sharing policy excluded this request; no model call or cached answer was admitted.'}); continue; }
    let result = cache.get(key);
    if (!result && calls >= maxUnits) continue;
    if (!result) {
      calls++;
      try { result = await provider.explain(unit); cache.set(key, result); }
      catch (e) { failures.push({ unitId: unit.id, reason: e instanceof Error ? e.message : 'Provider request failed' }); continue; }
    }
    completed.add(unit.id); results.push({ unitId: unit.id, explanation: result });
  }
  return { provider: provider.id, completedUnitIds: [...completed], pendingUnitIds: analysis.plan.units.filter((u) => !completed.has(u.id)).map((u) => u.id), results, failures,
    complete: completed.size === analysis.plan.units.length && !analysis.plan.omittedPaths.length };
}
