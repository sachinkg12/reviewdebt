import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import { analyzeGraph, planReview } from '@reviewdebt/graph';

// A synthetic chain, including imports between 20-file components. This is not a model-quality benchmark.
function run(count) {
  const base = [], head = [], patches = [];
  for (let i = 0; i < count; i++) {
    const group = Math.floor(i / 20), path = `src/module${group}/f${i}.ts`;
    const previous = Math.floor((i - 1) / 20);
    const prefix = i ? `import { value${i - 1} } from '${previous === group ? './' : `../module${previous}/`}f${i - 1}';\n` : '';
    const before = `${prefix}export const value${i} = () => ${i ? `value${i - 1}()` : '0'} + 1;\n`;
    const after = before.replace(/\+ 1;/, '+ 2;');
    base.push({ path, content: before }); head.push({ path, content: after });
    patches.push({ path, patch: `--- a/${path}\n+++ b/${path}\n-${before}\n+${after}` });
  }
  const started = performance.now();
  const graph = analyzeGraph({ ref: 'synthetic-base', files: base }, { ref: 'synthetic-head', files: head });
  const plan = planReview(graph, patches, 8000);
  const elapsedMs = performance.now() - started;
  if (plan.omittedPaths.length || plan.maxInputBytes > 8000 || graph.metrics.changedFiles !== count) throw new Error('Scale invariant failed.');
  return { files: count, components: graph.metrics.changedComponents, relationships: graph.edges.length, requests: plan.units.length,
    boundaryEdges: plan.crossComponentEdges, maxPayloadBytes: plan.maxInputBytes, totalPayloadBytes: plan.totalInputBytes,
    elapsedMs: Math.round(elapsedMs), processRssMB: Math.round(process.memoryUsage().rss / 1048576), omittedPaths: plan.omittedPaths.length };
}
const results = [50, 200, 1000, 2000].map(run);
const output = JSON.stringify({ kind: 'synthetic-extraction-and-planning-smoke-test', node: process.version, platform: `${process.platform}/${process.arch}`,
  measuredAt: new Date().toISOString(), results, limitations: ['One run per size in one process, without warmup or confidence intervals.',
    'Small JavaScript/TypeScript declarations and a synthetic dependency chain; not representative of real repository complexity.',
    'RSS is process memory after each run, not isolated peak memory.', 'No provider calls, defect evaluation, or human usability measurements.'] }, null, 2) + '\n';
if (process.argv[2]) await writeFile(process.argv[2], output); else process.stdout.write(output);
