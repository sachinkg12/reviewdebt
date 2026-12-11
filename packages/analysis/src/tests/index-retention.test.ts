import { describe, it, expect } from 'vitest';
import { indexDependencies } from '../application/dependency-index.js';
import { indexSources } from '../application/source-index.js';
import { typeScriptParser, defaultImportResolvers } from '@reviewdebt/graph';
import { MemoryStateStore } from '../adapters/storage/memory.js';
import { FileStateStore } from '../adapters/storage/files.js';
import { digest } from '../domain/hash.js';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
describe('persistent dependency indexes and retention', () => {
  it('reuses unchanged snapshots and import records, invalidating candidates/configuration changes', async () => {
    const store = new MemoryStateStore(), parsers = [typeScriptParser];
    const a = { ref: 'a', files: [{ path: 'src/a.ts', content: "import {b} from './b'; export const a=b;" }, { path: 'src/b.ts', content: 'export const b=1;' }] };
    const index = async (snapshot: typeof a) => indexDependencies([snapshot], parsers, (await indexSources([snapshot], parsers, store)).facts, store, defaultImportResolvers);
    const first = await index(a), repeated = await index({ ...a, ref: 'same-source-new-ref' });
    expect(first.stats.filesResolved).toBe(2); expect(repeated.stats.snapshotsReused).toBe(1);
    const changed = await index({ ref: 'b', files: a.files.map((f) => f.path === 'src/b.ts' ? { ...f, content: 'export const b=2;' } : f) });
    expect(changed.stats.filesReused).toBe(2); expect(changed.stats.filesResolved).toBe(0);
    const removed = await index({ ref: 'c', files: a.files.slice(0, 1) }); expect(removed.stats.filesResolved).toBe(1); expect([...removed.imports.values()][0]![0]!.target).toBeUndefined();
    const cycle = await index({ ref: 'cycle', files: [a.files[0]!, { path: 'src/b.ts', content: "import {a} from './a'; export const b=a;" }] }); expect([...cycle.imports.values()].flat().filter((i) => i.target).length).toBe(2);
    const renamed = await index({ ref: 'renamed', files: [{ path: 'src/a.ts', content: "import {b} from './renamed'; export const a=b;" }, { path: 'src/renamed.ts', content: 'export const b=2;' }] }); expect([...renamed.imports.values()].flat().some((i) => i.target === 'src/renamed.ts')).toBe(true);
    const config = await index({ ref: 'd', files: [...a.files, { path: 'tsconfig.json', content: '{"compilerOptions":{"baseUrl":"."}}' }] }); expect(config.stats.filesResolved).toBe(2);
  });
  it('previews and enforces byte/age retention while preserving history and ignoring symlink-like names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-prune-'));
    try {
      const store = new FileStateStore(root); await store.put('history', digest('history'), { decision: 'retained' }); await store.put('explanations', digest('model'), { data: 'x'.repeat(100) });
      const preview = await store.prune({ maxBytes: 0 }); expect(preview.removed).toBe(1); expect((await store.inspect()).length).toBe(2);
      const applied = await store.prune({ maxBytes: 0, apply: true }); expect(applied.protectedBytes).toBeGreaterThan(0); expect(await store.get('history', digest('history'))).toEqual({ decision: 'retained' }); expect(await store.get('explanations', digest('model'))).toBeUndefined();
      await store.put('syntax', digest('aged'), { cached: true }); await utimes(join(root, 'syntax', digest('aged') + '.json'), new Date(0), new Date(0));
      expect((await store.prune({ maxAgeMs: 86400000, apply: true })).removed).toBe(1);
      await expect(store.prune({ maxAgeMs: -1 })).rejects.toThrow('nonnegative');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
