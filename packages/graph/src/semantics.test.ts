import { describe, expect, it } from 'vitest';
import { analyzeGraph } from './index.js';

function compare(oldFunction: string, newFunction: string, caller: string, extra: Record<string, string> = {}) {
  const files = { 'src/api/service.ts': oldFunction, 'src/client/use.ts': caller, ...extra };
  const base = { ref: 'base', files: Object.entries(files).map(([path, content]) => ({ path, content })) };
  const head = { ref: 'head', files: base.files.map((f) => f.path === 'src/api/service.ts' ? { ...f, content: newFunction } : f) };
  return analyzeGraph(base, head).review!;
}
const old = 'export function run(id: string) { return id; }';
const changed = 'export function run(id: string, user: string) { return user + id; }';

describe('source-backed interface and caller analysis', () => {
  it('finds an unchanged caller made incompatible by a new required argument', () => {
    const review = compare(old, changed, "import { run } from '../api/service';\nexport const use = () => run('1');");
    expect(review.callChecks).toHaveLength(1);
    expect(review.callChecks[0]).toMatchObject({ status: 'too-few', statement: 'use supplies 1 argument; run now requires 2.' });
    expect(review.callChecks[0]!.evidence.map((e) => [e.path, e.line, e.ref])).toEqual([
      ['src/client/use.ts', 2, 'head'], ['src/api/service.ts', 1, 'head'], ['src/api/service.ts', 1, 'base'],
    ]);
    expect(review.functions[0]!.before!.signature).toBe('run(id: string)');
  });
  it('recognizes a matching count while making no type or correctness claim', () => {
    const review = compare(old, changed, "import { run } from '../api/service'; export const use = () => run('1', 'user');");
    expect(review.callChecks[0]!.status).toBe('count-matches');
    expect(review.limitations.join(' ')).toContain('does not establish a correct call');
  });
  it('resolves import aliases and namespace members and does not confuse a shadowed name', () => {
    const review = compare(old, changed, `import { run as execute } from '../api/service';
      import * as api from '../api/service';
      export function use() { execute('1'); api.run('2'); }
      export function local(execute: (id: string) => void) { execute('3'); }`);
    expect(review.calls).toHaveLength(2);
    expect(review.callChecks.every((c) => c.status === 'too-few')).toBe(true);
  });
  it('resolves local re-exports using only snapshot files', () => {
    const review = compare(old, changed, "import { run } from './bridge'; export const use = () => run('1');", {
      'src/client/bridge.ts': "export { run } from '../api/service';",
    });
    expect(review.callChecks[0]!.status).toBe('too-few');
  });
  it('does not mark optional, defaulted, or ordinary rest additions as missing arguments', () => {
    for (const param of ['user?: string', "user = 'guest'", '...users: string[]']) {
      const review = compare(old, `export function run(id: string, ${param}) { return id; }`, "import { run } from '../api/service'; run('1');");
      expect(review.callChecks.filter((c) => c.status === 'too-few')).toHaveLength(0);
    }
  });
  it('leaves spread calls, overloads, and untyped JavaScript callers for manual inspection', () => {
    const spread = compare(old, changed, "import { run } from '../api/service'; const args = ['1']; run(...args);");
    expect(spread.callChecks[0]!.status).toBe('not-checked');
    const overloads = compare(old, 'export function run(id: string): string;\nexport function run(id: string, user: string) { return id; }', "import { run } from '../api/service'; run('1');");
    expect(overloads.callChecks[0]!.status).toBe('not-checked');
    const js = compare(old, changed, '// no TypeScript caller', { 'src/client/use.js': "import { run } from '../api/service'; run('1');" });
    expect(js.callChecks[0]!.status).toBe('not-checked');
  });
  it('does not claim to check an unresolved external module or unrelated pre-existing mistake', () => {
    const review = compare('export function run(id: string, user: string) { return id; }', changed,
      "import { run } from 'external-package'; run('1');");
    expect(review.callChecks).toEqual([]);
    expect(review.calls).toEqual([]);
  });
  it('leaves void and tuple rest parameters for manual review', () => {
    for (const param of ['user: void', '...args: [user: string]']) {
      const r = compare(old, `export function run(id: string, ${param}) { return id; }`, "import { run } from '../api/service'; run('1');");
      expect(r.callChecks.every((c) => c.status === 'not-checked')).toBe(true);
    }
  });
  it('records changed conditions and module state with verbatim source evidence', () => {
    const review = compare(old, `const cache = new Map();
      export function run(id: string) { if (cache.has(id)) return cache.get(id); return id; }`, '// no calls');
    expect(review.observations.some((o) => o.kind === 'condition-added' && o.evidence.code.includes('if (cache.has(id))'))).toBe(true);
    expect(review.observations.find((o) => o.kind === 'state-added')!.evidence.code).toBe('const cache = new Map();');
  });
  it('does not describe formatting or comment changes as new source behavior', () => {
    const r = compare('export function run(id:string) { if(id) return id; return "none"; }',
      'export function run(id: string) {\n // explanation\n if (id) return id;\n return "none";\n}', '// no calls');
    expect(r.functions).toEqual([]);
    expect(r.observations).toEqual([]);
  });
});
