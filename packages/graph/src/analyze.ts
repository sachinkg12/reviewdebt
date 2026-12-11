import { isTestSourcePath } from './classification.js';
import { sourceFactsKey, typeScriptParser } from './parsers.js';
import { defaultImportResolvers, projectConfiguration, resolveRepositoryImports } from './resolvers.js';
import type { SourceFacts, SourceDeclaration as Decl } from './parsers.js';
import { analyzeSourceChanges } from './semantics.js';
import { importFactsKey } from './types.js';
import type { Change, ChangeGraph, ChangedPath, ComponentRule, Edge, Entity, Evidence, GraphOptions, Snapshot, ResolvedImportFact } from './types.js';

const CONTEXT = {
  entityTypes: [
    { name: 'component' as const, description: 'A configured path group, workspace package, or inferred source folder.' },
    { name: 'file' as const, description: 'A versioned repository file.' },
    { name: 'symbol' as const, description: 'A named declaration supplied by a registered source parser.' },
    { name: 'test' as const, description: 'A file identified by a conventional test path; this does not establish test coverage.' },
    { name: 'external' as const, description: 'A non-relative import not resolved to a repository file.' },
  ],
  relationTypes: [
    { name: 'contains' as const, description: 'A component groups a file by path.' },
    { name: 'declares' as const, description: 'A source file contains a named declaration.' },
    { name: 'imports' as const, description: 'A literal import, re-export, require, or dynamic import names another module. Not a runtime call.' },
  ],
};
interface Parsed extends SourceFacts { content: string }
const sort = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function component(path: string, rules: ComponentRule[]): string {
  const rule = [...rules].sort((a, b) => b.prefix.length - a.prefix.length || sort(a.name, b.name))
    .find((r) => path === r.prefix.replace(/\/$/, '') || path.startsWith(r.prefix.replace(/\/$/, '') + '/'));
  if (rule) return rule.name;
  const p = path.split('/');
  if (['packages', 'apps', 'services'].includes(p[0]!) && p.length > 2) return p.slice(0, 2).join('/');
  if (p[0] === 'src' && p.length > 2) return p.slice(0, 2).join('/');
  return p.length > 1 ? p[0]! : 'root';
}
const status = (a: string | undefined, b: string | undefined): Change => a === undefined ? 'added' : b === undefined ? 'removed' : a === b ? 'unchanged' : 'modified';

/** Pure, deterministic snapshot comparison. No filesystem, network, or model calls. */
export function analyzeGraph(base: Snapshot, head: Snapshot, changes?: ChangedPath[], options: GraphOptions = {}): ChangeGraph {
  const parsers = options.parsers ?? [typeScriptParser], parseFailures = new Set<string>();
  const parseFile = (file: Snapshot['files'][number]): Parsed => {
    const parser = parsers.find((p) => p.supports(file.path));
    if (!parser) return { content: file.content, declarations: [], imports: [] };
    try { return { content: file.content, ...(options.sourceFacts?.get(sourceFactsKey(parser, file)) ?? parser.parse(file)) }; }
    catch { parseFailures.add(file.path); return { content: file.content, declarations: [], imports: [] }; }
  };
  const before = new Map([...base.files].sort((a, b) => sort(a.path, b.path)).map((f) => [f.path, parseFile(f)]));
  const after = new Map([...head.files].sort((a, b) => sort(a.path, b.path)).map((f) => [f.path, parseFile(f)]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort(sort);
  const changed = new Set(changes ? changes.flatMap((c) => c.previousPath ? [c.path, c.previousPath] : [c.path])
    : paths.filter((p) => before.get(p)?.content !== after.get(p)?.content));
  const counts = new Map<string, ChangedPath>();
  for (const c of changes ?? []) {
    counts.set(c.path, c);
    if (c.previousPath) counts.set(c.previousPath, { path: c.previousPath, status: 'deleted' });
  }
  const allEdges = new Map<string, Edge>();
  const edgeSides = new Map<string, Set<string>>();
  let unresolvedImports = 0;
  const external = new Set<string>();
  function addEdge(source: string, target: string, relation: Edge['relation'], evidence: Evidence, side: 'before' | 'after') {
    const id = `${relation}:${source}->${target}`;
    const sides = edgeSides.get(id) ?? new Set<string>();
    sides.add(side); edgeSides.set(id, sides);
    const e = allEdges.get(id);
    if (e) { e.evidence.push(evidence); e.change = sides.size === 2 ? 'unchanged' : side === 'before' ? 'removed' : 'added'; }
    else allEdges.set(id, { id, source, target, relation, change: side === 'before' ? 'removed' : 'added', evidence: [evidence] });
  }
  for (const [side, files, ref] of [['before', before, base.ref], ['after', after, head.ref]] as const) {
    for (const [path, file] of files) {
      const indexed = options.resolvedImports?.get(importFactsKey(ref, path));
      const entries = indexed ?? file.imports.flatMap<ResolvedImportFact>((im) => { const targets = resolveRepositoryImports(im.specifier, path, { files }, options.importResolvers ?? defaultImportResolvers); return targets.length ? targets.map((target) => ({ ...im, target })) : [{ ...im, target: undefined }]; });
      for (const im of entries) {
        const target = im.target;
        if (!target && im.specifier.startsWith('.')) { unresolvedImports++; continue; }
        if (!target) external.add(im.specifier);
        addEdge(`file:${path}`, target ? `file:${target}` : `external:${im.specifier}`, 'imports',
          { path, line: im.line, ref, detail: `Imports ${im.specifier}` }, side);
      }
    }
  }
  // Traverse importers in the head graph. These are possible dependents, not verified runtime impacts.
  const affected = new Set<string>(), frontier = [...changed];
  const importers = new Map<string, string[]>();
  for (const e of allEdges.values()) if (e.relation === 'imports' && e.target.startsWith('file:')) {
    const list = importers.get(e.target) ?? []; list.push(e.source.slice(5)); importers.set(e.target, list);
  }
  for (let i = 0; i < frontier.length; i++) {
    const target = `file:${frontier[i]}`;
    for (const importer of importers.get(target) ?? []) {
      if (!changed.has(importer) && !affected.has(importer)) { affected.add(importer); frontier.push(importer); }
    }
  }
  const visible = new Set([...(options.includeAll ? paths : []), ...changed, ...affected]);
  const primary = new Set(visible);
  // Include immediate dependencies of changed/affected files as context, without expanding the entire repository.
  for (const e of allEdges.values()) if (e.relation === 'imports' && primary.has(e.source.slice(5)) && e.target.startsWith('file:')) visible.add(e.target.slice(5));
  const nodes = new Map<string, Entity>();
  const rules = options.components ?? [];
  for (const path of [...visible].sort(sort)) {
    const a = before.get(path), b = after.get(path);
    if (!a && !b && !changed.has(path)) continue;
    const group = component(path, rules), kind = isTestSourcePath(path, options.testRoots) ? 'test' as const : 'file' as const;
    const metadataStatus = counts.get(path)?.status;
    const change = a || b ? status(a?.content, b?.content) : metadataStatus === 'added' || metadataStatus === 'copied' ? 'added' : metadataStatus === 'deleted' ? 'removed' : 'modified';
    const evidence = (ref: string): Evidence => ({ path, ref, line: 1, detail: 'Versioned file' });
    const file: Entity = { id: `file:${path}`, label: path.split('/').at(-1)!, kind, component: group, path,
      change, potentiallyAffected: affected.has(path), addedLines: counts.get(path)?.addedLines ?? 0, deletedLines: counts.get(path)?.deletedLines ?? 0,
      ...(a ? { before: evidence(base.ref) } : {}), ...(b ? { after: evidence(head.ref) } : {}) };
    nodes.set(file.id, file);
    if (changed.has(path) || options.includeAll) {
      const aDecl = new Map(a?.declarations.map((d) => [d.name, d]) ?? []), bDecl = new Map(b?.declarations.map((d) => [d.name, d]) ?? []);
      for (const name of [...new Set([...aDecl.keys(), ...bDecl.keys()])].sort(sort)) {
        const da = aDecl.get(name), db = bDecl.get(name), d = db ?? da!;
        const id = `symbol:${path}#${name}`;
        const ev = (decl: Decl, ref: string): Evidence => ({ path, ref, line: decl.line, detail: `${decl.kind} ${name}` });
        nodes.set(id, { id, label: name, kind: 'symbol', component: group, path, symbolKind: d.kind,
          change: status(da?.text, db?.text), potentiallyAffected: false, addedLines: 0, deletedLines: 0,
          ...(da ? { before: ev(da, base.ref) } : {}), ...(db ? { after: ev(db, head.ref) } : {}) });
        if (da) addEdge(file.id, id, 'declares', ev(da, base.ref), 'before');
        if (db) addEdge(file.id, id, 'declares', ev(db, head.ref), 'after');
      }
    }
  }
  for (const group of [...new Set([...nodes.values()].map((n) => n.component))].sort(sort)) {
    const members = [...nodes.values()].filter((n) => n.component === group && n.kind !== 'symbol');
    const hasBefore = members.some((n) => n.before), hasAfter = members.some((n) => n.after);
    const change: Change = !hasBefore ? 'added' : !hasAfter ? 'removed' : members.some((n) => n.change !== 'unchanged') ? 'modified' : 'unchanged';
    const id = `component:${group}`;
    nodes.set(id, { id, label: group, kind: 'component', component: group, change,
      potentiallyAffected: members.some((n) => n.potentiallyAffected), addedLines: members.reduce((s, n) => s + n.addedLines, 0),
      deletedLines: members.reduce((s, n) => s + n.deletedLines, 0) });
    for (const member of members) {
      if (member.before) addEdge(id, member.id, 'contains', member.before, 'before');
      if (member.after) addEdge(id, member.id, 'contains', member.after, 'after');
    }
  }
  for (const name of [...external].sort(sort)) if ([...allEdges.values()].some((e) => e.target === `external:${name}` && nodes.has(e.source))) {
    nodes.set(`external:${name}`, { id: `external:${name}`, label: name, kind: 'external', component: 'external', change: 'unchanged', potentiallyAffected: false, addedLines: 0, deletedLines: 0 });
  }
  const edges = [...allEdges.values()].filter((e) => nodes.has(e.source) && nodes.has(e.target))
    .sort((a, b) => sort(a.id, b.id)).map((e) => ({ ...e, evidence: e.evidence.sort((a, b) => sort(a.ref, b.ref) || sort(a.path, b.path) || a.line - b.line) }));
  const entities = [...nodes.values()].sort((a, b) => sort(a.id, b.id));
  const graph: ChangeGraph = {
    schemaVersion: '1.0.0', baseRef: base.ref, headRef: head.ref, nodes: entities, edges, ontology: { entityTypes: CONTEXT.entityTypes.map((t) => ({ ...t })), relationTypes: CONTEXT.relationTypes.map((t) => ({ ...t })) },
    dependencies: [...allEdges.values()].filter((e) => e.relation === 'imports' && e.source.startsWith('file:') && e.target.startsWith('file:'))
      .map((e) => ({ source: e.source.slice(5), target: e.target.slice(5), change: e.change })),
    metrics: {
      changedFiles: entities.filter((n) => ['file', 'test'].includes(n.kind) && n.change !== 'unchanged').length,
      changedComponents: entities.filter((n) => n.kind === 'component' && n.change !== 'unchanged').length,
      changedSymbols: entities.filter((n) => n.kind === 'symbol' && n.change !== 'unchanged').length,
      potentiallyAffectedFiles: affected.size,
      connectedTests: entities.filter((n) => n.kind === 'test' && n.potentiallyAffected).length,
      addedDependencies: edges.filter((e) => e.relation === 'imports' && e.change === 'added').length,
      removedDependencies: edges.filter((e) => e.relation === 'imports' && e.change === 'removed').length,
      parsedFiles: paths.filter((p) => parsers.some((parser) => parser.supports(p)) && !parseFailures.has(p)).length,
      unsupportedFiles: paths.filter((p) => !parsers.some((parser) => parser.supports(p))).length, unresolvedImports,
    },
    limitations: [
      `Registered source parsers: ${parsers.map((p) => p.id).join(', ')}. Lexical adapters do not establish full compiler or call semantics; unsupported formats remain file evidence.`,
      'An import path indicates a possible dependency, not a runtime call or proof of behavioral impact.',
      'Import resolution reads nearest/inherited local tsconfig settings and conventional types/import/default workspace exports as data. Unsupported package conditions, missing external configurations and dynamic imports remain unverified.',
      'Component boundaries are inferred from paths unless explicit component rules are supplied.',
      'Connected test files import affected code directly or transitively; this does not establish execution, assertions, or coverage.',
      ...[...new Set([...after.keys()].filter((p) => /\.[cm]?[jt]sx?$/.test(p)).flatMap((p) => projectConfiguration(after, p).limitations))].slice(0, 12).map((message) => `Project configuration: ${message}`),
      ...(parseFailures.size ? [`${parseFailures.size} source paths could not be parsed: ${[...parseFailures].slice(0, 8).join(', ')}.`] : []),
      ...(unresolvedImports ? [`${unresolvedImports} relative import occurrences across the two snapshots could not be resolved.`] : []),
    ],
  };
  const relevant = new Set(graph.nodes.filter((n) => n.path).map((n) => n.path!)), queue = [...relevant];
  const imports = new Map<string, string[]>();
  for (const e of graph.dependencies ?? []) imports.set(e.source, [...(imports.get(e.source) ?? []), e.target]);
  for (let i = 0; i < queue.length; i++) for (const path of imports.get(queue[i]!) ?? []) if (!relevant.has(path)) { relevant.add(path); queue.push(path); }
  graph.review = options.comparisonAnalysis === false ? {functions:[],calls:[],callChecks:[],observations:[],limitations:['Change-only semantic checks are not applicable to the current-source inventory.']} : analyzeSourceChanges({ ...base, files: base.files.filter((f) => relevant.has(f.path) || f.path.endsWith('.json')) }, { ...head, files: head.files.filter((f) => relevant.has(f.path) || f.path.endsWith('.json')) }, graph, options.importResolvers);
  return graph;
}

export function toJsonLd(graph: ChangeGraph): object {
  const iri = (id: string) => `urn:reviewdebt:entity:${encodeURIComponent(id)}`;
  return {
    '@context': { rd: 'urn:reviewdebt:vocab:', '@vocab': 'urn:reviewdebt:vocab:',
      source: { '@type': '@id' }, target: { '@type': '@id' } },
    schemaVersion: graph.schemaVersion, baseRef: graph.baseRef, headRef: graph.headRef,
    '@graph': [...graph.nodes.map((n) => ({ '@id': iri(n.id), '@type': n.kind, ...n })),
      ...graph.edges.map((e) => ({ ...e, '@id': iri(e.id), '@type': e.relation, source: iri(e.source), target: iri(e.target) }))],
  };
}
