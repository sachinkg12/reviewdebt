import type { ChangeAnalysis } from '../types.js';
import type { Entity, Edge } from '@reviewdebt/graph';

export interface FileFocusQuery { focus?: string; nearby?: boolean; component?: string; search?: string; offset?: number; limit?: number; changedOnly?: boolean }
const sourceFile = (node: Entity) => node.kind === 'file' || node.kind === 'test';
const key = (value: string) => value.toLowerCase();
function checkedPage(query: FileFocusQuery, fallback: number) {
  const offset = query.offset ?? 0, limit = query.limit ?? fallback;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (query.search?.length ?? 0) > 200 || (query.focus?.length ?? 0) > 1200) throw new Error('Choose bounded file navigation and search.');
  return { offset, limit };
}
export function fileViewNode(node: Entity, analysis: ChangeAnalysis) {
  const file = analysis.files.find((value) => value.path === node.path);
  const location = file?.patch.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
  return { id: node.id, label: node.label, path: node.path, kind: node.kind, change: node.change, component: node.component, before: node.before, after: node.after, files: 1,
    addedLines: node.addedLines, deletedLines: node.deletedLines,
    changeLocation: location ? { before: Number(location[1]), after: Number(location[2]) } : undefined };
}
export function reviewFilePage(analysis: ChangeAnalysis, query: FileFocusQuery = {}) {
  const page = checkedPage(query, 40), search = key(query.search ?? '');
  const component = query.component && analysis.graph.nodes.find((node) => node.kind === 'component' && (node.id === query.component || node.component === query.component));
  if (query.component && !component) throw new Error('Unknown component.');
  const currentPaths=new Set(analysis.repositorySnapshot?.meter.files.map(file=>file.path)??[]),degree=new Map<string,number>();
  if(analysis.repositorySnapshot){const paths=new Map(analysis.graph.nodes.map(node=>[node.id,node.path]));for(const edge of analysis.graph.edges)if(['imports','calls'].includes(edge.relation))for(const id of[edge.source,edge.target]){const path=paths.get(id);if(path)degree.set(path,(degree.get(path)??0)+1);}}
  const files = analysis.graph.nodes.filter((node) => sourceFile(node) && (!component || node.component === component.component) && (!query.changedOnly || node.change !== 'unchanged') && (!search || key(node.path ?? node.label).includes(search)))
    .sort((a, b) => Number(a.change === 'unchanged') - Number(b.change === 'unchanged') || (analysis.repositorySnapshot ? Number(!currentPaths.has(a.path!))-Number(!currentPaths.has(b.path!)) || (degree.get(b.path!)??0)-(degree.get(a.path!)??0) : 0) || Number(a.kind === 'test') - Number(b.kind === 'test') || (a.path ?? a.label).localeCompare(b.path ?? b.label));
  return { files: files.slice(page.offset, page.offset + page.limit).map((node) => fileViewNode(node, analysis)), page: { ...page, total: files.length, displayed: Math.min(page.limit, Math.max(0, files.length - page.offset)), next: page.offset + page.limit < files.length ? page.offset + page.limit : null } };
}
/** File-only projection: exact imports/calls, one-hop context and bounded paths
 * connecting other changed files. Excludes package noise without inventing calls. */
export function projectFileFocus(analysis: ChangeAnalysis, query: FileFocusQuery = {}) {
  checkedPage(query, 24);
  const files = analysis.graph.nodes.filter(sourceFile), byId = new Map(analysis.graph.nodes.map((node) => [node.id, node])), byPath = new Map(files.map((node) => [node.path!, node]));
  const focus = query.focus ? byId.get(query.focus) ?? byPath.get(query.focus) : reviewFilePage(analysis, { component: query.component, changedOnly: true, limit: 1 }).files[0];
  if (query.focus && (!focus || !sourceFile(focus as Entity))) throw new Error('This file is not in the pinned source graph.');
  const fallback = reviewFilePage(analysis, { component: query.component, limit: 1 }).files[0];
  const selected = focus ? byId.get(focus.id)! : fallback ? byId.get(fallback.id)! : undefined;
  const endpoint = (id: string) => { const node = byId.get(id); return node && (sourceFile(node) ? node.id : node.kind === 'symbol' ? byPath.get(node.path!)?.id : undefined); };
  const relations = new Map<string, { id: string; source: string; target: string; relation: string; change: string; evidence: Edge['evidence']; represented: number }>();
  for (const edge of analysis.graph.edges) {
    if (!['imports', 'calls'].includes(edge.relation)) continue;
    const source = endpoint(edge.source), target = endpoint(edge.target);
    if (!source || !target || source === target) continue;
    const relationKey = JSON.stringify([source, target, edge.relation, edge.change]), old = relations.get(relationKey);
    const evidence = edge.evidence.slice(0, 3).map(({ path, line, ref, detail }) => ({ path, line, ref, detail: detail.slice(0, 500) }));
    if (old) { old.represented++; for (const item of evidence) if (old.evidence.length < 3 && !old.evidence.some((saved) => saved.path === item.path && saved.line === item.line && saved.ref === item.ref)) old.evidence.push(item); }
    else relations.set(relationKey, { id: edge.id, source, target, relation: edge.relation, change: edge.change, evidence, represented: 1 });
  }
  const edges = [...relations.values()], outgoing = new Map<string, string[]>(), incoming = new Map<string, string[]>();
  for (const edge of edges) { outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge.target]); incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source]); }
  // Search follows actual edge direction. Hard bounds keep pathological inputs finite.
  const path = (start: string, end: string): string[] => {
    const queue = [[start]], visited = new Set([start]);
    for (let at = 0; at < queue.length && at < 1000; at++) {
      const current = queue[at]!; if (current.at(-1) === end) return current;
      if (current.length >= 5) continue;
      for (const next of outgoing.get(current.at(-1)!) ?? []) if (!visited.has(next)) { visited.add(next); queue.push([...current, next]); if (queue.length >= 1000) break; }
    }
    return [];
  };
  const chosen = new Set<string>(selected ? [selected.id] : []);
  if (selected) {
    for (const changed of files.filter((node) => node.change !== 'unchanged').slice(0, 100)) {
      for (const id of [...path(changed.id, selected.id), ...path(selected.id, changed.id)]) if (chosen.size < 24) chosen.add(id);
    }
    if (query.nearby || chosen.size === 1) for (const id of [...(incoming.get(selected.id) ?? []), ...(outgoing.get(selected.id) ?? [])]) if (chosen.size < 24) chosen.add(id);
  }
  const nodes = [...chosen].map((id) => fileViewNode(byId.get(id)!, analysis)), visible = edges.filter((edge) => chosen.has(edge.source) && chosen.has(edge.target)).slice(0, 80);
  const neighbors = new Set(selected ? [...(incoming.get(selected.id) ?? []), ...(outgoing.get(selected.id) ?? [])] : []);
  const omitted = [...neighbors].filter((id) => !chosen.has(id)).length;
  return { baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, layer: { id: 'files', label: 'File connections' }, component: undefined as { id: string; label: string } | undefined, focus: selected?.id,
    nodes, edges: visible, page: { offset: 0, limit: 24, search: '', displayed: nodes.length, total: nodes.length + omitted, next: null },
    coverage: { displayedRelationships: visible.reduce((sum, edge) => sum + edge.represented, 0), relationshipsBetweenVisibleNodes: visible.length, indexedRelationships: edges.length,
      omittedNeighbors: omitted, note: 'Arrows follow source → dependency. Paths show static imports/calls, not executed behavior. Up to 24 files and 80 relationships are displayed; connections between changed files are searched up to four imports/calls and 1,000 visited paths. External packages are omitted from this file view.' }, limitations: analysis.graph.limitations.slice(0, 8) };
}
