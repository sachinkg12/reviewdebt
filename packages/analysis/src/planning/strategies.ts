import type { ChangeAnalysis } from '../types.js';
import type { ReviewPlanner } from '../ports/review.js';
import { dependencyPlanner } from './dependency.js';
export interface ReviewStrategy { readonly id: string; readonly planner: ReviewPlanner; prepare(analysis: ChangeAnalysis): ChangeAnalysis }
export const dependencyStrategy: ReviewStrategy = { id: 'dependencies', planner: dependencyPlanner, prepare: (analysis) => analysis };
export const diffOnlyStrategy: ReviewStrategy = {
  id: 'diff-only', planner: dependencyPlanner,
  prepare(analysis) {
    const changed = new Set(analysis.files.filter((f) => f.patch).map((f) => f.path));
    const nodes = analysis.graph.nodes.filter((n) => n.kind === 'component' || (n.path && changed.has(n.path)));
    const ids = new Set(nodes.map((n) => n.id));
    return { ...analysis, contributions: [], files: analysis.files.filter((f) => changed.has(f.path)),
      graph: { ...analysis.graph, nodes, edges: analysis.graph.edges.filter((e) => e.relation !== 'imports' && ids.has(e.source) && ids.has(e.target)), dependencies: [], review: undefined } };
  },
};
export class ReviewStrategies {
  private readonly strategies = new Map<string, ReviewStrategy>();
  constructor(strategies: ReviewStrategy[] = [dependencyStrategy, diffOnlyStrategy]) { for (const strategy of strategies) this.register(strategy); }
  register(strategy: ReviewStrategy): this { if (!strategy.id || this.strategies.has(strategy.id)) throw new Error(`Duplicate review strategy: ${strategy.id}`); this.strategies.set(strategy.id, strategy); return this; }
  get(id: string): ReviewStrategy { const strategy = this.strategies.get(id); if (!strategy) throw new Error(`Unknown review strategy: ${id}`); return strategy; }
  list(): string[] { return [...this.strategies.keys()]; }
}
export const defaultReviewStrategies = new ReviewStrategies();
