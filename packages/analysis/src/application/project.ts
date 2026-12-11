import { sourceConfiguration } from '../domain/source-configuration.js';
import { repositoryIdentity } from '../domain/repository-identity.js';
import { analyzeGraph, typeScriptParser, defaultImportResolvers } from '@reviewdebt/graph';
import type { ComponentRule, SourceParser, ImportResolver } from '@reviewdebt/graph';
import type { RepositorySource, SourceLimits } from '../ports/repository.js';
import type { StateStore } from '../ports/storage.js';
import type { ReviewPlanner } from '../ports/review.js';
import { AnalysisPlugins } from '../domain/plugins.js';
import { collectFindings, reviewAttention } from '../domain/findings.js';
import { digest } from '../domain/hash.js';
import { parseOwnership, reviewOwnership } from '../domain/ownership.js';
import type { ChangeAnalysis } from '../types.js';
import { indexDependencies } from './dependency-index.js';
import { indexSources } from './source-index.js';
import { mergeContributions } from './contributions.js';
import { ResilientStateStore } from '../adapters/storage/resilient.js';

export interface ProjectOptions { logicalRepository?: string; source: RepositorySource; plugins: AnalysisPlugins; planner: ReviewPlanner; store?: StateStore; limits?: Partial<SourceLimits>; components?: ComponentRule[]; parsers?: SourceParser[]; importResolvers?: ImportResolver[] }
/** Application service. Repository, storage, extraction, and planning are injected ports. */
export class ReviewProject {
  constructor(readonly options: ProjectOptions) {}
  async analyze(baseRef: string, headRef: string, title = '', description = ''): Promise<ChangeAnalysis> {
    const { source, plugins, planner } = this.options;
    const identity = this.options.logicalRepository ? repositoryIdentity(source.id, undefined, this.options.logicalRepository) : await source.identity?.() ?? repositoryIdentity(source.id);
    const [baseTip, head] = await Promise.all([source.resolve(baseRef), source.resolve(headRef)]);
    const base = await source.mergeBase(baseTip, head), changes = await source.changes(base, head);
    const changed = new Set(changes.flatMap((c) => [c.path, ...(c.previousPath ? [c.previousPath] : [])]));
    const warnings: string[] = [];
    const store = this.options.store ? new ResilientStateStore(this.options.store, () => warnings.push('Persistent source/index storage is unavailable. Analysis continues without a durable cache.')) : undefined;
    const [before, after] = await Promise.all([source.snapshot(base, changed, { store, limits: this.options.limits }), source.snapshot(head, changed, { store, limits: this.options.limits })]);
    for (const item of [before, after]) if (item.coverage.omitted.length) warnings.push(`${item.snapshot.ref.slice(0, 8)}: indexed ${item.coverage.loaded}/${item.coverage.eligible} eligible files; ${item.coverage.omitted.length} were omitted. Callers and dependencies may be outside the indexed scope.`);
    const configuration = await sourceConfiguration(source,base);
    const components = this.options.components ?? configuration.components;
    const parsers = this.options.parsers ?? [typeScriptParser];
    const index = await indexSources([before.snapshot, after.snapshot], parsers, store);
    const dependencies = await indexDependencies([before.snapshot, after.snapshot], parsers, index.facts, store, this.options.importResolvers);
    const graph = analyzeGraph(before.snapshot, after.snapshot, changes, { components, testRoots:configuration.testRoots, parsers, sourceFacts: index.facts, resolvedImports: dependencies.imports, importResolvers: this.options.importResolvers });
    const files: ChangeAnalysis['files'] = [], truncatedPaths: string[] = [];
    const oldFiles = new Map(before.snapshot.files.map((f) => [f.path, f.content])), newFiles = new Map(after.snapshot.files.map((f) => [f.path, f.content]));
    const patchLimit = this.options.limits?.maxPatchBytes ?? 1000000;
    const omitted = new Set([...before.coverage.omitted, ...after.coverage.omitted].map((o) => o.path));
    const reviewable = changes.filter((c) => !c.isBinary && !c.isGenerated && !omitted.has(c.path) && !omitted.has(c.previousPath ?? c.path) && (oldFiles.has(c.previousPath ?? c.path) || newFiles.has(c.path)));
    const reviewablePaths = new Set(reviewable.map((c) => c.path));
    const patches = await source.patches?.(base, head, reviewable);
    for (const change of changes) {
      let patch = !reviewablePaths.has(change.path) ? '' : patches?.get(change.path) ?? await source.patch(base, head, change);
      if (Buffer.byteLength(patch) > patchLimit) {
        const data = Buffer.from(patch); let end = patchLimit; while (end > 0 && (data[end]! & 0xc0) === 0x80) end--;
        patch = data.subarray(0, end).toString('utf8'); truncatedPaths.push(change.path);
        warnings.push(`${change.path}: diff excerpt was truncated; the file has not been fully represented for model review.`);
      }
      files.push({ path: change.path, ...(change.previousPath ? { previousPath: change.previousPath } : {}), patch, before: oldFiles.get(change.previousPath ?? change.path), after: newFiles.get(change.path) });
    }
    const included = new Set(files.map((f) => f.path));
    for (const n of graph.nodes) if (n.path && (n.kind === 'file' || n.kind === 'test') && !included.has(n.path)) {
      files.push({ path: n.path, patch: '', before: oldFiles.get(n.path), after: newFiles.get(n.path) }); included.add(n.path);
    }
    const contributions = await plugins.analyze({ before: before.snapshot, after: after.snapshot, changed: changes, graph });
    mergeContributions(graph, contributions);
    for (const path of new Set([...graph.nodes.flatMap((n) => n.path ? [n.path] : []), ...contributions.flatMap((c) => c.evidence.flatMap((e) => e.sources.map((s) => s.path)))])) if (!included.has(path) && (oldFiles.has(path) || newFiles.has(path))) { files.push({ path, patch: '', before: oldFiles.get(path), after: newFiles.get(path) }); included.add(path); }
    for (const result of contributions) warnings.push(...result.limitations.filter((s) => s.startsWith('Plugin did not complete:')).map((s) => `${result.plugin}: ${s}`));
    for (const result of contributions) if (result.coverage?.status === 'partial') warnings.push(`${result.plugin}: comparison coverage is incomplete for ${result.coverage.omittedPaths.length} path(s). ${result.limitations.slice(-1)[0] ?? ''}`);
    const sourceDigests = Object.fromEntries([...new Set([...Object.keys(before.digests), ...Object.keys(after.digests)])].sort().map((path) => [path, { before: before.digests[path], after: after.digests[path] }]));
    const pipelineVersions = Object.fromEntries([['engine', '4'], ['source-sharing-policy', '1'], ['source-calls', '4'], [`planner:${planner.id}`, planner.version], ...plugins.list().map((p) => [`plugin:${p.id}`, p.version]), ...parsers.map((p) => [`parser:${p.id}`, p.version]), ...(this.options.importResolvers ?? defaultImportResolvers).map((r) => [`resolver:${r.id}`, r.version ?? 'unversioned'])]);
    const analysis: ChangeAnalysis = { id: digest({ repository: source.id, comparisonBase: baseTip, base, head, title, description, pipelineVersions }).slice(0, 24), pipelineVersions,
      indexReuse: { parserFacts: index.cacheHits, ...dependencies.stats }, repositoryId: identity.id, repositoryIdentity: identity, sourceClassification:{version:2,testRoots:configuration.testRoots}, sourceContextId: source.id, repository: identity.name, title: title || `${baseRef} → ${headRef}`, description, demo: false,
      target: {kind:'comparison',baseRef:base,headRef:head}, comparisonBaseRef: baseTip, graph, files, contributions, sourceDigests, truncatedPaths, sourceCoverage: { before: before.coverage, after: after.coverage },
      warnings: ['Analysis reads committed snapshots from the merge base without executing application code.', ...warnings],
      plan: { budgetBytes: 24000, units: [], changedPaths: [], omittedPaths: [], crossComponentEdges: 0, representedBoundaryEdges: 0, totalInputBytes: 0, maxInputBytes: 0, limitations: [] } };
    let ownershipPolicy;
    for (const path of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
      try { const text = await source.read(baseTip, path); if (text !== undefined) { ownershipPolicy = parseOwnership(text, path, baseTip); break; } }
      catch { analysis.warnings.push(`${path}: base ownership declaration could not be read. Responsibility remains unverified.`); break; }
    }
    analysis.ownership = reviewOwnership(changes.map((change) => change.path), ownershipPolicy);
    analysis.plan = planner.plan(analysis, 24000);
    analysis.findingReview = collectFindings(analysis); analysis.attention = reviewAttention(analysis);
    try { await this.options.store?.maintain?.(); } catch { analysis.warnings.push('State retention maintenance failed; source analysis remains available.'); }
    return analysis;
  }
}
