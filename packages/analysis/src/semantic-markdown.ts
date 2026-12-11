import type { SemanticReviewRun } from './types.js';

const safe = (s: string) => s.replace(/[\r\n]+/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/([\\`*_[\]|])/g, '\\$1').replaceAll('@', '@\u200b');
export function renderSemanticReview(run: SemanticReviewRun, repositoryUrl?: string): string {
  const c = run.coverage, e = run.explanation, refs = new Map(run.evidence.map((r) => [r.id, r]));
  const cite = (ids: string[]) => {
    const seen = new Set<string>(), labels: string[] = [];
    for (const id of [...new Set(ids)].slice(0, 4)) {
      const r = refs.get(id), sources = [...(r?.sources ?? [])].sort((a, b) => Number(b.ref === run.headRef) - Number(a.ref === run.headRef));
      if (!sources.length) labels.push(`(${safe(id === 'pr:description' ? 'PR description' : id === 'pr:title' ? 'PR title' : id)})`);
      for (const source of sources) {
        const key = `${source.ref}:${source.path}:${source.line}`; if (seen.has(key) || labels.length >= 4) continue;
        seen.add(key);
        const label = safe(`${source.path}:${source.line}${source.ref === run.baseRef ? ' (before)' : ''}`);
        labels.push(repositoryUrl ? `[${label}](${repositoryUrl}/blob/${encodeURIComponent(source.ref)}/${source.path.split('/').map(encodeURIComponent).join('/')}#L${source.line})` : label);
      }
    }
    return labels.join(', ');
  };
  const lines = ['### LLM explanation', '', `**${run.status === 'complete' ? 'Model processing completed in the indexed scope' : run.status === 'partial' ? 'Partial model review' : 'Model explanation unavailable'}** · ${safe(run.provider)}`, '',
    `${c.completed}/${c.planned} source requests have accepted results; ${c.pending} remain unreviewed; ${c.omittedPaths.length} changed paths have no reviewable patch. ${c.sourceRequests} source call${c.sourceRequests === 1 ? '' : 's'} + ${c.synthesisRequests} synthesis call${c.synthesisRequests === 1 ? '' : 's'}; ${c.cachedResults} cached results.`, ''];
  if (e) {
    lines.push(safe(e.summary), '', `**Intent (${e.intent!.basis}):** ${safe(e.intent!.statement)} ${cite(e.intent!.evidenceIds)}`, '', '**What changed**', '');
    for (const claim of e.changes.slice(0, 12)) lines.push(`- ${safe(claim.statement)} ${cite(claim.evidenceIds)}`);
    lines.push('', '**Possible effects — model hypotheses**', '');
    for (const effect of (e.effects ?? []).slice(0, 8)) lines.push(`- ${safe(effect.statement)} ${cite(effect.evidenceIds)}\n  Assumption: ${safe(effect.assumption)} Validation: ${safe(effect.validation)}`);
    if (!e.effects?.length) lines.push('The model returned no supported possible effects.');
    if (e.questions.length) lines.push('', '**Questions to resolve**', '', ...e.questions.slice(0, 10).map((q) => `- ${safe(q)}`));
    if (e.unknowns.length) lines.push('', '**Unknowns reported by the model**', '', ...e.unknowns.slice(0, 10).map((q) => `- ${safe(q)}`));
  } else lines.push('No consolidated model explanation was accepted. Source-level results and failures are retained in the JSON artifact.', '');
  if (run.staticFindings?.length) lines.push('', `**Static findings retained independently:** ${run.staticFindings.length}. See the source/contract observations and JSON artifact.`, '');
  if (run.validation?.length) lines.push('', '**Validation warnings**', '', ...run.validation.slice(0, 8).map((v) => `- ${safe(v.statement)}`));
  if (run.accounting) { const a = run.accounting; lines.push('', `Input tokens (${a.exactInputCount ? 'exact counter' : 'estimate'}): ${a.estimatedInputTokens}; output tokens reserved: ${a.reservedOutputTokens}. Provider usage was reported for ${a.requestsWithUsage}/${a.requests} requests.`); if (a.reservedCostUsd !== undefined) lines.push(`Estimated cost reserved: $${a.reservedCostUsd.toFixed(6)}. Provider-reported token cost: $${(a.reportedCostUsd ?? 0).toFixed(6)} for requests with usage data.`); if (a.stopReason) lines.push(safe(a.stopReason)); }
  if (run.failures.length) lines.push('', '**Incomplete work**', '', ...run.failures.slice(0, 8).map((f) => `- ${safe(f.unitId)}: ${safe(f.reason)}`));
  if (c.contextItemsOmitted) lines.push('', `${c.contextItemsOmitted} related source-evidence items did not fit in source requests. The indexed graph and exact request statuses remain in JSON.`);
  lines.push('', 'Model output is advisory. References identify supplied source; they do not validate the interpretation. Processing completion is not approval to merge.', '');
  return lines.join('\n');
}
