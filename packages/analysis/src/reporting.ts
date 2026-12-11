import type { ChangeAnalysis } from './types.js';
export const escapeMarkdown = (s: string) => s.replace(/[\r\n]+/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/([\\`*_[\]|])/g, '\\$1').replaceAll('@', '@\u200b');
/** Deterministic findings stay visible independently of model summarization. */
export function renderStaticReview(analysis: ChangeAnalysis, repositoryUrl?: string): string {
  const findings = analysis.contributions?.flatMap((c) => c.findings) ?? [];
  const evidence = new Map(analysis.contributions?.flatMap((c) => c.evidence).map((e) => [e.id, e]) ?? []);
  const operations = analysis.contributions?.flatMap((c) => c.operations ?? []) ?? [];
  const lines = ['### Source and contract observations', '', `${findings.length} static finding(s); ${operations.filter((o) => o.change !== 'unchanged').length} API operation(s) changed. These observations do not establish a production failure.`, ''];
  const weights = { high: 3, medium: 2, low: 1, info: 0 };
  for (const f of [...findings].sort((a, b) => weights[b.severity] - weights[a.severity]).slice(0, 16)) {
    const sources = f.evidenceIds.flatMap((id) => evidence.get(id)?.sources ?? []).slice(0, 3);
    const links = sources.map((s) => {
      const label = escapeMarkdown(`${s.path}:${s.line}${s.ref === analysis.graph.baseRef ? ' (before)' : ''}`);
      return repositoryUrl ? `[${label}](${repositoryUrl}/blob/${encodeURIComponent(s.ref)}/${s.path.split('/').map(encodeURIComponent).join('/')}#L${s.line})` : label;
    });
    lines.push(`- **${f.severity}:** ${escapeMarkdown(f.statement)} ${links.join(', ')}\n  Validate: ${escapeMarkdown(f.validation)}`);
  }
  if (findings.length > 16) lines.push('', `${findings.length - 16} further findings are retained in the JSON/HTML artifact.`);
  if (!findings.length) lines.push('No configured static rule reported a finding. Correctness and complete coverage are not established.');
  if (analysis.sourceCoverage) lines.push('', `Indexed source paths: ${analysis.sourceCoverage.before.loaded}/${analysis.sourceCoverage.before.eligible} before, ${analysis.sourceCoverage.after.loaded}/${analysis.sourceCoverage.after.eligible} after. Snapshot omissions are listed in JSON.`);
  lines.push(''); return lines.join('\n');
}

export function renderReviewOverview(analysis: ChangeAnalysis): string {
  const attention = analysis.attention;
  const lines = ['### Review attention and finding history', ''];
  if (attention) lines.push(`**${attention.level} attention** · advisory, not a merge decision.`, '', ...attention.reasons.map((r) => `- ${escapeMarkdown(r)}`));
  const records = analysis.findingReview;
  if (records) lines.push('', `${records.findings.length} structured findings retained; ${records.disagreements.length} unresolved interpretation disagreements. ${records.absentFromFinal.length} findings have no exact statement or shared-evidence match in the final explanation.`);
  if (analysis.history) {
    const counts = analysis.history.findings.reduce<Record<string, number>>((result, f) => ({ ...result, [f.lifecycle]: (result[f.lifecycle] ?? 0) + 1 }), {});
    lines.push('', `Scope: ${escapeMarkdown(analysis.history.scope)}. ${Object.entries(counts).map(([name, n]) => `${name}: ${n}`).join('; ')}.`, '', escapeMarkdown(analysis.history.note));
    const decisions = analysis.history.findings.filter((f) => f.disposition.state !== 'open');
    if (decisions.length) lines.push('', ...decisions.slice(0, 10).map((f) => `- ${escapeMarkdown(f.disposition.state)} by ${escapeMarkdown(f.disposition.reviewer)}: ${escapeMarkdown(f.statement)} — ${escapeMarkdown(f.disposition.reason)}`));
  }
  if (analysis.indexReuse) lines.push('', `Dependency index: ${analysis.indexReuse.snapshotsReused} snapshots and ${analysis.indexReuse.filesReused} file records reused; ${analysis.indexReuse.filesResolved} records resolved.`);
  return lines.join('\n') + '\n\n';
}
