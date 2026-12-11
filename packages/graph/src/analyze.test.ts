import { describe, expect, it } from 'vitest';
import { analyzeGraph, planReview, toJsonLd } from './index.js';
const snap = (ref: string, files: Record<string, string>) => ({ ref, files: Object.entries(files).map(([path, content]) => ({ path, content })) });

describe('snapshot comparison', () => {
  it('preserves before/after relationships, unchanged callers, test connections, and source references', () => {
    const old = { 'src/lib/a.ts': 'export function a() { return 1; }', 'src/api/b.ts': "import { a } from '../lib/a.js'; export const b = a;", 'test/b.test.ts': "import { b } from '../src/api/b'; b();" };
    const g = analyzeGraph(snap('base', old), snap('head', { ...old, 'src/lib/a.ts': 'export function a() { return null; }' }));
    expect(g.metrics.changedFiles).toBe(1); expect(g.metrics.potentiallyAffectedFiles).toBe(2); expect(g.metrics.connectedTests).toBe(1);
    expect(g.nodes.find((n) => n.id === 'symbol:src/lib/a.ts#a')?.change).toBe('modified');
    expect(g.edges.find((e) => e.source === 'file:src/api/b.ts' && e.relation === 'imports')).toMatchObject({ change: 'unchanged', target: 'file:src/lib/a.ts' });
    expect(g.edges.flatMap((e) => e.evidence).every((e) => e.line >= 1 && ['base', 'head'].includes(e.ref))).toBe(true);
  });
  it('distinguishes added and removed imports, even when a module is imported twice', () => {
    const a = { 'src/a.ts': 'export const a = 1;', 'src/b.ts': 'export const b = 2;', 'src/index.ts': "import { a } from './a'; a;" };
    const b = { ...a, 'src/index.ts': "import { b } from './b'; export { b as c } from './b';" };
    const g = analyzeGraph(snap('a', a), snap('b', b));
    expect(g.edges.find((e) => e.source === 'file:src/index.ts' && e.target === 'file:src/a.ts')?.change).toBe('removed');
    expect(g.edges.find((e) => e.source === 'file:src/index.ts' && e.target === 'file:src/b.ts')?.change).toBe('added');
  });
  it('handles deleted dependencies, cycles, custom boundaries and deterministic output', () => {
    const old = { 'src/a.ts': "import './b'; export const a = 1;", 'src/b.ts': "import './a'; export const b = 2;" };
    const g = analyzeGraph(snap('a', old), snap('b', { 'src/a.ts': old['src/a.ts'] }), undefined, { components: [{ prefix: 'src', name: 'Engine' }] });
    expect(g.nodes.find((n) => n.id === 'file:src/b.ts')?.change).toBe('removed');
    expect(g.nodes.find((n) => n.id === 'file:src/a.ts')?.potentiallyAffected).toBe(true);
    expect(g.nodes.some((n) => n.id === 'component:Engine')).toBe(true);
    const x = analyzeGraph(snap('a', old), snap('b', { ...old, 'src/a.ts': old['src/a.ts'] + '\n// changed' }));
    const y = analyzeGraph(snap('a', Object.fromEntries(Object.entries(old).reverse())), snap('b', { ...old, 'src/a.ts': old['src/a.ts'] + '\n// changed' }));
    expect(x).toEqual(y); expect(JSON.stringify(toJsonLd(x))).toContain('urn:reviewdebt:');
  });
  it('retains addition/removal status for files whose source is unavailable', () => {
    const g = analyzeGraph(snap('a', {}), snap('b', {}), [{ path: 'logo.png', status: 'added' }, { path: 'old.bin', status: 'deleted' }]);
    expect(g.nodes.find((n) => n.id === 'file:logo.png')?.change).toBe('added');
    expect(g.nodes.find((n) => n.id === 'file:old.bin')?.change).toBe('removed');
  });
});

describe('bounded review planning', () => {
  it('preserves Unicode excerpts exactly and reports missing patches', () => {
    const g = analyzeGraph(snap('a', { 'src/a.ts': 'export const a=1;', 'src/b.ts': 'export const b=1;' }), snap('b', { 'src/a.ts': 'export const a=2;', 'src/b.ts': 'export const b=2;' }));
    const patch = '😀\n"\\\t変更'.repeat(10000), p = planReview(g, [{ path: 'src/a.ts', patch }], 4000);
    expect(p.units.every((u) => new TextEncoder().encode(u.payload).length <= 4000)).toBe(true);
    expect(p.units.filter((u) => u.phase === 'file').flatMap((u) => { const data = JSON.parse(u.payload); return data.excerpts ? data.excerpts.map((e: { excerpt: string }) => e.excerpt) : [data.excerpt]; }).join('')).toBe(patch);
    expect(p.omittedPaths).toEqual(['src/b.ts']);
  });
  it('plans all 2000 changed files without exceeding the payload budget', () => {
    const old: Record<string, string> = {}, next: Record<string, string> = {}, patches = [];
    for (let i = 0; i < 2000; i++) { const path = `src/module${Math.floor(i / 20)}/f${i}.ts`; old[path] = `export const value${i} = 1;`; next[path] = `export const value${i} = 2;`; patches.push({ path, patch: `-export const value${i} = 1;\n+export const value${i} = 2;` }); }
    const g = analyzeGraph(snap('a', old), snap('b', next)), p = planReview(g, patches, 8000);
    expect(g.metrics.changedFiles).toBe(2000); expect(p.omittedPaths).toEqual([]); expect(p.units.filter((u) => u.phase === 'file').length).toBeLessThan(2000);
    expect(p.maxInputBytes).toBeLessThanOrEqual(8000); expect(new Set(p.units.flatMap((u) => u.paths)).size).toBe(2000);
  });
});
