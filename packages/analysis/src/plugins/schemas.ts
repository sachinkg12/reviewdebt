import type { AnalysisContribution, AnalysisPlugin } from '../domain/plugins.js';
import type { ReviewEvidence } from '../types.js';
import { digest } from '../domain/hash.js';
interface Field { type: string; args: Record<string, string>; line: number; number?: number; required?: boolean; repeated?: boolean }
interface Definition { kind: string; fields: Record<string, Field>; values: string[]; reserved: Set<number>; reservedRanges?: [number, number][]; unknownFields?: boolean; line: number }
type Definitions = Record<string, Definition>;
export interface SchemaReader { id: string; version: string; supports(path: string): boolean; read(content: string): Definitions; compare(a: Definitions, b: Definitions, emit: (rule: string, subject: string, statement: string, severity?: 'high' | 'medium') => void): void; limitation: string }
interface Token { value: string; line: number }
function tokens(source: string): Token[] {
  const result: Token[] = []; const pattern = /#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|[A-Za-z_][\w.]*|\d+|[^\s]/g;
  let cursor = 0, line = 1;
  for (const match of source.matchAll(pattern)) {
    line += (source.slice(cursor, match.index!).match(/\n/g) ?? []).length;
    if (!/^(?:#|\/\/|\/\*|""")/.test(match[0])) result.push({ value: match[0], line });
    line += (match[0].match(/\n/g) ?? []).length; cursor = match.index! + match[0].length;
  }
  return result;
}
function readGraphql(source: string): Definitions {
  const ts = tokens(source), result: Definitions = Object.create(null); let i = 0;
  const type = () => { let value = ''; if (!ts[i] || !/^(?:[A-Za-z_]\w*|\[)$/.test(ts[i]!.value)) throw new Error('Invalid field type in supported SDL.'); if (ts[i]?.value === '[') { value += ts[i++]!.value; value += type(); if (ts[i]?.value !== ']') throw new Error('Unclosed GraphQL list type.'); value += ts[i++]!.value; } else value = ts[i++]?.value ?? ''; if (ts[i]?.value === '!') value += ts[i++]!.value; return value; };
  const skipDirective = () => { while (ts[i]?.value === '@') { i += 2; if (ts[i]?.value === '(') { let depth = 0; do { const t = ts[i++]!.value; if (t === '(') depth++; if (t === ')') depth--; } while (i < ts.length && depth); } } };
  while (i < ts.length) {
    const kind = ts[i++]!; if (!['type', 'input', 'interface', 'enum'].includes(kind.value)) continue;
    const name = ts[i++]?.value; if (!name) break;
    while (i < ts.length && ts[i]!.value !== '{' && !['type', 'input', 'interface', 'enum'].includes(ts[i]!.value)) i++;
    if (ts[i]?.value !== '{') continue; i++;
    const def = result[name] ?? { kind: kind.value, fields: Object.create(null), values: [], reserved: new Set<number>(), line: kind.line }; result[name] = def;
    while (i < ts.length && ts[i]!.value !== '}') {
      const field = ts[i++]!; if (!/^[A-Za-z_]\w*$/.test(field.value)) continue;
      if (kind.value === 'enum') { def.values.push(field.value); skipDirective(); continue; }
      const args: Record<string, string> = Object.create(null);
      if (ts[i]?.value === '(') {
        i++; while (i < ts.length && ts[i]!.value !== ')') { const arg = ts[i++]!.value; if (ts[i]?.value !== ':') continue; i++; args[arg] = type(); if (ts[i]?.value === '=') { i += 2; args[arg] += '=default'; } skipDirective(); } i++;
      }
      if (ts[i]?.value !== ':') continue; i++; let fieldType = type(); if (ts[i]?.value === '=') { i += 2; fieldType += '=default'; }
      if (Object.hasOwn(def.fields, field.value)) throw new Error('Duplicate schema field.');
      def.fields[field.value] = { type: fieldType, args, line: field.line }; skipDirective();
    }
    if (ts[i]?.value === '}') i++;
  }
  return result;
}
const graphql: SchemaReader = { id: 'graphql-schema', version: '1', supports: (p) => /\.(graphql|gql)$/.test(p), read: readGraphql,
  limitation: 'GraphQL extraction compares explicit SDL object/input/interface fields, enum members and simple argument types/defaults. It does not execute resolvers or fully interpret directives, unions, federation, complex default values or consumer queries.',
  compare(a, b, emit) {
    for (const [name, old] of Object.entries(a)) {
      const next = b[name]; if (!next) { emit('type-removed', name, `GraphQL declaration ${name} is removed.`); continue; }
      for (const value of old.values) if (!next.values.includes(value)) emit('enum-value-removed', `${name}.${value}`, `GraphQL enum value ${name}.${value} is removed.`);
      for (const [field, before] of Object.entries(old.fields)) {
        const subject = `${name}.${field}`, after = next.fields[field];
        if (!after) { emit('field-removed', subject, `GraphQL field ${subject} is removed.`); continue; }
        if (before.type !== after.type) emit('field-type-changed', subject, `GraphQL field ${subject} changes its declared type from ${before.type} to ${after.type}.`);
        for (const [arg, value] of Object.entries(after.args)) if (!(arg in before.args) && value.endsWith('!') || arg in before.args && before.args[arg] !== value) emit('argument-contract-changed', `${subject}(${arg})`, `GraphQL argument ${subject}(${arg}) is newly required or changes its declared type/default.`);
      }
      if (next.kind === 'input') for (const [field, value] of Object.entries(next.fields)) if (!old.fields[field] && value.type.endsWith('!')) emit('required-input-added', `${name}.${field}`, `GraphQL input ${name} gains required field ${field}.`);
    }
  },
};
function readProto(source: string): Definitions {
  const ts = tokens(source), result: Definitions = Object.create(null); const stack: string[] = []; let i = 0;
  const readMessage = (name: string, line: number) => {
    const def: Definition = { kind: 'message', fields: Object.create(null), values: [], reserved: new Set(), line }; const subject = [...stack, name].join('.'); result[subject] = def; stack.push(name);
    while (i < ts.length && ts[i]!.value !== '{') i++; i++;
    while (i < ts.length && ts[i]!.value !== '}') {
      const start = ts[i++]!;
      if (start.value === 'message') { const nested = ts[i++]!; readMessage(nested.value, nested.line); continue; }
      if (start.value === 'reserved') { let previous: number | undefined; while (i < ts.length && ts[i]!.value !== ';') { const value = ts[i++]!.value; if (/^\d+$/.test(value)) { previous = Number(value); def.reserved.add(previous); } else if (value === 'to' && previous !== undefined) { const rawEnd = ts[i++]?.value, end = rawEnd === 'max' ? 536870911 : Number(rawEnd); if (Number.isSafeInteger(end) && end >= previous) (def.reservedRanges ??= []).push([previous, end]); else def.unknownFields = true; } } i++; continue; }
      if (start.value === 'oneof' || start.value === 'extensions') def.unknownFields = true;
      let type = start.value; const repeated = start.value === 'repeated', required = start.value === 'required'; if (['optional', 'required', 'repeated'].includes(type)) type = ts[i++]?.value ?? '';
      if (type === 'map' && ts[i]?.value === '<') { type += ts[i++]!.value; while (i < ts.length && ts[i]!.value !== '>') type += ts[i++]!.value; type += ts[i++]?.value ?? ''; }
      const name = ts[i]?.value; if (name && ts[i + 1]?.value === '=') { const number = Number(ts[i + 2]?.value); if (!Number.isSafeInteger(number) || number < 1 || number > 536870911 || number >= 19000 && number <= 19999 || Object.values(def.fields).some((f) => f.number === number) || Object.hasOwn(def.fields, name)) throw new Error('Invalid or duplicate Protobuf field number/name.'); def.fields[name] = { type, args: {}, line: start.line, number: Number(ts[i + 2]!.value), required, repeated }; i += 3; }
      else if (start.value === '{') { let depth = 1; while (i < ts.length && depth) { const value = ts[i++]!.value; if (value === '{') depth++; if (value === '}') depth--; } }
    }
    i++; stack.pop();
  };
  while (i < ts.length) if (ts[i++]!.value === 'message') { const name = ts[i++]!; readMessage(name.value, name.line); }
  return result;
}
const protobuf: SchemaReader = { id: 'protobuf-schema', version: '1', supports: (p) => p.endsWith('.proto'), read: readProto,
  limitation: 'Protobuf comparison covers explicit message field numbers/types, required additions and bounded numeric reserved declarations. It does not establish generated-code compatibility, service behavior, extensions, oneof semantics, all options or consumer execution.',
  compare(a, b, emit) {
    for (const [name, before] of Object.entries(a)) {
      const after = b[name]; if (!after) { emit('message-removed', name, `Protobuf message ${name} is removed.`); continue; }
      for (const [field, old] of Object.entries(before.fields)) {
        const next = Object.entries(after.fields).find(([, f]) => f.number === old.number);
        if (!next && !after.unknownFields && !after.reserved.has(old.number!) && !after.reservedRanges?.some(([low, high]) => old.number! >= low && old.number! <= high)) emit('removed-number-not-reserved', `${name}#${old.number}`, `Protobuf ${name}.${field} is removed without reserving field number ${old.number}.`, 'medium');
        if (next && next[1].type !== old.type) emit('field-type-changed', `${name}#${old.number}`, `Protobuf ${name} field number ${old.number} changes declared type from ${old.type} to ${next[1].type}.`);
        if (next && (next[1].repeated !== old.repeated || next[1].required !== old.required)) emit('field-cardinality-changed', `${name}#${old.number}`, `Protobuf ${name} field number ${old.number} changes required/repeated cardinality.`);
        if (next && next[0] !== field) emit('field-name-changed', `${name}#${old.number}`, `Protobuf ${name} field number ${old.number} changes name from ${field} to ${next[0]}. Check JSON/text consumers and intended reuse.`, 'medium');
      }
      for (const [field, value] of Object.entries(after.fields)) if (value.required && !Object.values(before.fields).some((f) => f.number === value.number)) emit('required-field-added', `${name}#${value.number}`, `Protobuf ${name} adds required field ${field}.`);
    }
  },
};
export function createSchemaPlugin(reader: SchemaReader): AnalysisPlugin {
  return { id: reader.id, version: reader.version, analyze({ before, after, changed }) {
    const result: AnalysisContribution = { plugin: reader.id, version: reader.version, evidence: [], findings: [], coverage: { status: 'complete', omittedPaths: [] }, limitations: [reader.limitation], graph: { nodes: [], edges: [], entityTypes: [{ name: 'schema-declaration', description: 'A parsed explicit GraphQL or Protobuf declaration; not an observed deployed implementation.' }], relationTypes: [] } };
    for (const c of changed) if (reader.supports(c.path)) {
      const old = before.files.find((f) => f.path === (c.previousPath ?? c.path)), next = after.files.find((f) => f.path === c.path);
      let a: Definitions, b: Definitions;
      try {
        for (const file of [old, next]) if (file) { const syntax = tokens(file.content); let depth = 0; for (const t of syntax) { if (t.value === '{') depth++; if (t.value === '}' && --depth < 0) throw new Error('Unbalanced schema.'); } if (depth) throw new Error('Unbalanced schema.'); }
        a = old ? reader.read(old.content) : {}; b = next ? reader.read(next.content) : {};
        if ([...Object.values(a), ...Object.values(b)].some((d) => d.unknownFields)) { result.coverage!.status = 'partial'; result.coverage!.omittedPaths.push(c.path); result.limitations.push(`${c.path}: unsupported field groups or reserved declarations require manual comparison.`); }
      } catch { result.coverage!.status = 'partial'; result.coverage!.omittedPaths.push(c.path); result.limitations.push(`${c.path}: invalid or unsupported schema structure; no removals were inferred.`); continue; }

      const location = (definitions: Definitions, subject: string) => {
        const name = Object.keys(definitions).sort((a, b) => b.length - a.length).find((n) => subject === n || subject.startsWith(n + '.') || subject.startsWith(n + '#'));
        if (!name) return 1; const definition = definitions[name]!, suffix = subject.slice(name.length);
        const field = suffix.startsWith('#') ? Object.values(definition.fields).find((f) => f.number === Number(suffix.slice(1))) : definition.fields[suffix.replace(/^\./, '').split('(')[0]!];
        return field?.line ?? definition.line;
      };
      const sources = (subject: string): ReviewEvidence['sources'] => [old ? { path: old.path, ref: before.ref, line: location(a, subject), detail: `${reader.id} ${subject}` } : undefined, next ? { path: next.path, ref: after.ref, line: location(b, subject), detail: `${reader.id} ${subject}` } : undefined].filter((v): v is ReviewEvidence['sources'][number] => !!v);
      for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) result.graph!.nodes.push({ id: `${reader.id}:${c.path}:${name}`, kind: 'schema-declaration', path: c.path, label: name, component: c.path.split('/')[0]!, change: !a[name] ? 'added' : !b[name] ? 'removed' : old?.content === next?.content ? 'unchanged' : 'modified', potentiallyAffected: false, addedLines: 0, deletedLines: 0, before: sources(name).find((s) => s.ref === before.ref), after: sources(name).find((s) => s.ref === after.ref) });
      reader.compare(a, b, (rule, subject, statement, severity = 'high') => {
        const id = `${reader.id}:${digest({ path: c.path, rule, subject }).slice(0, 24)}`;
        result.evidence.push({ id, label: statement, contextual: true, sources: sources(subject) }); result.findings.push({ id, rule, subject, severity, category: 'compatibility', statement, evidenceIds: [id], paths: [c.path], validation: 'Validate the declared contract with the actual compiler/schema tools and known consumers. Source comparison does not establish a deployed failure.' });
      });
    }
    return result;
  } };
}
export const graphqlPlugin = createSchemaPlugin(graphql), protobufPlugin = createSchemaPlugin(protobuf);
