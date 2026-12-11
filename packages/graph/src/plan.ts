import type { ChangeGraph } from './types.js';
import { sourceBoundaryChunker } from './chunking.js';
import type { ContextChunker } from './chunking.js';

export interface ReviewSource { path: string; patch: string; before?: string; after?: string }
export interface ReviewUnit {
  id: string;
  phase: 'file' | 'boundary' | 'synthesis';
  component: string;
  paths: string[];
  evidenceIds: string[];
  payload: string;
  inputBytes: number;
  part: number;
  parts: number;
}
export interface ReviewPlan {
  budgetBytes: number;
  units: ReviewUnit[];
  changedPaths: string[];
  omittedPaths: string[];
  crossComponentEdges: number;
  representedBoundaryEdges: number;
  totalInputBytes: number;
  maxInputBytes: number;
  limitations: string[];
}
const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Finite byte-bounded requests, with an explicit record of missing files and cross-component edges. */
export function planReview(graph: ChangeGraph, sources: ReviewSource[], budgetBytes = 24000, options: { chunker?: ContextChunker } = {}): ReviewPlan {
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 4000 || budgetBytes > 1000000) throw new Error('Context byte budget must be an integer between 4000 and 1000000.');
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const sourceMap = new Map(sources.map((s) => [s.path, s]));
  const changed = graph.nodes.filter((n) => (n.kind === 'file' || n.kind === 'test') && n.change !== 'unchanged');
  const units: ReviewUnit[] = [], omittedPaths: string[] = [];
  const boundary = graph.edges.filter((e) => e.relation === 'imports' && nodes.get(e.source)?.component !== nodes.get(e.target)?.component &&
    (nodes.get(e.source)?.change !== 'unchanged' || nodes.get(e.target)?.change !== 'unchanged'));
  function append(phase: ReviewUnit['phase'], component: string, paths: string[], evidenceIds: string[], context: object, text: string): void {
    // JSON escaping may multiply source bytes by six. Reserve space for the serialized envelope.
    const envelope = { phase, component, paths, evidenceIds, context, excerpt: '' };
    const overhead = bytes(JSON.stringify(envelope)) + 128;
    if (overhead >= budgetBytes - 256) throw new Error('One graph context envelope exceeds the request budget; increase the budget.');
    const excerpts = (options.chunker ?? sourceBoundaryChunker).split(text, Math.max(1, Math.floor((budgetBytes - overhead) / 6)));
    for (let i = 0; i < excerpts.length; i++) {
      const payload = JSON.stringify({ ...envelope, excerpt: excerpts[i], part: i + 1, parts: excerpts.length });
      const inputBytes = bytes(payload);
      if (inputBytes > budgetBytes) throw new Error('Serialized context exceeded its byte budget.');
      units.push({ id: `${phase}:${units.length + 1}`, phase, component, paths, evidenceIds, payload, inputBytes, part: i + 1, parts: excerpts.length });
    }
  }
  for (const file of changed) {
    const source = sourceMap.get(file.path!);
    if (!source?.patch) { omittedPaths.push(file.path!); continue; }
    const allRelations = graph.edges.filter((e) => e.relation === 'imports' && (e.source === file.id || e.target === file.id));
    const selected = allRelations.slice(0, 8);
    const evidenceIds = [file.id, ...selected.map((e) => e.id)];
    append('file', file.component, [file.path!], evidenceIds, {
      baseRef: graph.baseRef, headRef: graph.headRef, change: file.change,
      relations: selected.map((e) => ({ id: e.id, source: e.source, target: e.target, change: e.change })),
      otherRelations: allRelations.length - selected.length,
      interpretation: 'Literal imports only; external callers and runtime behavior are unknown. Diff excerpts may split a declaration and must be read together.',
    }, source.patch);
  }
  let representedBoundaryEdges = 0;
  for (const edge of boundary) {
    const sourceNode = nodes.get(edge.source)!, targetNode = nodes.get(edge.target)!;
    const paths = [sourceNode.path, targetNode.path].filter((p): p is string => !!p);
    const declarations = graph.nodes.filter((n) => n.kind === 'symbol' && paths.includes(n.path!) && n.change !== 'unchanged');
    const excerpts = paths.flatMap((path) => {
      const s = sourceMap.get(path);
      return s ? [`FILE ${path}\n${s.patch || `UNCHANGED DEPENDENCY SOURCE\n${s.after ?? s.before ?? 'Source unavailable.'}`}`]
        : [`FILE ${path}: dependency source is not included in this unit.`];
    }).join('\n\n');
    append('boundary', sourceNode.component, paths, [edge.id, edge.source, edge.target], {
      baseRef: graph.baseRef, headRef: graph.headRef, dependency: edge,
      declarations: declarations.slice(0, 6).map((n) => ({ id: n.id, name: n.label, change: n.change, before: n.before, after: n.after })),
      omittedDeclarations: Math.max(0, declarations.length - 6),
      task: 'Check the interface between these files. Report only evidence-supported observations; describe possible effects as hypotheses and state what caller information is missing.',
    }, excerpts);
    representedBoundaryEdges++;
  }
  // Pack related excerpts rather than paying for one model request per tiny file.
  // Every original envelope remains intact; crossing a budget creates a new request.
  const grouped = new Map<string, ReviewUnit[]>();
  for (const unit of units) {
    const key = `${unit.phase}\0${unit.component}`;
    const list = grouped.get(key) ?? []; list.push(unit); grouped.set(key, list);
  }
  const packed: ReviewUnit[] = [];
  for (const list of grouped.values()) {
    let batch: ReviewUnit[] = [];
    const merge = (items: ReviewUnit[]): ReviewUnit => {
      if (items.length === 1) return items[0]!;
      const first = items[0]!, paths = [...new Set(items.flatMap((u) => u.paths))], evidenceIds = [...new Set(items.flatMap((u) => u.evidenceIds))];
      const payload = JSON.stringify({ phase: first.phase, component: first.component, paths, evidenceIds,
        excerpts: items.map((u) => JSON.parse(u.payload)) });
      return { ...first, paths, evidenceIds, payload, inputBytes: bytes(payload), part: 1, parts: 1 };
    };
    for (const unit of list) {
      const candidate = merge([...batch, unit]);
      if (batch.length && candidate.inputBytes > budgetBytes) { packed.push(merge(batch)); batch = [unit]; }
      else batch.push(unit);
    }
    if (batch.length) packed.push(merge(batch));
  }
  const planned = packed.map((u, i) => ({ ...u, id: `${u.phase}:${i + 1}` }));
  return { budgetBytes, units: planned, changedPaths: changed.map((n) => n.path!), omittedPaths,
    crossComponentEdges: boundary.length, representedBoundaryEdges,
    totalInputBytes: planned.reduce((s, u) => s + u.inputBytes, 0), maxInputBytes: planned.reduce((max, u) => Math.max(max, u.inputBytes), 0),
    limitations: [
      'This bounds the serialized evidence payload in UTF-8 bytes, not exact model tokens or the complete provider request. Reserve separate room for instructions, output, and provider overhead.',
      'Diff hunks, declaration starts, and lines are preferred split boundaries. A declaration larger than the budget can still span excerpts; part metadata must be retained.',
      'Planning a request is not reviewing it. Execution status and provider failures must be reported separately.',
      'Splitting and including dependencies does not prove that a model preserves every cross-file invariant. Semantic accuracy requires independent evaluation.',
      'Cross-component units repeat endpoint diffs and may themselves span requests; this baseline is intentionally measurable rather than claimed optimal.',
      'External services, dynamic dispatch, custom path aliases, and runtime traffic are not established by this import graph.',
    ] };
}
