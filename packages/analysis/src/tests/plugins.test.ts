import { describe, expect, it } from 'vitest';
import { analyzeGraph } from '@reviewdebt/graph';
import { openApiPlugin } from '../plugins/openapi.js';
import { AnalysisPlugins } from '../domain/plugins.js';
import { mergeContributions } from '../application/contributions.js';
const api = (operation: object) => JSON.stringify({ openapi: '3.1.0', paths: { '/payments': { post: operation } } });
async function compare(before: string, after: string) {
  const a = { ref: 'base', files: [{ path: 'api/openapi.json', content: before }] }, b = { ref: 'head', files: [{ path: 'api/openapi.json', content: after }] };
  const graph = analyzeGraph(a, b), input = { before: a, after: b, changed: [{ path: 'api/openapi.json' }], graph };
  return { graph, contribution: await openApiPlugin.analyze(input), input };
}
describe('OpenAPI and plugin composition', () => {
  it('finds a required request parameter and removed response field with source evidence', async () => {
    const old = { responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, amount: { type: 'number' } } } } } } } };
    const next = { parameters: [{ name: 'region', in: 'query', required: true, schema: { type: 'string' } }], responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' } } } } } } } };
    const { contribution, graph } = await compare(api(old), api(next));
    expect(contribution.findings.map((f) => f.rule)).toEqual(['required-parameter-added', 'response-property-removed']);
    expect(contribution.evidence.every((e) => e.sources.every((s) => s.line >= 1 && ['base', 'head'].includes(s.ref)))).toBe(true);
    mergeContributions(graph, [contribution]);
    expect(graph.nodes.some((n) => n.kind === 'endpoint' && n.label === 'POST /payments')).toBe(true);
    expect(graph.ontology.relationTypes.some((r) => r.name === 'declares_endpoint')).toBe(true);
  });
  it('does not flag a new optional parameter or additive response field as breaking', async () => {
    const old = { responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' } } } } } } } };
    const next = { ...old, parameters: [{ name: 'region', in: 'query', required: false }], responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, note: { type: 'string' } } } } } } } };
    expect((await compare(api(old), api(next))).contribution.findings).toEqual([]);
  });
  it('compares local schema references and records composed/unresolved schemas as limitations', async () => {
    const make = (schema: object) => JSON.stringify({ openapi: '3.0.3', paths: { '/payments': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Payment' } } } }, responses: {} } } }, components: { schemas: { Payment: schema } } });
    const result = await compare(make({ type: 'object', properties: { id: { type: 'string' } } }), make({ type: 'object', required: ['id'], properties: { id: { type: 'string' } } }));
    expect(result.contribution.findings.some((f) => f.rule === 'required-body-property-added')).toBe(true);
    expect(result.contribution.operations![0]!.change).toBe('modified');
    const unsupported = await compare(make({ oneOf: [{ type: 'string' }] }), make({ type: 'number' }));
    expect(unsupported.contribution.limitations.join(' ')).toContain('composed');
  });
  it('supports YAML and removed endpoints without pretending to observe deployed servers', async () => {
    const yaml = 'openapi: 3.0.3\npaths:\n  /users:\n    get:\n      responses: {}\n';
    const { contribution } = await compare(yaml, 'openapi: 3.0.3\npaths: {}\n');
    expect(contribution.findings[0]!.rule).toBe('operation-removed');
    expect(contribution.findings[0]!.validation).toContain('does not establish deployed');
    expect(contribution.evidence[0]!.sources[0]!.line).toBeGreaterThan(1);
  });
  it('does not invent endpoint removals from a malformed or unsupported replacement document', async () => {
    for (const next of ['{broken', JSON.stringify({ swagger: '2.0', paths: {} })]) {
      const result = await compare(api({ responses: {} }), next);
      expect(result.contribution.findings).toEqual([]);
      expect(result.contribution.limitations.join(' ')).toContain('removals were not inferred');
    }
  });
  it('reports a removed declared media type without claiming consumer failure', async () => {
    const result = await compare(api({ requestBody: { content: { 'application/json': { schema: { type: 'string' } } } } }), api({ requestBody: { content: {} } }));
    expect(result.contribution.findings[0]!.rule).toBe('media-type-removed');
    expect(result.contribution.findings[0]!.statement).toContain('declared');
  });
  it('registers an additional analyzer without modifying the application or built-in plugins', async () => {
    const { input } = await compare(api({ responses: {} }), api({ responses: {} }));
    const registry = new AnalysisPlugins().register({ id: 'custom', version: '1', analyze: () => ({ plugin: 'custom', version: '1', evidence: [{ id: 'custom:item', label: 'Custom evidence', sources: [] }], findings: [{ id: 'custom:finding', rule: 'custom-rule', severity: 'info', category: 'behavior', statement: 'Custom observation.', evidenceIds: ['custom:item'], paths: [], validation: 'Review it.' }], limitations: [] }) });
    expect((await registry.analyze(input))[0]!.findings[0]!.rule).toBe('custom-rule');
    expect(() => registry.register(registry.list()[0]!)).toThrow('Duplicate');
  });
  it('isolates a failing plugin and rejects evidence-free findings', async () => {
    const { input } = await compare(api({}), api({}));
    const registry = new AnalysisPlugins([{ id: 'bad', version: '1', analyze: () => ({ plugin: 'bad', version: '1', evidence: [], findings: [{ id: 'f', rule: 'x', severity: 'high', category: 'behavior', statement: 'Unsupported', evidenceIds: ['missing'], paths: [], validation: 'Unknown' }], limitations: [] }) }, openApiPlugin]);
    const results = await registry.analyze(input);
    expect(results[0]!.limitations[0]).toContain('missing evidence'); expect(results[1]!.plugin).toBe('openapi');
  });
});
