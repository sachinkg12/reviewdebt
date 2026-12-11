import { LineCounter, parseDocument } from 'yaml';
import type { AnalysisContribution, AnalysisPlugin, ContractOperation, ReviewFinding } from '../domain/plugins.js';
import type { ReviewEvidence } from '../types.js';
import { digest, stableJson } from '../domain/hash.js';

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): v is ObjectValue => !!v && typeof v === 'object' && !Array.isArray(v);
const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
interface ApiDocument { data: ObjectValue; source: string; path: string; ref: string; location: (parts: string[]) => ReviewEvidence['sources'][number] }
function load(path: string, source: string, ref: string, limitations: Set<string>): ApiDocument | undefined {
  if (!/\.(?:json|ya?ml)$/i.test(path)) return;
  const lineCounter = new LineCounter(), doc = parseDocument(source, { lineCounter });
  if (doc.errors.length) { if (/openapi\s*[:"]/i.test(source)) limitations.add(`${path}: invalid API document; no contract comparison was made.`); return; }
  let data: unknown; try { data = doc.toJS({ maxAliasCount: 50 }); } catch { limitations.add(`${path}: document aliases exceeded the parser limit.`); return; }
  if (!object(data)) return;
  if (typeof data.openapi !== 'string' || !data.openapi.startsWith('3.')) { if (data.swagger) limitations.add(`${path}: Swagger 2 is not supported by this OpenAPI 3 plugin.`); return; }
  return { data, source, path, ref, location(parts) {
    let node = doc.getIn(parts, true) as { range?: [number, number, number] } | undefined;
    if (!node?.range) node = doc.getIn(parts.slice(0, 3), true) as typeof node;
    const line = node?.range ? lineCounter.linePos(node.range[0]).line : 1;
    return { path, ref, line, detail: parts.join(' / '), code: source.split('\n').slice(line - 1, line + 11).join('\n').slice(0, 1600) };
  } };
}
function dereference(value: unknown, doc: ApiDocument, limitations: Set<string>, seen = new Set<string>()): ObjectValue | undefined {
  if (!object(value)) return;
  if (typeof value.$ref !== 'string') return value;
  const pointer = value.$ref;
  if (Object.keys(value).some((key) => key !== '$ref')) limitations.add(`${doc.path}: schema reference siblings are not compared; inspect them manually.`);
  if (!pointer.startsWith('#/') || seen.has(pointer) || seen.size > 16) { limitations.add(`${doc.path}: an external, recursive, or deeply nested schema reference requires manual review.`); return; }
  seen.add(pointer); let target: unknown = doc.data;
  for (const part of pointer.slice(2).split('/').map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (!object(target) || !Object.hasOwn(target, part)) { limitations.add(`${doc.path}: unresolved schema reference ${pointer}.`); return; }
    target = target[part];
  }
  return dereference(target, doc, limitations, seen);
}
function operations(doc: ApiDocument | undefined, limitations: Set<string>): Map<string, { operation: ObjectValue; route: string; method: string; parts: string[]; parameters: unknown[] }> {
  const found = new Map<string, { operation: ObjectValue; route: string; method: string; parts: string[]; parameters: unknown[] }>();
  if (!doc || !object(doc.data.paths)) return found;
  for (const [route, raw] of Object.entries(doc.data.paths)) {
    const item = dereference(raw, doc, limitations); if (!item) continue;
    for (const [method, operation] of Object.entries(item)) {
    if (!methods.has(method) || !object(operation)) continue;
    found.set(`${method.toUpperCase()} ${route}`, { operation, route, method: method.toUpperCase(), parts: ['paths', route, method],
      parameters: [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(operation.parameters) ? operation.parameters : [])] });
  }
  }
  return found;
}
export const openApiPlugin: AnalysisPlugin = {
  id: 'openapi', version: '1',
  analyze({ before, after, changed, graph }): AnalysisContribution {
    const evidence: ReviewEvidence[] = [], findings: ReviewFinding[] = [], entries: ContractOperation[] = [], limitations = new Set<string>();
    const oldFiles = new Map(before.files.map((f) => [f.path, f.content])), newFiles = new Map(after.files.map((f) => [f.path, f.content]));
    for (const change of changed) {
      const path = change.path, oldPath = change.previousPath ?? path;
      const a = oldFiles.has(oldPath) ? load(oldPath, oldFiles.get(oldPath)!, before.ref, limitations) : undefined;
      const b = newFiles.has(path) ? load(path, newFiles.get(path)!, after.ref, limitations) : undefined;
      if (!a && !b) continue;
      if (a && !b && newFiles.has(path)) { limitations.add(`${path}: the new file is not a readable OpenAPI 3 document; endpoint removals were not inferred.`); continue; }
      const oldOps = operations(a, limitations), newOps = operations(b, limitations);
      for (const name of [...new Set([...oldOps.keys(), ...newOps.keys()])].sort()) {
        const old = oldOps.get(name), current = newOps.get(name), info = current ?? old!;
        const id = `openapi:${path}#${name}`;
        const sources = [...(a && old ? [a.location(old.parts)] : []), ...(b && current ? [b.location(current.parts)] : [])];
        evidence.push({ id, label: `OpenAPI ${name}`, contextual: true, sources });
        const entry: ContractOperation = { id, path, method: info.method, route: info.route, change: !old ? 'added' : !current ? 'removed' : stableJson(old.operation) === stableJson(current.operation) && stableJson(old.parameters) === stableJson(current.parameters) ? 'unchanged' : 'modified',
          summary: typeof info.operation.summary === 'string' ? info.operation.summary : undefined, evidenceIds: [id] };
        entries.push(entry);
        const add = (rule: string, statement: string, severity: ReviewFinding['severity'] = 'high', detail: string[] = []) => {
          const ev = `${id}:${rule}:${detail.join('.')}:${digest(statement).slice(0, 12)}`;
          if (entry.change === 'unchanged') entry.change = 'modified';
          evidence.push({ id: ev, contextual: true, label: statement, sources: [...(a && old ? [a.location([...old.parts, ...detail])] : []), ...(b && current ? [b.location([...current.parts, ...detail])] : [])] });
          findings.push({ id: `${ev}:finding`, rule, severity, category: 'compatibility', statement, evidenceIds: [ev], paths: [path], validation: 'Check known consumers and run API contract tests. A specification change does not establish deployed server behavior or external consumer compatibility.' });
        };
        if (old && !current) {
          const nextPath = b && object(b.data.paths) ? b.data.paths[info.route] : undefined;
          if (object(nextPath) && nextPath.$ref) { entries.pop(); limitations.add(`${path}: a referenced path item could not establish removal of ${name}.`); continue; }
          add('operation-removed', `The API specification removes ${name}.`); continue;
        }
        if (!old || !current || !a || !b) continue;
        const parameterMap = (values: unknown[], doc: ApiDocument) => new Map(values.flatMap((v) => {
          const p = dereference(v, doc, limitations); return p && typeof p.name === 'string' && typeof p.in === 'string' ? [[`${p.in}:${p.name}`, p] as const] : [];
        }));
        const oldParams = parameterMap(old.parameters, a), newParams = parameterMap(current.parameters, b);
        for (const [key, p] of newParams) {
          if (p.required === true && oldParams.get(key)?.required !== true) add('required-parameter-added', `${name} now declares a required ${key} parameter.`);
          const previous = oldParams.get(key), ps = previous && dereference(previous.schema, a, limitations), ns = dereference(p.schema, b, limitations);
          if (ps?.type && ns?.type && stableJson(ps.type) !== stableJson(ns.type)) add('parameter-type-changed', `${name} changes the declared type of ${key}.`);
        }
        const request = dereference(current.operation.requestBody, b, limitations), oldRequest = dereference(old.operation.requestBody, a, limitations);
        if (request?.required === true && oldRequest?.required !== true) add('request-body-required', `${name} now requires a request body.`, 'high', ['requestBody']);
        const compareSchema = (oldValue: unknown, newValue: unknown, response: boolean, location: string[], field = 'body', depth = 0): void => {
          if (depth > 8) { limitations.add(`${path}: schema comparison stopped at depth 8.`); return; }
          const os = dereference(oldValue, a, limitations), ns = dereference(newValue, b, limitations); if (!os || !ns) return;
          if (os.oneOf || os.anyOf || os.allOf || ns.oneOf || ns.anyOf || ns.allOf) { limitations.add(`${path}: composed schemas need manual review.`); return; }
          const type = (s: ObjectValue) => [...new Set([...(Array.isArray(s.type) ? s.type : s.type ? [s.type] : []), ...(s.nullable === true ? ['null'] : [])])].sort();
          if (type(os).length && type(ns).length && stableJson(type(os)) !== stableJson(type(ns))) add('schema-type-changed', `${name} changes the declared ${response ? 'response' : 'request'} type at ${field}.`, 'high', location);
          if (!response && Array.isArray(os.enum) && Array.isArray(ns.enum) && os.enum.some((v) => !(ns.enum as unknown[]).some((w) => stableJson(w) === stableJson(v)))) add('request-enum-narrowed', `${name} removes accepted enum values at ${field}.`, 'high', location);
          const oldRequired = new Set(Array.isArray(os.required) ? os.required : []), newRequired = new Set(Array.isArray(ns.required) ? ns.required : []);
          if (!response) for (const key of newRequired) if (!oldRequired.has(key)) add('required-body-property-added', `${name} now requires request property ${field}.${String(key)}.`, 'high', location);
          if (response) for (const key of oldRequired) if (!newRequired.has(key)) add('response-guarantee-removed', `${name} no longer declares response property ${field}.${String(key)} as required.`, 'medium', location);
          const op = object(os.properties) ? os.properties : {}, np = object(ns.properties) ? ns.properties : {};
          for (const key of Object.keys(op)) {
            if (response && !Object.hasOwn(np, key)) add('response-property-removed', `${name} removes declared response property ${field}.${key}.`, 'high', [...location, 'properties', key]);
            else if (Object.hasOwn(np, key)) compareSchema(op[key], np[key], response, [...location, 'properties', key], `${field}.${key}`, depth + 1);
          }
          if (os.items && ns.items) compareSchema(os.items, ns.items, response, [...location, 'items'], `${field}[]`, depth + 1);
        };
        const compareContent = (oc: unknown, nc: unknown, response: boolean, parts: string[]) => {
          if (!object(oc) || !object(nc)) return;
          for (const [media, oldMedia] of Object.entries(oc)) {
            if (!Object.hasOwn(nc, media)) add('media-type-removed', `${name} removes the declared ${response ? 'response' : 'request'} media type ${media}.`, 'medium', [...parts, 'content', media]);
            else if (object(oldMedia) && object(nc[media])) compareSchema(oldMedia.schema, (nc[media] as ObjectValue).schema, response, [...parts, 'content', media, 'schema']);
          }
        };
        compareContent(oldRequest?.content, request?.content, false, ['requestBody']);
        const oldResponses = object(old.operation.responses) ? old.operation.responses : {}, newResponses = object(current.operation.responses) ? current.operation.responses : {};
        for (const [status, response] of Object.entries(oldResponses)) {
          if (!Object.hasOwn(newResponses, status)) { add('response-status-removed', `${name} removes the explicit ${status} response declaration.`, 'medium', ['responses', status]); continue; }
          compareContent(dereference(response, a, limitations)?.content, dereference(newResponses[status], b, limitations)?.content, true, ['responses', status]);
        }
        if (stableJson(old.operation.security ?? a.data.security ?? []) !== stableJson(current.operation.security ?? b.data.security ?? [])) add('security-requirement-changed', `${name} changes its declared security requirements.`, 'medium', ['security']);
      }
    }
    const nodes = entries.map((operation) => {
      const sources = evidence.find((e) => e.id === operation.id)!.sources;
      return { id: `endpoint:${operation.id}`, kind: 'endpoint', label: `${operation.method} ${operation.route}`, path: operation.path,
        component: graph.nodes.find((n) => n.path === operation.path && n.kind === 'file')?.component ?? 'api', change: operation.change,
        before: sources.find((s) => s.ref === before.ref), after: sources.find((s) => s.ref === after.ref), potentiallyAffected: false, addedLines: 0, deletedLines: 0 };
    });
    const edges = nodes.filter((n) => graph.nodes.some((f) => f.id === `file:${n.path}`)).map((n) => ({ id: `declares_endpoint:file:${n.path}->${n.id}`, source: `file:${n.path}`, target: n.id, relation: 'declares_endpoint', change: n.change,
      evidence: evidence.find((e) => `endpoint:${e.id}` === n.id)!.sources }));
    return { plugin: 'openapi', version: '1', evidence, findings, operations: entries, coverage: { status: limitations.size ? 'partial' : 'complete', omittedPaths: limitations.size ? changed.map((c) => c.path) : [] },
      graph: { nodes, edges, entityTypes: [{ name: 'endpoint', description: 'An HTTP method and path declared in an indexed OpenAPI specification, not an observed deployed service.' }],
        relationTypes: [{ name: 'declares_endpoint', description: 'A versioned API specification declares an operation. This does not establish a runtime caller.' }] },
      limitations: [...limitations, 'OpenAPI 3 contract comparison covers explicit operations, parameters, simple request/response schemas, and declared security. It does not observe servers, network calls, external references, or actual consumers.'] };
  },
};
