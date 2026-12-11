import type { ChangeAnalysis } from '../types.js';
import type { ContextMode } from './types.js';
export interface RetrievalCandidate { path: string; side: 'before' | 'after'; line: number; endLine?: number; priority: number; reason: string }
export interface ContextRetrievalRule { id: string; candidates(analysis: ChangeAnalysis, question: string): RetrievalCandidate[] }
export interface RetrievedContext extends RetrievalCandidate { text: string; startLine: number; endLine: number; complete: boolean }
export interface ConversationContextRetriever { retrieve(analysis: ChangeAnalysis, question: string, explicitPaths: Set<string>, mode: ContextMode, maximum: number, admissible?: (path: string) => boolean): { excerpts: RetrievedContext[]; warnings: string[] } }
const words = (question: string) => [...new Set(question.toLowerCase().split(/[^\p{L}\p{N}_.\/-]+/u).filter((s) => s.length > 2 && !['the','this','that','what','why','how','does','with','about','explain','further','please','changed','change','and','for','are','was','code','from','file','would'].includes(s)))].slice(0, 16);
const findingLocations: ContextRetrievalRule = { id: 'configured-findings', candidates(a) {
  const catalog = new Map(a.contributions?.flatMap((c) => c.evidence.map((e) => [e.id, e] as const)) ?? []);
  return a.contributions?.flatMap((c) => c.findings.flatMap((f) => f.evidenceIds.flatMap((id) => catalog.get(id)?.sources.flatMap((s) => s.ref === a.graph.baseRef || s.ref === a.graph.headRef ? [{ path: s.path, side: s.ref === a.graph.baseRef ? 'before' as const : 'after' as const, line: s.line, priority: f.severity === 'high' ? 90 : 65, reason: `Configured ${f.category} finding: ${f.statement.slice(0, 220)}` }] : []) ?? []))) ?? [];
} };
const callLocations: ContextRetrievalRule = { id: 'declarations-and-callers', candidates(a) {
  return [...(a.graph.review?.functions.filter((f) => f.change !== 'unchanged').flatMap((f) => (['before', 'after'] as const).flatMap((side) => f[side] ? [{ path: f[side]!.evidence.path, side, line: f[side]!.evidence.line, endLine: f[side]!.evidence.endLine, priority: f.signatureChanged ? 70 : 45, reason: `${f.name}: ${side} changed declaration` }] : [])) ?? []), ...(a.graph.review?.calls.map((c) => ({ path: c.evidence.path, side: 'after' as const, line: c.evidence.line, endLine: c.evidence.endLine, priority: 50, reason: `Supported caller ${c.caller} → ${c.callee}` })) ?? [])];
} };
const diffLocations: ContextRetrievalRule = { id: 'diff-locations', candidates(a) {
  return a.files.flatMap((f) => [...f.patch.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/gm)].slice(0, 100).flatMap((m) => (['before', 'after'] as const).flatMap((side, i) => f[side] !== undefined ? [{ path: side === 'before' ? f.previousPath ?? f.path : f.path, side, line: Math.max(1, Number(m[i + 1])), priority: 55, reason: `${side} changed diff region` }] : [])));
} };
const evidenceLocations:ContextRetrievalRule={id:'recorded-evidence-locations',candidates(a,question){
  if(!/coverage|uncovered|instrument|review|attribution|\bai\b/i.test(question))return[];
  const files=a.repositorySnapshot?.meter.files??a.tracking?.files??[];
  return files.flatMap(file=>file.ranges.filter(range=>range.kind!=='non-executable').slice(0,20).map(range=>({path:file.path,side:'after' as const,line:range.startLine,endLine:range.endLine,priority:range.kind==='uncovered'?80:60,reason:`Recorded evidence: ${range.kind}. This is an input record, not proof of runtime behavior.`})));
}};
const questionLocations: ContextRetrievalRule = { id: 'question-text', candidates(a, question) {
  const terms = words(question); return a.files.flatMap((file) => (['after', 'before'] as const).flatMap((side) => {
    const text = file[side]; if (text === undefined) return []; const path = side === 'before' ? file.previousPath ?? file.path : file.path, lower = text.toLowerCase(), pathMatches = terms.filter((term) => path.toLowerCase().includes(term)).length;
    const anchors = terms.flatMap((term) => { const index = lower.indexOf(term); return index < 0 ? [] : [{ path, side, line: text.slice(0, index).split('\n').length, priority: 40 + pathMatches * 30, reason: `Question term ${term} occurs in pinned source` }]; });
    return anchors.length ? anchors.slice(0, 3) : [{ path, side, line: 1, priority: pathMatches * 30 + (file.patch ? 15 : 0), reason: pathMatches ? 'Question matches source path' : 'Available source fallback; no matching evidence location' }];
  }));
} };
/** Extensible location rules; selection is deterministic and does not call a model. */
export class EvidenceContextRetriever implements ConversationContextRetriever {
  private readonly rules = new Map<string, ContextRetrievalRule>();
  constructor(rules = [findingLocations, callLocations, diffLocations, evidenceLocations, questionLocations]) { for (const rule of rules) this.register(rule); }
  register(rule: ContextRetrievalRule): this { if (!rule.id || this.rules.has(rule.id)) throw new Error('Duplicate/empty context retrieval rule.'); this.rules.set(rule.id, rule); return this; }
  retrieve(a: ChangeAnalysis, question: string, explicitPaths: Set<string>, mode: ContextMode, maximum: number, admissible: (path: string) => boolean = () => true) {
    if (mode === 'selected' || maximum <= 0) return { excerpts: [], warnings: [] };
    const connected = new Set(explicitPaths), dependencies = a.graph.dependencies ?? a.graph.edges.filter((e) => e.relation === 'imports').map((e) => ({ source: e.source, target: e.target, change: e.change }));
    for (const edge of dependencies) { const source = edge.source.replace(/^file:/, ''), target = edge.target.replace(/^file:/, ''); if (explicitPaths.has(source) || explicitPaths.has(target)) { connected.add(source); connected.add(target); } }
    for (const finding of a.contributions?.flatMap((c) => c.findings) ?? []) if (finding.paths.some((p) => explicitPaths.has(p))) finding.paths.forEach((p) => connected.add(p));
    const terms = words(question), candidates = [...this.rules.values()].flatMap((rule) => rule.candidates(a, question)).filter((c) => admissible(c.path) && !explicitPaths.has(c.path) && (mode === 'pr' || connected.has(c.path))).map((c) => ({ ...c, priority: c.priority + terms.filter((term) => (c.path + ' ' + c.reason).toLowerCase().includes(term)).length * 20 })).sort((x, y) => y.priority - x.priority || x.path.localeCompare(y.path) || x.side.localeCompare(y.side) || x.line - y.line);
    const excerpts: RetrievedContext[] = [], warnings: string[] = [], seen = new Set<string>(), sourceFiles = new Map(a.files.flatMap((file) => [['before:' + (file.previousPath ?? file.path), file], ['after:' + file.path, file]] as const));
    for (const candidate of candidates) {
      if (excerpts.length >= Math.min(maximum, 8)) break;
      const file = sourceFiles.get(candidate.side + ':' + candidate.path), content = file?.[candidate.side]; if (content === undefined) continue;
      const lines = content.split('\n'); if (candidate.line < 1 || candidate.line > lines.length) continue;
      if (excerpts.some((s) => s.path === candidate.path && s.side === candidate.side && candidate.line >= s.startLine && candidate.line <= s.endLine)) continue;
      const key = `${candidate.path}:${candidate.side}:${candidate.line}`; if (seen.has(key)) continue; seen.add(key);
      if (excerpts.length >= Math.min(maximum, 8)) continue;
      let start = Math.max(1, candidate.line - 5), end = Math.min(lines.length, Math.max(candidate.line + 8, Math.min(candidate.endLine ?? candidate.line, candidate.line + 35)));
      if (Buffer.byteLength(content) <= 5000) { start = 1; end = lines.length; }
      let text = lines.slice(start - 1, end).join('\n');
      while (Buffer.byteLength(text) > 5000 && end > candidate.line) { end--; text = lines.slice(start - 1, end).join('\n'); }
      while (Buffer.byteLength(text) > 5000 && start < candidate.line) { start++; text = lines.slice(start - 1, end).join('\n'); }
      if (Buffer.byteLength(text) > 5000) { warnings.push(`${candidate.path}:${candidate.line}: the evidence line exceeds the excerpt bound and was omitted.`); continue; }
      const complete = start === 1 && end === lines.length && !a.truncatedPaths?.includes(file!.path);
      excerpts.push({ ...candidate, text, startLine: start, endLine: end, complete });
    }
    const omitted = candidates.filter((c) => !excerpts.some((s) => s.path === c.path && s.side === c.side && c.line >= s.startLine && c.line <= s.endLine)).length;
    if (omitted) warnings.push(`${omitted} other candidate evidence locations were not retrieved; the question does not cover all indexed source.`);
    for (const excerpt of excerpts) if (!excerpt.complete) warnings.push(`${excerpt.path} · ${excerpt.side}: only lines ${excerpt.startLine}–${excerpt.endLine} were retrieved (${excerpt.reason}).`);
    return { excerpts, warnings };
  }
}
export const defaultContextRetriever = new EvidenceContextRetriever();
