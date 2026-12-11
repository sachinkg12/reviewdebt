import { describe, it, expect } from 'vitest';
import { analyzeGraph, pythonParser, javaParser, goParser, languageImportResolver, defaultImportResolvers, languageParsers, typeScriptParser } from '@reviewdebt/graph';
import { boundaryPlugin, literalBoundaryExtractor } from '../plugins/boundaries.js';
import { behaviorPlugin } from '../plugins/behavior.js';
import { graphqlPlugin, protobufPlugin } from '../plugins/schemas.js';
import { mergeContributions } from '../application/contributions.js';
import type { AnalysisPlugin } from '../domain/plugins.js';
async function compare(plugin: AnalysisPlugin, path: string, a: string, b: string, context: Record<string, string> = {}) {
  const before = { ref: 'base', files: [{ path, content: a }, ...Object.entries(context).map(([path, content]) => ({ path, content }))] };
  const after = { ref: 'head', files: [{ path, content: b }, ...before.files.slice(1)] };
  const graph = analyzeGraph(before, after), contribution = await plugin.analyze({ before, after, changed: [{ path }], graph });
  return { graph, contribution };
}
describe('registered source, service and schema adapters', () => {
  it('extracts Python/Java/Go declarations and imports without treating comments and string contents as code', () => {
    const python = pythonParser.parse({ path: 'src/a.py', content: 'note = """\nimport invented\nclass Invented: pass\n"""\nfrom .value import load\ndef run():\n  return load()\n' });
    expect(python.declarations.map((d) => d.name)).toEqual(['run']); expect(python.imports.some((i) => i.specifier === 'invented')).toBe(false);
    const java = javaParser.parse({ path: 'Main.java', content: 'import demo.User;\nclass Main { String text="class Invented {}"; }' });
    expect(java.declarations.map((d) => d.name)).toEqual(['Main']); expect(java.imports[0]!.specifier).toBe('demo.User');
    const go = goParser.parse({ path: 'main.go', content: 'package main\nimport ("example.com/repo/store")\nvar text = `\nimport "invented"\nfunc Fake(){}\n`\nfunc Run() { }\n' });
    expect(go.declarations.map((d) => d.name)).toEqual(['Run']); expect(go.imports.map((i) => i.specifier)).toEqual(['example.com/repo/store']);
  });
  it('resolves local Python modules and every indexed Go package file through a language adapter', () => {
    const source = { 'src/app.py': 'from .value import load\ndef run(): return load()', 'src/value.py': 'def load(): return 1', 'go.mod': 'module example.com/repo\n', 'main.go': 'package main\nimport "example.com/repo/store"\nfunc Main(){}', 'store/a.go': 'package store\nfunc A(){}', 'store/b.go': 'package store\nfunc B(){}' };
    const before = { ref: 'a', files: Object.entries(source).map(([path, content]) => ({ path, content })) }, after = { ref: 'b', files: before.files.map((f) => ({ ...f, content: f.content + '\n' })) };
    // The host supplies registered resolvers; language analysis does not alter the default JS/TS parser.
    const graph = analyzeGraph(before, after, undefined, { parsers: [typeScriptParser, ...languageParsers], importResolvers: [...defaultImportResolvers, languageImportResolver], resolvedImports: new Map() });
    expect(graph.nodes.some((n) => n.path === 'src/value.py' && n.kind === 'symbol')).toBe(true);
    expect(graph.edges.filter((e) => e.source === 'file:main.go' && e.relation === 'imports').map((e) => e.target)).toEqual(['file:store/a.go', 'file:store/b.go']);
    expect(graph.edges.some((e) => e.source === 'file:src/app.py' && e.target === 'file:src/value.py')).toBe(true);
  });
  it('adds explicit service resources and trusted consumers, and does not infer runtime execution', async () => {
    const old = `router.get('/users', handler); bus.publish('paid', data); db.query('SELECT * FROM payments');`;
    const next = `router.post('/users', handler); bus.subscribe('paid', handler); fetch('/users');`;
    const { graph, contribution } = await compare(boundaryPlugin, 'src/api.ts', old, next, { '.reviewdebt.consumers.json': JSON.stringify({ consumers: [{ name: 'Mobile', protocol: 'http', target: 'GET /users' }] }) });
    expect(contribution.findings.some((f) => f.rule === 'route-declaration-removed')).toBe(true);
    expect(contribution.graph!.nodes.some((n) => n.kind === 'consumer' && n.label === 'Mobile')).toBe(true);
    mergeContributions(graph, [contribution]); expect(graph.edges.some((e) => e.relation === 'resource_publishes')).toBe(true);
    expect(contribution.limitations.join(' ')).toContain('do not establish');
    const clean = analyzeGraph({ ref: 'a', files: [] }, { ref: 'b', files: [] });
    expect(clean.ontology.entityTypes.some((t) => t.name === 'resource')).toBe(false);
  });
  it('does not invent SQL table dependencies from scalar strings or comments', () => {
    const facts = literalBoundaryExtractor.extract('query.sql', `-- FROM fake_comment
SELECT 'from fake_string', id FROM "app"."users" JOIN payments ON true;`);
    expect(facts.map((f) => f.target)).toEqual(['app.users', 'payments']); expect(facts.every((f) => f.line === 2)).toBe(true);
    expect(literalBoundaryExtractor.extract('src/a.ts', `const value=${JSON.stringify('fetch("/fake")')}; fetch(dynamic);`)).toEqual([]);
  });
  it('finds removed null checks, explicit throw changes and changed authorization conditions without asserting a defect', async () => {
    const old = 'export function run(value: string|null) { if(value === null) throw new Error("missing"); if(!authorize(value)) throw new Error("denied"); return value.length; }';
    const next = 'export function run(value: string|null) { return value.length; }';
    const result = (await compare(behaviorPlugin, 'src/a.ts', old, next)).contribution;
    expect(result.findings.map((f) => f.rule)).toEqual(['null-condition-removed', 'explicit-throw-changed', 'authorization-condition-changed']);
    expect((await compare(behaviorPlugin, 'src/a.ts', old, old + '\n// changed comment')).contribution.findings).toEqual([]);
  });
  it('compares GraphQL fields, enums and required arguments while accepting additive optional fields', async () => {
    const result = await compare(graphqlPlugin, 'schema.graphql', 'type Query { user(id: ID): User } type User { id: ID! name: String } enum State { OPEN CLOSED }', 'type Query { user(id: ID!, region: String!): User } type User { id: ID! } enum State { OPEN }');
    expect(result.contribution.findings.map((f) => f.rule)).toEqual(expect.arrayContaining(['field-removed', 'enum-value-removed', 'argument-contract-changed']));
    expect((await compare(graphqlPlugin, 'schema.graphql', 'type User { id: ID! }', 'type User { id: ID! name: String }')).contribution.findings).toEqual([]);
    const broken = await compare(graphqlPlugin, 'schema.graphql', 'type User { id: ID! }', 'type User {'); expect(broken.contribution.findings).toEqual([]); expect(broken.contribution.limitations.join(' ')).toContain('no removals');
  });
  it('checks Protobuf field numbers/types/required additions and respects explicit reserved numbers', async () => {
    const a = 'syntax = "proto2"; message User { optional string name=1; optional int32 age=2; }';
    const b = 'syntax = "proto2"; message User { optional int64 age=2; required string id=3; reserved 1; }';
    const result = (await compare(protobufPlugin, 'user.proto', a, b)).contribution;
    expect(result.findings.map((f) => f.rule)).toEqual(['field-type-changed', 'required-field-added']);
    expect((await compare(protobufPlugin, 'user.proto', a, 'message User { optional int32 age=2; reserved 1 to max; }')).contribution.findings).toEqual([]);
    const invalid = (await compare(protobufPlugin, 'user.proto', a, 'message User { string id=1; string name=1; }')).contribution; expect(invalid.findings).toEqual([]); expect(invalid.coverage!.status).toBe('partial');
  });
});
