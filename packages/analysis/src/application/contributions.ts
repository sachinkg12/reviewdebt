import type { ChangeGraph } from '@reviewdebt/graph';
import type { AnalysisContribution } from '../domain/plugins.js';
/** Merge vocabulary and graph contributions without protocol-specific branches in the application. */
export function mergeContributions(graph: ChangeGraph, contributions: AnalysisContribution[]): void {
  const ids = new Set(graph.nodes.map((n) => n.id)), edges = new Set(graph.edges.map((e) => e.id));
  for (const contribution of contributions) {
    const addition = contribution.graph; if (!addition) continue;
    const next = new Set(addition.nodes.map((n) => n.id));
    if (next.size !== addition.nodes.length || addition.nodes.some((n) => ids.has(n.id)) || addition.edges.some((e) => edges.has(e.id) || (!ids.has(e.source) && !next.has(e.source)) || (!ids.has(e.target) && !next.has(e.target)))) {
      contribution.limitations.push('Graph contribution was rejected because entity IDs or relationship endpoints were invalid.'); continue;
    }
    graph.nodes.push(...addition.nodes); graph.edges.push(...addition.edges);
    for (const n of addition.nodes) ids.add(n.id); for (const e of addition.edges) edges.add(e.id);
    for (const type of addition.entityTypes) if (!graph.ontology.entityTypes.some((t) => t.name === type.name)) graph.ontology.entityTypes.push(type);
    for (const type of addition.relationTypes) if (!graph.ontology.relationTypes.some((t) => t.name === type.name)) graph.ontology.relationTypes.push(type);
  }
  graph.nodes.sort((a, b) => a.id.localeCompare(b.id)); graph.edges.sort((a, b) => a.id.localeCompare(b.id));
}
