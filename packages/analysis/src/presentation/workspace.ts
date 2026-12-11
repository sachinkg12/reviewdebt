import { projectFileFocus } from './file-focus.js';
import type { ChangeAnalysis } from '../types.js';
import type { Entity, Edge } from '@reviewdebt/graph';
import { collectFindings, reviewAttention } from '../domain/findings.js';
export interface ReviewViewQuery { component?: string; focus?: string; nearby?: boolean; layer?: string; search?: string; offset?: number; limit?: number; changedOnly?: boolean }
export interface ViewNode { id: string; label: string; kind: string; change: string; component: string; path?: string; before?: Entity['before']; after?: Entity['after']; files: number; context?: boolean }
export interface ViewEdge { id: string; source: string; target: string; relation: string; change: string; evidence: Edge['evidence']; represented: number }
export function viewPage(query: ReviewViewQuery, max = 100) {
  const offset = query.offset ?? 0, limit = query.limit ?? Math.min(50, max);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > max || query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 200) || query.component !== undefined && (typeof query.component !== 'string' || query.component.length > 1000)) throw new Error('Choose bounded view pagination and search.');
  return { offset, limit, search: (query.search ?? '').toLowerCase() };
}
export interface ReviewGraphLayer { id: string; label: string; select(analysis: ChangeAnalysis): Entity[]; project?(analysis: ChangeAnalysis, query: ReviewViewQuery): ReturnType<typeof projectFileFocus>; acceptsEdge?(edge: Edge): boolean; endpoint(node: Entity, componentIds: Map<string,string>): string | undefined }
export class ReviewGraphLayers {
  private readonly entries = new Map<string, ReviewGraphLayer>();
  register(layer: ReviewGraphLayer): this { if (!layer.id || this.entries.has(layer.id)) throw new Error('Duplicate/empty graph layer.'); this.entries.set(layer.id,layer); return this; }
  get(id: string): ReviewGraphLayer { const layer=this.entries.get(id); if(!layer)throw new Error('Unsupported graph view layer.');return layer; }
  list() { return [...this.entries.values()].map(({id,label})=>({id,label})); }
}
export const defaultReviewGraphLayers = new ReviewGraphLayers()
  .register({ id: 'files', label: 'File connections', select: (a) => a.graph.nodes.filter((n) => ['file','test'].includes(n.kind)), endpoint: (n) => n.id, project: projectFileFocus })
  .register({id:'components',label:'Components and dependencies',select:(a)=>a.graph.nodes.filter((n)=>n.kind==='component'),endpoint:(n,ids)=>ids.get(n.component)})
  .register({id:'boundaries',label:'Services, contracts and consumers',acceptsEdge:(edge)=>edge.relation.startsWith('resource_'),select:(a)=>{const edges=a.graph.edges.filter((e)=>e.relation.startsWith('resource_')), ids=new Set(edges.flatMap((e)=>[e.source,e.target]));return a.graph.nodes.filter((n)=>ids.has(n.id));},endpoint:(n)=>n.id});
export function projectReviewGraph(analysis: ChangeAnalysis, query: ReviewViewQuery = {}, layers: ReviewGraphLayers = defaultReviewGraphLayers) {
  const layer = layers.get(query.layer ?? 'components');
  if (layer.project) return layer.project(analysis, query);
  if (query.component && layer.id !== 'components') throw new Error('Component drill-down belongs to the components layer.');
  const page = viewPage(query), graph = analysis.graph, byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const fileNodes = graph.nodes.filter((n) => n.path && ['file', 'test'].includes(n.kind));
  const componentNodes = graph.nodes.filter((n) => n.kind === 'component');
  const componentFiles = new Map<string, { count: number; search: string[] }>();
  for (const file of fileNodes) { const group = componentFiles.get(file.component) ?? { count: 0, search: [] }; group.count++; group.search.push(file.path!); componentFiles.set(file.component, group); }

  if (query.component && !componentNodes.some((n) => n.id === query.component || n.component === query.component)) throw new Error('The selected component is not in this pinned graph.');
  const component = query.component ? componentNodes.find((n) => n.id === query.component || n.component === query.component)! : undefined;
  // A component opens a file graph. Symbol/call endpoints are grouped by their
  // pinned file; exact declarations remain available through relationship evidence.
  const fileByPath = new Map(fileNodes.map((n) => [n.path!, n.id]));
  const drillEndpoint = (id: string) => { const node = byId.get(id); return node?.kind === 'symbol' ? fileByPath.get(node.path!) : id; };
  const related = new Set<string>(), degree = new Map<string, number>();
  const projectedEdges: { edge: Edge; source: string; target: string }[] = [];
  const componentIds = new Map(componentNodes.map((n) => [n.component, n.id]));
  for (const edge of graph.edges) {
    if (['contains', 'declares'].includes(edge.relation) || !component && layer.acceptsEdge && !layer.acceptsEdge(edge)) continue;
    if (component && ![byId.get(edge.source)?.component, byId.get(edge.target)?.component].includes(component.component)) continue;
    const source = component ? drillEndpoint(edge.source) : (byId.has(edge.source) ? layer.endpoint(byId.get(edge.source)!, componentIds) : undefined);
    const target = component ? drillEndpoint(edge.target) : (byId.has(edge.target) ? layer.endpoint(byId.get(edge.target)!, componentIds) : undefined);
    if (!source || !target || source === target) continue;
    related.add(source); related.add(target);
    degree.set(source, (degree.get(source) ?? 0) + 1); degree.set(target, (degree.get(target) ?? 0) + 1);
    projectedEdges.push({ edge, source, target });
  }
  let candidates = component ? graph.nodes.filter((n) => ['file', 'test', 'external', 'resource', 'consumer'].includes(n.kind) && (n.component === component.component || related.has(n.id))) : layer.select(analysis);
  candidates = candidates.filter((n) => (!query.changedOnly || n.change !== 'unchanged' || n.potentiallyAffected) && (!page.search || [n.label, n.path ?? '', n.component, ...(!component ? componentFiles.get(n.component)?.search ?? [] : [])].join(' ').toLowerCase().includes(page.search))).sort((a, b) => (component ? Number(a.component !== component.component) - Number(b.component !== component.component) : 0) || Number(a.change === 'unchanged') - Number(b.change === 'unchanged') || (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || (a.path ?? a.label).localeCompare(b.path ?? b.label) || a.id.localeCompare(b.id));
  const chosen = candidates.slice(page.offset, page.offset + page.limit), ids = new Set(chosen.map((n) => n.id)), edges = new Map<string, ViewEdge>();
  const totalRelationships = projectedEdges.length;
  const boundedEvidence = ({ path, line, ref, detail }: Edge['evidence'][number]) => ({ path, line, ref, detail: detail.slice(0, 500) });
  for (const { edge, source, target } of projectedEdges) {
    if (!ids.has(source) || !ids.has(target)) continue;
    const key = JSON.stringify([source, target, edge.relation, edge.change]), old = edges.get(key);
    if (old) { old.represented++; for (const raw of edge.evidence) { const item = boundedEvidence(raw); if (old.evidence.length < 3 && !old.evidence.some((e) => JSON.stringify(e) === JSON.stringify(item))) old.evidence.push(item); } }
    else edges.set(key, { id: edge.id, source, target, relation: edge.relation, change: edge.change, evidence: edge.evidence.slice(0, 3).map(boundedEvidence), represented: 1 });
  }
  const allEdges = [...edges.values()], shownEdges = allEdges.slice(0, 250);
  return { baseRef: graph.baseRef, headRef: graph.headRef, layer: { id: layer.id, label: layer.label }, component: component ? { id: component.id, label: component.label } : undefined,
    nodes: chosen.map((n): ViewNode => ({ id: n.id, label: n.label.slice(0, 180), path: n.path, kind: n.kind, change: n.change, component: n.component, before: n.before, after: n.after, files: component ? 1 : componentFiles.get(n.component)?.count ?? 0, context: !!component && n.component !== component.component })), edges: shownEdges,
    page: { ...page, displayed: chosen.length, total: candidates.length, next: page.offset + page.limit < candidates.length ? page.offset + page.limit : null },
    coverage: { displayedRelationships: shownEdges.reduce((n, e) => n + e.represented, 0), relationshipsBetweenVisibleNodes: allEdges.reduce((n, e) => n + e.represented, 0), indexedRelationships: totalRelationships, note: `${component ? 'Symbol and call relationships are grouped by file; exact locations remain in their evidence. ' : ''}Only relationships between displayed nodes are drawn. Missing or dynamic callers are unknown; imports do not prove runtime execution.` }, limitations: graph.limitations.slice(0, 8) };
}
export function reviewWorkspaceOverview(analysis: ChangeAnalysis) {
  const findingReview = analysis.findingReview ?? collectFindings(analysis, analysis.semanticReview), attention = reviewAttention(analysis);
  const changedFunctions = analysis.graph.review?.functions.filter((f) => f.change !== 'unchanged') ?? [], contracts = analysis.contributions?.flatMap((c) => c.operations?.filter((o) => o.change !== 'unchanged') ?? []) ?? [];
  const statements = [...changedFunctions.slice(0, 4).map((f) => f.change==='modified'&&!f.signatureChanged ? `${f.name}: implementation changed; signature ${f.after?.signature ?? 'unknown'}. Runtime effects require inspection.` : `${f.name}: ${f.before?.signature ?? 'absent'} → ${f.after?.signature ?? 'absent'}`), ...contracts.slice(0, 4).map((o) => `${o.method} ${o.route}: ${o.change}`)].map((text) => text.slice(0, 700));
  return { target: analysis.target, repositorySummary: analysis.repositorySnapshot?.summary, graphLayers: defaultReviewGraphLayers.list(), id: analysis.id, revisionStatus: analysis.revisionStatus, reportOrigin: analysis.importedReview?.origin, title: analysis.title, repository: analysis.repository, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, demo: analysis.demo, attention,
    explanation: analysis.semanticReview?.explanation ?? analysis.importedReview?.explanation, interpretation: analysis.semanticReview ? `Model processing ${analysis.semanticReview.status}` : analysis.importedReview ? analysis.importedReview.note : 'No model interpretation has run. The overview below reports configured source observations.',
    changes: statements, metrics: analysis.graph.metrics, sourceCoverage: analysis.sourceCoverage, modelCoverage: analysis.semanticReview?.coverage,
    findingCount: findingReview.findings.length, disagreements: findingReview.disagreements.length, questions: findingReview.findings.filter((f) => f.validation).slice(0, 6).map((f) => ({ findingId: f.id, statement: f.statement, question: f.validation, sources: f.sources.slice(0, 3) })),
    ownership: analysis.ownership ? { ...analysis.ownership, files: analysis.ownership.files.slice(0, 100).map((file) => ({ ...file, owners: file.owners.slice(0, 20), totalOwners: file.owners.length })), totalFiles: analysis.ownership.files.length, displayedFiles: Math.min(100, analysis.ownership.files.length), limitations: [...analysis.ownership.limitations, ...(analysis.ownership.files.length > 100 ? ['Only the first 100 changed-file ownership rows are included in this overview; the complete backend record is not transmitted as a summary.'] : [])] } : undefined, validation: analysis.validationEvidence ?? { status: 'unavailable', headRef: analysis.graph.headRef, checks: [], warnings: ['CI/check evidence was not acquired. No claim that project tests ran.'] },
    limits: [...analysis.warnings.slice(0, 10), 'Source/model coverage, declared owners and reviewer decisions are not proof of correctness or merge approval.'] };
}
export function reviewFindingPage(analysis: ChangeAnalysis, query: ReviewViewQuery = {}) {
  const page = viewPage(query), current = analysis.findingReview ?? collectFindings(analysis, analysis.semanticReview), history = analysis.history?.findings ?? [];
  const records = new Map(current.findings.map((f) => [f.id, { ...f, ...(history.find((h) => h.id === f.id) ?? {}) }]));
  for (const item of history) if (!records.has(item.id)) records.set(item.id, item);
  const component = query.component ? analysis.graph.nodes.find((n) => n.kind === 'component' && (n.id === query.component || n.component === query.component)) : undefined;
  if (query.component && !component) throw new Error('Unknown component.');
  const paths = component ? new Set(analysis.graph.nodes.filter((n) => n.component === component.component).flatMap((n) => n.path ? [n.path] : [])) : undefined;
  const rows = [...records.values()].filter((f) => (!paths || f.paths.some((path) => paths.has(path))) && (!page.search || `${f.statement} ${f.paths.join(' ')} ${f.rule}`.toLowerCase().includes(page.search))).sort((a, b) => a.id.localeCompare(b.id));
  return { findings: rows.slice(page.offset, page.offset + page.limit), page: { ...page, total: rows.length, displayed: Math.min(page.limit, Math.max(0, rows.length - page.offset)), next: page.offset + page.limit < rows.length ? page.offset + page.limit : null }, disagreements: current.disagreements.slice(0, 20) };
}
export function reviewOntology(analysis: ChangeAnalysis) {
  return { baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, entityTypes: analysis.graph.ontology.entityTypes.map((e) => ({ ...e, count: analysis.graph.nodes.filter((n) => n.kind === e.name).length })), relationTypes: analysis.graph.ontology.relationTypes, limitations: analysis.graph.limitations, note: 'Source structure vocabulary; not a complete business ontology or runtime trace.' };
}
