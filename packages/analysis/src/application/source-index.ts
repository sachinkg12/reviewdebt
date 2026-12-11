import { sourceFactsKey } from '@reviewdebt/graph';
import type { Snapshot, SourceFacts, SourceParser } from '@reviewdebt/graph';
import type { StateStore } from '../ports/storage.js';
import { digest } from '../domain/hash.js';
export async function indexSources(snapshots: Snapshot[], parsers: SourceParser[], store?: StateStore): Promise<{ facts: Map<string, SourceFacts>; cacheHits: number }> {
  const facts = new Map<string, SourceFacts>(); let cacheHits = 0;
  for (const snapshot of snapshots) for (const file of snapshot.files) {
    const parser = parsers.find((p) => p.supports(file.path)); if (!parser) continue;
    const key = sourceFactsKey(parser, file); if (facts.has(key)) continue;
    const hash = digest({ parser: parser.id, version: parser.version, path: file.path, source: file.digest ?? digest(file.content) });
    const cached = await store?.get<{ version: 1; facts: SourceFacts }>('syntax', hash);
    if (cached?.version === 1 && Array.isArray(cached.facts?.declarations) && Array.isArray(cached.facts?.imports)
      && cached.facts.declarations.every((d) => typeof d.name === 'string' && typeof d.text === 'string' && Number.isInteger(d.line))
      && cached.facts.imports.every((i) => typeof i.specifier === 'string' && Number.isInteger(i.line))) { facts.set(key, cached.facts); cacheHits++; continue; }
    try { const parsed = parser.parse(file); facts.set(key, parsed); await store?.put('syntax', hash, { version: 1, facts: parsed }); }
    catch { /* Graph extraction reports parser failures; one file must not hide the remaining repository. */ }
  }
  return { facts, cacheHits };
}
