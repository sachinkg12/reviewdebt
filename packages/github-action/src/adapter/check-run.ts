import type { Octokit } from '@octokit/rest';
import { collectFindings, reviewAttention, escapeMarkdown } from '@reviewdebt/analysis';
import type { ChangeAnalysis } from '@reviewdebt/analysis';
import { guard } from './permission-guard.js';
export async function writeReviewCheck(args: { octokit: Octokit; owner: string; repo: string; analysis: ChangeAnalysis; maxAnnotations?: number; runUrl?: string }): Promise<{ status: 'created' | 'unavailable'; annotations: number; omitted: number }> {
  const { analysis } = args, records = analysis.findingReview ?? collectFindings(analysis, analysis.semanticReview), attention = analysis.attention ?? reviewAttention(analysis);
  const limit = args.maxAnnotations ?? 200; if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1000) throw new Error('Check annotations must be limited to 0–1000.');
  const candidates = records.findings.flatMap((f) => {
    const source = f.sources.find((s) => s.ref === analysis.graph.headRef && s.path && !s.path.startsWith('/') && !s.path.split('/').includes('..') && Number.isSafeInteger(s.line) && s.line > 0);
    return source ? [{ path: source.path, start_line: source.line, end_line: source.line, annotation_level: f.severity === 'high' || f.severity === 'medium' ? 'warning' as const : 'notice' as const,
      title: `${f.kind}: ${f.rule}`.slice(0, 200), message: `${f.statement}\n${f.validation ?? f.assumption ?? ''}\nFinding ${f.id}`.slice(0, 5000) }] : [];
  });
  const annotations = candidates.slice(0, limit), omitted = records.findings.length - annotations.length;
  const counts = analysis.history?.findings.reduce<Record<string, number>>((result, f) => ({ ...result, [f.lifecycle]: (result[f.lifecycle] ?? 0) + 1 }), {});
  const summary = [`Attention: **${attention.level}**. Advisory only; this check does not approve merging.`, ...attention.reasons.map((r) => `- ${escapeMarkdown(r)}`),
    `${records.findings.length} findings retained; ${annotations.length} head-source annotations; ${omitted} findings remain in the full report without an annotation.`,
    analysis.semanticReview ? `Model processing: ${analysis.semanticReview.status}; ${analysis.semanticReview.coverage.completed}/${analysis.semanticReview.coverage.planned} source requests accepted.` : 'Model review did not run.',
    counts ? `Finding history: ${Object.entries(counts).map(([key, n]) => `${key}: ${n}`).join(', ')}.` : 'No persisted PR history is attached.',
    'Download complete Markdown, JSON and HTML from the workflow artifacts.'].join('\n\n');
  const first = await guard('checks.create', () => args.octokit.checks.create({ owner: args.owner, repo: args.repo, name: 'ReviewDebt', head_sha: analysis.graph.headRef,
    status: 'completed', conclusion: 'neutral', ...(args.runUrl ? { details_url: args.runUrl } : {}), output: { title: `ReviewDebt: ${attention.level} attention`, summary, ...(annotations.length ? { annotations: annotations.slice(0, 50) } : {}) } }));
  if (!first.ok) return { status: 'unavailable', annotations: 0, omitted: records.findings.length };
  let written = Math.min(50, annotations.length);
  for (let offset = 50; offset < annotations.length; offset += 50) {
    const result = await guard('checks.update', () => args.octokit.checks.update({ owner: args.owner, repo: args.repo, check_run_id: first.value.data.id, output: { title: `ReviewDebt: ${attention.level} attention`, summary, annotations: annotations.slice(offset, offset + 50) } }));
    if (!result.ok) return { status: 'unavailable', annotations: written, omitted: records.findings.length - written };
    written += Math.min(50, annotations.length - offset);
  }
  return { status: 'created', annotations: written, omitted };
}
