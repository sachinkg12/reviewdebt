import { describe, it, expect, vi } from 'vitest';
import type { Octokit } from '@octokit/rest';
import { writeReviewCheck } from './check-run.js';
import { analyzeGraph, planReview } from '@reviewdebt/graph';
import { collectFindings } from '@reviewdebt/analysis';
import type { ChangeAnalysis } from '@reviewdebt/analysis';
vi.mock('@actions/core', () => ({ warning: vi.fn() }));
function change(): ChangeAnalysis {
  const before = { ref: 'base', files: [{ path: 'src/a.ts', content: 'export const a=0;' }] }, after = { ref: 'head', files: [{ path: 'src/a.ts', content: 'export const a=1;' }] };
  const graph = analyzeGraph(before, after), files = [{ path: 'src/a.ts', before: before.files[0]!.content, after: after.files[0]!.content, patch: '-0\n+1' }];
  const a: ChangeAnalysis = { id: 'a', title: 'Fixture', repository: 'fixture', demo: true, graph, files, plan: planReview(graph, files), warnings: [], contributions: [{ plugin: 'fixture', version: '1', limitations: [], evidence: [], findings: [] }] };
  for (let i = 0; i < 123; i++) {
    a.contributions![0]!.evidence.push({ id: `e:${i}`, label: 'Fixture', sources: [{ path: 'src/a.ts', line: i + 1, ref: 'head', detail: 'Fixture' }] });
    a.contributions![0]!.findings.push({ id: `f:${i}`, rule: 'fixture', subject: String(i), statement: `Fixture finding ${i}`, paths: ['src/a.ts'], evidenceIds: [`e:${i}`], severity: 'medium', category: 'behavior', validation: 'Inspect.' });
  }
  a.findingReview = collectFindings(a); return a;
}
describe('advisory GitHub check adapter', () => {
  it('batches no more than 50 annotations and retains omitted counts without failing the check', async () => {
    const create = vi.fn(async (_input: unknown) => ({ data: { id: 7 } })), update = vi.fn(async () => ({ data: {} }));
    const octokit = { checks: { create, update } } as unknown as Octokit;
    const result = await writeReviewCheck({ octokit, owner: 'o', repo: 'r', analysis: change(), maxAnnotations: 110 });
    expect(create.mock.calls[0]![0]).toMatchObject({ conclusion: 'neutral', head_sha: 'head' });
    expect((create.mock.calls[0]![0] as { output: { annotations: unknown[] } }).output.annotations).toHaveLength(50);
    expect(update).toHaveBeenCalledTimes(2); expect(result).toEqual({ status: 'created', annotations: 110, omitted: 13 });
  });
  it('degrades on denied permission and never annotates a source present only in the base revision', async () => {
    const create = vi.fn(async () => { throw Object.assign(new Error('denied'), { status: 403 }); });
    const result = await writeReviewCheck({ octokit: { checks: { create } } as unknown as Octokit, owner: 'o', repo: 'r', analysis: change() }); expect(result.status).toBe('unavailable');
    const a = change(); a.findingReview!.findings.forEach((f) => f.sources.forEach((s) => { s.ref = 'base'; }));
    const allowed = vi.fn(async () => ({ data: { id: 8 } }));
    expect((await writeReviewCheck({ octokit: { checks: { create: allowed } } as unknown as Octokit, owner: 'o', repo: 'r', analysis: a })).annotations).toBe(0);
  });
});
