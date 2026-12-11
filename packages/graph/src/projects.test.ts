import { describe, it, expect } from 'vitest';
import { analyzeGraph, projectConfiguration, resolveRepositoryImport } from './index.js';
const files = {
  'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './apps/shop' }] }),
  'tsconfig.shared.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@core/*': ['packages/core/src/*'] }, plugins: [{ name: 'never-execute-this' }] } }),
  'apps/shop/tsconfig.json': JSON.stringify({ extends: '../../tsconfig.shared.json', compilerOptions: { strict: true } }),
  'packages/core/package.json': JSON.stringify({ name: '@repo/core', exports: { '.': { types: './src/index.ts', import: './src/index.ts' }, './features/*': { types: './src/*.ts' }, './private': null } }),
  'packages/core/src/index.ts': 'export function run(id: string) { return id; }',
  'packages/core/src/value.ts': 'export const value=1;',
  'packages/core/private.ts': 'export const privateValue=1;',
  'apps/shop/main.ts': "import { run } from '@repo/core'; import { value } from '@core/value'; export const main=()=>run('1')+value;",
};
describe('repository project resolution', () => {
  it('reads nested/inherited settings, references and export patterns without loading compiler plugins', () => {
    const map = new Map(Object.entries(files).map(([path, content]) => [path, { content }]));
    expect(projectConfiguration(map, 'apps/shop/main.ts').path).toBe('apps/shop/tsconfig.json');
    expect(projectConfiguration(map, 'index.ts').references).toEqual(['apps/shop']);
    expect(resolveRepositoryImport('@core/value', 'apps/shop/main.ts', { files: map })).toBe('packages/core/src/value.ts');
    expect(resolveRepositoryImport('@repo/core/features/value', 'apps/shop/main.ts', { files: map })).toBe('packages/core/src/value.ts');
    expect(resolveRepositoryImport('@repo/core/private', 'apps/shop/main.ts', { files: map })).toBeUndefined();
  });
  it('uses the same exported module relationship in the import and call passes', () => {
    const before = { ref: 'before', files: Object.entries(files).map(([path, content]) => ({ path, content })) };
    const after = { ref: 'after', files: before.files.map((f) => f.path === 'packages/core/src/index.ts' ? { ...f, content: 'export function run(id: string, user: string) { return user+id; }' } : f) };
    const graph = analyzeGraph(before, after);
    expect(graph.edges.some((e) => e.source === 'file:apps/shop/main.ts' && e.target === 'file:packages/core/src/index.ts')).toBe(true);
    expect(graph.review!.callChecks.some((c) => c.status === 'too-few' && c.statement.startsWith('main'))).toBe(true);
  });
  it('reports cyclic or unavailable inherited configurations and terminates', () => {
    const a = new Map([['tsconfig.json', { content: '{"extends":"./other.json"}' }], ['other.json', { content: '{"extends":"./tsconfig.json"}' }]]);
    expect(projectConfiguration(a, 'main.ts').limitations.join(' ')).toMatch(/circular|cycle/i);
  });
});
