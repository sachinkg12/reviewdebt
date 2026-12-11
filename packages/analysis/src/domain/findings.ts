import type { ChangeAnalysis, Explanation, ReviewEvidence, SemanticReviewRun } from '../types.js';
import { digest } from './hash.js';
export interface Assertion { subject: string; predicate: string; value: string }
export interface FindingRecord {
  id: string; kind: 'static' | 'change' | 'effect'; rule: string;
  statement: string; severity: 'high' | 'medium' | 'low' | 'info';
  paths: string[]; evidenceIds: string[]; sources: ReviewEvidence['sources'];
  origins: string[]; assertion?: Assertion; assumption?: string; validation?: string;
  finalMatch: 'exact' | 'shared-evidence' | 'absent' | 'not-generated';
}
export interface FindingDisagreement { id: string; findingIds: string[]; subject: string; predicate: string; values: string[]; status: 'unresolved'; reason: string }
export interface FindingReview { findings: FindingRecord[]; disagreements: FindingDisagreement[]; absentFromFinal: string[] }
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
/** Stable across line movement and ref changes. Plugins can supply a stable semantic subject; model prose is otherwise matched exactly after whitespace normalization. */
export function findingIdentity(kind: FindingRecord['kind'], rule: string, paths: string[], statement: string, subject?: string): string {
  return digest({ version: 1, kind, rule, paths: [...new Set(paths)].sort(), meaning: subject ?? normalize(statement) });
}
export function collectFindings(analysis: ChangeAnalysis, run?: SemanticReviewRun): FindingReview {
  const catalog = new Map((run?.evidence ?? analysis.contributions?.flatMap((c) => c.evidence) ?? []).map((e) => [e.id, e]));
  const records = new Map<string, FindingRecord>();
  const final = run?.explanation;
  const finalClaims = [...(final?.changes ?? []), ...(final?.effects ?? [])];
  function append(item: Omit<FindingRecord, 'id' | 'sources' | 'finalMatch'>, identity?: string) {
    const id = findingIdentity(item.kind, item.rule, item.paths, item.statement, identity);
    const sources = item.evidenceIds.flatMap((key) => catalog.get(key)?.sources ?? []);
    const match = !final ? 'not-generated' : finalClaims.some((c) => normalize(c.statement) === normalize(item.statement)) ? 'exact'
      : finalClaims.some((c) => c.evidenceIds.some((e) => item.evidenceIds.includes(e))) ? 'shared-evidence' : 'absent';
    const old = records.get(id);
    if (old) {
      old.evidenceIds = [...new Set([...old.evidenceIds, ...item.evidenceIds])]; old.origins = [...new Set([...old.origins, ...item.origins])];
      old.sources = uniqueSources([...old.sources, ...sources]);
    } else records.set(id, { ...item, id, sources: uniqueSources(sources), finalMatch: match });
  }
  for (const c of analysis.contributions ?? []) for (const f of c.findings) append({ kind: 'static', rule: `${c.plugin}:${f.rule}`, statement: f.statement, severity: f.severity,
    paths: [...new Set(f.paths)].sort(), evidenceIds: f.evidenceIds, origins: [`plugin:${c.plugin}`], validation: f.validation }, f.subject);
  const explain = (explanation: Explanation, origin: string) => {
    for (const kind of ['change', 'effect'] as const) for (const claim of kind === 'change' ? explanation.changes : explanation.effects ?? []) {
      const effect = kind === 'effect' ? claim as NonNullable<Explanation['effects']>[number] : undefined;
      append({ kind, rule: `model-${kind}`, statement: claim.statement, severity: 'info', evidenceIds: claim.evidenceIds,
        paths: [...new Set(claim.evidenceIds.flatMap((id) => catalog.get(id)?.sources.map((s) => s.path) ?? []))].sort(), origins: [origin],
        assertion: claim.assertion, ...(effect ? { assumption: effect.assumption, validation: effect.validation } : {}) }, claim.assertion ? digest({ subject: claim.assertion.subject, predicate: claim.assertion.predicate, value: claim.assertion.value }) : undefined);
    }
  };
  for (const result of run?.results ?? []) explain(result.explanation, result.unitId);
  if (final) explain(final, 'final');
  const findings = [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
  const groups = new Map<string, FindingRecord[]>();
  for (const f of findings) if (f.assertion) {
    const key = JSON.stringify([normalize(f.assertion.subject), normalize(f.assertion.predicate), f.paths]);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const disagreements = [...groups.entries()].flatMap(([key, items]) => {
    const values = [...new Set(items.map((f) => normalize(f.assertion!.value)))];
    return values.length > 1 ? [{ id: digest(key), findingIds: items.map((f) => f.id), subject: items[0]!.assertion!.subject, predicate: items[0]!.assertion!.predicate,
      values, status: 'unresolved' as const, reason: 'Interpretations assign different values to the same stated subject and predicate in the same source scope. Context or conditions may explain the difference; inspect the evidence.' }] : [];
  });
  return { findings, disagreements, absentFromFinal: findings.filter((f) => f.finalMatch === 'absent').map((f) => f.id) };
}
function uniqueSources(sources: ReviewEvidence['sources']): ReviewEvidence['sources'] {
  return [...new Map(sources.map((s) => [JSON.stringify([s.path, s.ref, s.line, s.detail]), s])).values()];
}
export interface ReviewAttention { level: 'high' | 'normal' | 'low' | 'incomplete'; reasons: string[]; incomplete: boolean }
export function reviewAttention(analysis: ChangeAnalysis): ReviewAttention {
  if (analysis.repositorySnapshot) return {level:'incomplete',incomplete:true,reasons:['Repository source inventory; change-only risk checks are not applicable. Inspect current-source evidence and unsupported scope.']};
  const run = analysis.semanticReview, findings = analysis.findingReview?.findings ?? collectFindings(analysis, run).findings;
  const incomplete = !!(analysis.revisionStatus && analysis.revisionStatus.state !== 'current' || analysis.truncatedPaths?.length || analysis.sourceCoverage?.before.omitted.length || analysis.sourceCoverage?.after.omitted.length || analysis.graph.metrics.unresolvedImports || run && run.status !== 'complete' || analysis.contributions?.some((c) => c.coverage?.status === 'partial' || c.limitations.some((l) => l.startsWith('Plugin did not complete:'))));
  const high = findings.filter((f) => f.severity === 'high').length, medium = findings.filter((f) => f.severity === 'medium').length;
  const conflicts = analysis.findingReview?.disagreements.length ?? 0;
  return { level: high ? 'high' : incomplete || conflicts ? 'incomplete' : medium ? 'normal' : 'low', incomplete: incomplete || conflicts > 0,
    reasons: [...(high ? [`${high} high-attention static findings require review.`] : []), ...(medium ? [`${medium} medium-attention static findings require review.`] : []),
      ...(incomplete ? ['Source resolution or requested model processing is incomplete.'] : []), ...(conflicts ? [`${conflicts} unresolved interpretation disagreements.`] : []),
      ...(!high && !medium ? ['No configured high/medium static rule fired within the represented scope. This is not merge approval.'] : []), ...(!run ? ['Model review has not run. Attention currently reflects static observations only.'] : [])] };
}
