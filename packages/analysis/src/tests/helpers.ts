import { analyzeGraph, planReview } from '@reviewdebt/graph';
import type { ChangeAnalysis, Explanation } from '../types.js';
import type { ReviewUnit } from '@reviewdebt/graph';
import { digest } from '../domain/hash.js';
export function analysis(beforeFiles: Record<string, string>, afterFiles: Record<string, string>, head = 'head-one'): ChangeAnalysis {
  const before = { ref: 'base', files: Object.entries(beforeFiles).map(([path, content]) => ({ path, content })) };
  const after = { ref: head, files: Object.entries(afterFiles).map(([path, content]) => ({ path, content })) };
  const graph = analyzeGraph(before, after), paths = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])];
  const files = paths.map((path) => ({ path, before: beforeFiles[path], after: afterFiles[path], patch: beforeFiles[path] === afterFiles[path] ? '' : `--- a/${path}\n+++ b/${path}\n-${beforeFiles[path] ?? ''}\n+${afterFiles[path] ?? ''}\n` }));
  return { id: head, repository: 'fixture', repositoryId: 'fixture', title: 'Fixture change', demo: true, graph, files, warnings: [], contributions: [],
    sourceDigests: Object.fromEntries(paths.map((p) => [p, { before: beforeFiles[p] === undefined ? undefined : digest(beforeFiles[p]), after: afterFiles[p] === undefined ? undefined : digest(afterFiles[p]) }])),
    plan: planReview(graph, files) };
}
export function answer(unit: ReviewUnit): Explanation {
  const id = unit.evidenceIds.find((e) => !e.startsWith('pr:'))!;
  const input = JSON.parse(unit.payload);
  const source = unit.phase === 'synthesis' ? input.reports?.map((r: { explanation: Explanation }) => r.explanation.summary).join(' ') : String(input.source?.excerpt ?? unit.payload).replaceAll('head-one', '').replaceAll('head-two', '');
  return { provider: 'scripted', summary: unit.phase === 'synthesis' ? `Consolidated ${digest(source).slice(0, 12)}` : `Excerpt ${digest(source).slice(0, 12)}`,
    intent: { statement: 'Change the fixture.', basis: 'author-stated', evidenceIds: ['pr:title'] }, changes: [{ statement: `Observed ${digest(source).slice(0, 12)}`, evidenceIds: [id] }],
    effects: [{ statement: 'The caller may observe changed behavior.', evidenceIds: [id], assumption: 'This source path executes.', validation: 'Check the relevant caller and tests.' }], questions: [], unknowns: ['Runtime behavior is unverified.'] };
}
