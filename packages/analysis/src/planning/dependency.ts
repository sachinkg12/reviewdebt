import { planReview } from '@reviewdebt/graph';
import type { ReviewPlanner, ReviewScheduler } from '../ports/review.js';
export const dependencyPlanner: ReviewPlanner = { id: 'dependencies', version: '2', plan: (analysis, bytes) => planReview(analysis.graph, analysis.files, bytes) };
export const reviewScheduler: ReviewScheduler = {
  id: 'findings-and-boundaries',
  order(units, analysis) {
    const weights = { high: 100, medium: 40, low: 10, info: 1 };
    const findings = analysis.contributions?.flatMap((c) => c.findings) ?? [];
    const score = (unit: (typeof units)[number]) => findings.reduce((s, f) => s + (f.paths.some((p) => unit.paths.includes(p)) ? weights[f.severity] : 0), 0)
      + (unit.phase === 'boundary' ? 5 : 0);
    return units.map((u, index) => ({ u, index, score: score(u) })).sort((a, b) => b.score - a.score || a.index - b.index).map((v) => v.u);
  },
};
