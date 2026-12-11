import ts from 'typescript';
import type { AnalysisPlugin, AnalysisContribution } from '../domain/plugins.js';
import type { Snapshot } from '@reviewdebt/graph';
import { digest } from '../domain/hash.js';
export interface BoundaryFact { path: string; line: number; protocol: 'http' | 'event' | 'table'; role: 'declares' | 'references' | 'publishes' | 'subscribes'; target: string; code: string }
export interface BoundaryExtractor { id: string; extract(path: string, content: string): BoundaryFact[] }
const literal = (node?: ts.Node) => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
function tableReferences(sql: string): { name: string; index: number }[] {
  const clean = sql.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (value) => value.replace(/[^\n]/g, ' '));
  const identifier = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[a-z_]\\w*)';
  const pattern = new RegExp(`\\b(?:from|join|into|update|table(?:\\s+if\\s+(?:not\\s+)?exists)?)\\s+(${identifier}(?:\\s*\\.\\s*${identifier})*)`, 'gi');
  return [...new Map([...clean.matchAll(pattern)].map((m) => { const name = m[1]!.split(/\s*\.\s*/).map((part) => part.replace(/^["`\[]|["`\]]$/g, '')).join('.'); return [name, { name, index: m.index! }]; })).values()];
}
const tableNames = (sql: string) => tableReferences(sql).map((r) => r.name);
export const literalBoundaryExtractor: BoundaryExtractor = { id: 'literal-boundaries', extract(path, content) {
  const facts: BoundaryFact[] = [];
  const add = (protocol: BoundaryFact['protocol'], role: BoundaryFact['role'], target: string, line: number, code: string) => facts.push({ path, protocol, role, target, line, code: code.slice(0, 1200) });
  if (/\.sql$/i.test(path)) { for (const target of tableReferences(content)) add('table', 'references', target.name, content.slice(0, target.index).split('\n').length, content); return facts; }
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return facts;
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const first = literal(node.arguments[0]), expression = node.expression;
      const property = ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined;
      const owner = ts.isPropertyAccessExpression(expression) ? expression.expression.getText(source) : '';
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, code = node.getText(source);
      if (first && ts.isIdentifier(expression) && expression.text === 'fetch') {
        const options = node.arguments[1]; let method = 'GET';
        if (options && ts.isObjectLiteralExpression(options)) for (const p of options.properties) if (ts.isPropertyAssignment(p) && p.name.getText(source).replace(/['"]/g, '') === 'method') method = literal(p.initializer)?.toUpperCase() ?? 'UNKNOWN';
        add('http', 'references', `${method} ${first}`, line, code);
      }
      if (first && property) {
        if (['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(property)) {
          if (['app', 'router', 'server'].includes(owner) && first.startsWith('/')) add('http', 'declares', `${property.toUpperCase()} ${first}`, line, code);
          if (owner === 'axios') add('http', 'references', `${property.toUpperCase()} ${first}`, line, code);
        }
        if (['publish', 'emit'].includes(property)) add('event', 'publishes', first, line, code);
        if (['subscribe', 'on', 'once'].includes(property)) add('event', 'subscribes', first, line, code);
        if (['query', 'execute'].includes(property)) for (const target of tableNames(first)) add('table', 'references', target, line, code);
      }
    }
    if (ts.isTaggedTemplateExpression(node) && node.tag.getText(source) === 'sql') { const value = literal(node.template); if (value) for (const target of tableNames(value)) add('table', 'references', target, source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, node.getText(source)); }
    ts.forEachChild(node, visit);
  }; visit(source); return facts;
} };
export function createBoundaryPlugin(extractors: BoundaryExtractor[] = [literalBoundaryExtractor]): AnalysisPlugin {
  if (new Set(extractors.map((e) => e.id)).size !== extractors.length) throw new Error('Boundary extractor IDs must be unique.');
  return { id: 'service-boundaries', version: '1', analyze({ before, after, changed, graph }) {
    const contribution: AnalysisContribution = { plugin: 'service-boundaries', version: '1', findings: [], evidence: [], limitations: [
      'Boundary edges identify literal source syntax or an explicit consumer declaration. Matching names/paths do not establish deployed routing, database ownership, execution or an observed runtime caller.',
      'HTTP extraction covers literal fetch/axios calls and app/router/server method declarations. Events cover literal publish/emit/on/subscribe syntax. SQL covers straightforward literal table references. Dynamic values and interpolated SQL require another adapter.'
    ], graph: { nodes: [], edges: [], entityTypes: [{ name: 'resource', description: 'A literal HTTP operation, event name or SQL table reference. Its deployment and ownership are unverified.' }, { name: 'consumer', description: 'A consumer explicitly declared in base-revision configuration; not an independently observed caller.' }], relationTypes: ['declares', 'references', 'publishes', 'subscribes', 'declared_consumer'].map((name) => ({ name: `resource_${name}`, description: `${name} relationship from literal syntax or trusted consumer configuration, not a runtime trace.` })) } };
    const all = (snapshot: Snapshot) => snapshot.files.flatMap((f) => extractors.flatMap((e) => e.extract(f.path, f.content)));
    const a = all(before), b = all(after), changedPaths = new Set(changed.flatMap((c) => [c.path, ...(c.previousPath ? [c.previousPath] : [])]));
    const touched = new Set([...a, ...b].filter((f) => changedPaths.has(f.path)).map((f) => `${f.protocol}:${f.target}`));
    const nodes = new Map(contribution.graph!.nodes.map((n) => [n.id, n]));
    const relations = new Map<string, NonNullable<AnalysisContribution['graph']>['edges'][number]>();
    for (const [snapshot, facts, side] of [[before, a, 'before'], [after, b, 'after']] as const) for (const f of facts) {
      const key = `${f.protocol}:${f.target}`; if (!touched.has(key)) continue;
      const resourceId = `resource:${digest(key).slice(0, 24)}`, fileId = `file:${f.path}`, evidenceId = `boundary:${digest({ key, role: f.role, path: f.path }).slice(0, 24)}`;
      const source = { path: f.path, ref: snapshot.ref, line: f.line, detail: `Literal ${f.protocol} ${f.role}: ${f.target}`, code: f.code };
      const existing = contribution.evidence.find((e) => e.id === evidenceId);
      if (existing) existing.sources.push(source); else contribution.evidence.push({ id: evidenceId, label: source.detail, contextual: true, sources: [source] });
      const resource = nodes.get(resourceId) ?? { id: resourceId, kind: 'resource', label: key, component: 'resources', change: 'unchanged' as const, potentiallyAffected: false, addedLines: 0, deletedLines: 0 };
      nodes.set(resourceId, { ...resource, [side]: source });
      if (!graph.nodes.some((n) => n.id === fileId)) {
        const file = nodes.get(fileId) ?? { id: fileId, kind: 'file', path: f.path, label: f.path.split('/').at(-1)!, component: f.path.split('/').slice(0, -1).join('/') || 'root', change: changedPaths.has(f.path) ? 'modified' as const : 'unchanged' as const, potentiallyAffected: false, addedLines: 0, deletedLines: 0 };
        nodes.set(fileId, { ...file, [side]: source });
      }
      const id = `resource_${f.role}:${fileId}->${resourceId}`, edge = relations.get(id);
      if (edge) { edge.evidence.push(source); edge.change = edge.evidence.some((e) => e.ref === before.ref) && edge.evidence.some((e) => e.ref === after.ref) ? 'unchanged' : edge.change; }
      else relations.set(id, { id, source: fileId, target: resourceId, relation: `resource_${f.role}`, change: side === 'before' ? 'removed' : 'added', evidence: [source] });
    }
    const config = before.files.find((f) => f.path === '.reviewdebt.consumers.json');
    if (config) try {
      const data = JSON.parse(config.content);
      if (!Array.isArray(data.consumers) || data.consumers.some((c: { name?: unknown; protocol?: unknown; target?: unknown }) => !c || typeof c.name !== 'string' || !['http', 'event', 'table'].includes(String(c.protocol)) || typeof c.target !== 'string')) throw new Error('Expected consumers with name, protocol and target strings.');
      for (const consumer of data.consumers) {
        const key = `${consumer.protocol}:${consumer.target}`; if (!touched.has(key)) continue;
        const id = `consumer:${digest(consumer.name).slice(0, 24)}`, target = `resource:${digest(key).slice(0, 24)}`;
        const source = { path: config.path, ref: before.ref, line: 1, detail: 'Consumer supplied in base-revision configuration.', code: config.content.slice(0, 1600) };
        nodes.set(id, { id, kind: 'consumer', label: consumer.name, component: 'declared-consumers', change: 'unchanged', potentiallyAffected: true, addedLines: 0, deletedLines: 0, before: source });
        relations.set(`resource_declared_consumer:${id}->${target}`, { id: `resource_declared_consumer:${id}->${target}`, source: id, target, relation: 'resource_declared_consumer', change: 'unchanged', evidence: [source] });
        contribution.evidence.push({ id, label: `Declared consumer ${consumer.name} of ${key}; supplied configuration, not an observed caller`, contextual: true, sources: [source, ...[nodes.get(target)?.before, nodes.get(target)?.after].filter((s): s is typeof source => !!s)] });
      }
    } catch { contribution.coverage = { status: 'partial', omittedPaths: [config.path] }; contribution.limitations.push('The base consumer mapping was invalid; no declared consumers were added.'); }
    for (const edge of relations.values()) if (edge.relation === 'resource_declares' && edge.change === 'removed') {
      const resource = nodes.get(edge.target)!, source = edge.evidence[0]!, id = `boundary:removed:${edge.target}:${digest(source.path).slice(0, 12)}`;
      contribution.evidence.push({ id, label: `Removed route declaration ${resource.label}`, contextual: true, sources: edge.evidence });
      contribution.findings.push({ id, rule: 'route-declaration-removed', subject: resource.label, severity: 'medium', category: 'compatibility', statement: `A previously indexed route declaration for ${resource.label} is absent from the new source.`, evidenceIds: [id], paths: [source.path], validation: 'Check router mounting, deployed service routing and known consumers. A removed declaration does not prove a deployed endpoint was removed.' });
    }
    contribution.graph!.nodes = [...nodes.values()]; contribution.graph!.edges = [...relations.values()]; return contribution;
  } };
}
export const boundaryPlugin = createBoundaryPlugin();
