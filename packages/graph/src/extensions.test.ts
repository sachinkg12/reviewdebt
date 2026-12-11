import { describe, expect, it } from 'vitest';
import { analyzeGraph, sourceBoundaryChunker } from './index.js';
function compare(old: string, next: string, caller: string) {
  const before = { ref: 'base', files: [{ path: 'src/api/service.ts', content: old }, { path: 'src/client/use.ts', content: caller }] };
  const after = { ref: 'head', files: [{ path: 'src/api/service.ts', content: next }, before.files[1]!] };
  return analyzeGraph(before, after).review!;
}
describe('source extraction extensions', () => {
  it('resolves instance methods and inherited method calls', () => {
    const old = 'export class Service { run(id: string) { return id; } } export class Child extends Service {}';
    const next = 'export class Service { run(id: string, user: string) { return user+id; } } export class Child extends Service {}';
    const review = compare(old, next, "import { Child } from '../api/service'; const s = new Child(); export const use = () => s.run('1');");
    expect(review.callChecks[0]).toMatchObject({ status: 'too-few', statement: 'use supplies 1 argument; Service.run now requires 2.' });
    expect(review.functions.find((f) => f.name === 'Service.run')!.exposure).toBe('method');
  });
  it('checks static methods, arrow properties, and explicit constructors', () => {
    const old = 'export class Service { constructor(id: string) {} static start(id: string) {} run = (id: string) => id; }';
    const next = 'export class Service { constructor(id: string, user: string) {} static start(id: string, user: string) {} run = (id: string, user: string) => user+id; }';
    const review = compare(old, next, "import { Service } from '../api/service'; const s = new Service('1'); Service.start('1'); s.run('1');");
    expect(review.callChecks.filter((c) => c.status === 'too-few')).toHaveLength(3);
    expect(review.functions.map((f) => f.name)).toEqual(expect.arrayContaining(['Service.constructor', 'Service.start', 'Service.run']));
  });
  it('includes internal functions while preserving lexical shadowing', () => {
    const review = compare('function local(id: string) {} export const run = () => local("x");', 'function local(id: string, user: string) {} export const run = () => local("x");', '// no external calls');
    expect(review.callChecks[0]!.status).toBe('too-few');
    expect(review.functions.find((f) => f.name === 'local')!.exposure).toBe('internal');
  });
  it('resolves root tsconfig aliases as data, without loading compiler plugins', () => {
    const config = { path: 'tsconfig.json', content: '{// comment\n"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]},"plugins":[{"name":"never-run"}]}}' };
    const before = { ref: 'base', files: [config, { path: 'src/api/a.ts', content: 'export function a(id: string) {}' }, { path: 'src/client/use.ts', content: 'import { a } from "@/api/a"; export const use = () => a("x");' }] };
    const after = { ref: 'head', files: before.files.map((f) => f.path === 'src/api/a.ts' ? { ...f, content: 'export function a(id: string, user: string) {}' } : f) };
    const graph = analyzeGraph(before, after);
    expect(graph.metrics.unresolvedImports).toBe(0);
    expect(graph.review!.callChecks[0]!.status).toBe('too-few');
  });
  it('accepts a new language parser without edits to graph traversal', () => {
    const before = { ref: 'base', files: [{ path: 'a.example', content: 'zero' }] }, after = { ref: 'head', files: [{ path: 'a.example', content: 'one' }] };
    const graph = analyzeGraph(before, after, undefined, { parsers: [{ id: 'example', version: '1', supports: (p) => p.endsWith('.example'), parse: (file) => ({ imports: [], declarations: [{ name: 'entry', kind: 'ExampleDeclaration', line: 1, text: file.content }] }) }] });
    expect(graph.nodes.find((n) => n.kind === 'symbol')!.label).toBe('entry'); expect(graph.metrics.unsupportedFiles).toBe(0);
  });
  it('retains every source byte while preferring complete declaration blocks', () => {
    const text = '+export function a() {\n+  return "😀";\n+}\n+export function b() {\n+ return 2;\n+}\n';
    const chunks = sourceBoundaryChunker.split(text, 55);
    expect(chunks.join('')).toBe(text); expect(chunks.every((v) => Buffer.byteLength(v) <= 55)).toBe(true);
    expect(chunks[0]).toContain('return "😀"'); expect(chunks[0]).not.toContain('function b');
  });
});
