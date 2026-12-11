import type { ReviewUnit } from '@reviewdebt/graph';
import type { ChangeAnalysis, Explanation } from '../types.js';
import { digest } from '../domain/hash.js';
import { promptFor } from '../explain.js';
export interface CachedExplanation { version: 2; provider: string; baseRef: string; headRef: string; explanation: Explanation }
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !['baseRef', 'headRef', 'ref'].includes(key)).map(([key, v]) => [key, canonical(v)]));
  return value;
}
/** Invalidate on the unit, direct callers, and transitive dependencies, not on an unrelated head SHA. */
export function unitCacheKey(analysis: ChangeAnalysis, unit: ReviewUnit, provider: string, outputTokens: number, sourceSharingPolicy: { deniedPaths?: string[] } = {}): string {
  const dependencies = analysis.graph.dependencies ?? analysis.graph.edges.filter((e) => e.relation === 'imports').map((e) => ({ source: e.source.replace(/^file:/, ''), target: e.target.replace(/^file:/, ''), change: e.change }));
  const outgoing = new Map<string, string[]>(), incoming = new Map<string, string[]>();
  for (const e of dependencies) {
    outgoing.set(e.source, [...(outgoing.get(e.source) ?? []), e.target]); incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  }
  const paths = new Set(unit.paths);
  for (const seed of unit.paths) for (const path of incoming.get(seed) ?? []) paths.add(path);
  const queue = [...paths];
  for (let i = 0; i < queue.length; i++) for (const path of outgoing.get(queue[i]!) ?? []) if (!paths.has(path)) { paths.add(path); queue.push(path); }
  const sourceMap = new Map(analysis.files.map((f) => [f.path, f]));
  const context = [...paths].sort().map((path) => ({ path, digests: analysis.sourceDigests?.[path] ?? {
    before: sourceMap.get(path)?.before === undefined ? undefined : digest(sourceMap.get(path)!.before),
    after: sourceMap.get(path)?.after === undefined ? undefined : digest(sourceMap.get(path)!.after),
  } }));
  return digest({ sourceSharingPolicy: [...(sourceSharingPolicy.deniedPaths ?? [])].sort(), sourceSharingPolicyVersion: '1', version: 2, provider, outputTokens, instructions: promptFor({ ...unit, payload: '' }),
    payload: canonical(JSON.parse(unit.payload)), context, versions: analysis.pipelineVersions, plugins: analysis.contributions?.map((c) => [c.plugin, c.version]) ?? [] });
}
export function reusable(entry: CachedExplanation, analysis: ChangeAnalysis, provider: string): boolean {
  if (!entry || entry.version !== 2 || entry.provider !== provider || !entry.explanation) return false;
  // Arbitrary prose containing a prior revision is not rewritten into a potentially false statement.
  const text = JSON.stringify(entry.explanation);
  return ![entry.baseRef, entry.headRef].some((ref) => ref && ref !== analysis.graph.baseRef && ref !== analysis.graph.headRef && text.includes(ref));
}
