import { defaultImportResolvers, importFactsKey, resolveRepositoryImports, sourceFactsKey } from '@reviewdebt/graph';
import type { ImportResolver, ResolvedImportFact, Snapshot, SourceFacts, SourceParser } from '@reviewdebt/graph';
import type { StateStore } from '../ports/storage.js';
import { digest } from '../domain/hash.js';
export interface DependencyIndexStats { snapshotsReused: number; filesReused: number; filesResolved: number }
export async function indexDependencies(snapshots: Snapshot[], parsers: SourceParser[], facts: ReadonlyMap<string, SourceFacts>, store?: StateStore,
  resolvers: ImportResolver[] = defaultImportResolvers): Promise<{ imports: Map<string, ResolvedImportFact[]>; stats: DependencyIndexStats }> {
  const imports = new Map<string, ResolvedImportFact[]>(), stats = { snapshotsReused: 0, filesReused: 0, filesResolved: 0 };
  for (const snapshot of snapshots) {
    const files = new Map(snapshot.files.map((f) => [f.path, f]));
    const versions = resolvers.map((r) => [r.id, r.version]);
    const signatures = snapshot.files.map((f) => [f.path, f.digest ?? digest(f.content)]).sort(([a], [b]) => a!.localeCompare(b!));
    const snapshotKey = digest({ version: 1, signatures, parsers: parsers.map((p) => [p.id, p.version]), versions });
    const expectedPaths = snapshot.files.filter((f) => { const parser = parsers.find((p) => p.supports(f.path)); return parser && facts.has(sourceFactsKey(parser, f)); }).map((f) => f.path);
    const valid = (value: unknown, whole = false): value is Record<string, ResolvedImportFact[]> => !!value && typeof value === 'object' && (!whole || Object.keys(value).length === expectedPaths.length && expectedPaths.every((p) => Object.hasOwn(value, p))) && Object.entries(value).every(([path, entries]) => files.has(path) && Array.isArray(entries) && entries.every((e) => typeof e.specifier === 'string' && Number.isSafeInteger(e.line) && e.line > 0 && (e.target === undefined || files.has(e.target))));
    const cached = await store?.get<{ version: 1; records: Record<string, ResolvedImportFact[]> }>('dependency-snapshots', snapshotKey);
    if (cached?.version === 1 && valid(cached.records, true)) {
      for (const [path, entries] of Object.entries(cached.records)) imports.set(importFactsKey(snapshot.ref, path), entries);
      stats.snapshotsReused++; stats.filesReused += Object.keys(cached.records).length; continue;
    }
    const configuration = signatures.filter(([path]) => /\.(?:json|jsonc)$/.test(path!) || /(?:^|\/)go\.mod$/.test(path!));
    const context = digest({ paths: [...files.keys()].sort(), metadata: resolvers.every((r) => r.cacheScope === 'configuration') ? configuration : signatures, versions });
    const records: Record<string, ResolvedImportFact[]> = Object.create(null);
    for (const file of snapshot.files) {
      const parser = parsers.find((p) => p.supports(file.path)); if (!parser) continue;
      const source = facts.get(sourceFactsKey(parser, file)); if (!source) continue;
      const key = digest({ version: 1, context, path: file.path, imports: source.imports });
      const previous = await store?.get<{ entries: ResolvedImportFact[] }>('dependency-files', key);
      if (previous && valid({ [file.path]: previous.entries })) { records[file.path] = previous.entries; stats.filesReused++; }
      else { records[file.path] = source.imports.flatMap((im) => { const targets = resolveRepositoryImports(im.specifier, file.path, { files }, resolvers); return targets.length ? targets.map((target) => ({ ...im, target })) : [{ ...im }]; }); stats.filesResolved++; await store?.put('dependency-files', key, { entries: records[file.path] }); }
      imports.set(importFactsKey(snapshot.ref, file.path), records[file.path]!);
    }
    await store?.put('dependency-snapshots', snapshotKey, { version: 1, records });
  }
  return { imports, stats };
}
