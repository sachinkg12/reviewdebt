import { describe, it, expect } from 'vitest';
import { analyzeGraph, planReview } from '@reviewdebt/graph';
import { parseOwnership, reviewOwnership } from '../domain/ownership.js';
import { projectReviewGraph, reviewWorkspaceOverview, reviewFindingPage, reviewOntology } from '../presentation/workspace.js';
import { reviewFilePage } from '../presentation/file-focus.js';
import { EvidenceContextRetriever } from '../conversation/retrieval.js';
import { createProject } from '../application/bootstrap.js';
import type { ChangeAnalysis } from '../types.js';
function fixture(count = 4): ChangeAnalysis {
  const before = { ref: 'a'.repeat(40), files: Array.from({ length: count }, (_, i) => ({ path: `src/c${i}/value.ts`, content: `export const value${i} = 1;\n` })) }, after = { ref: 'b'.repeat(40), files: before.files.map((f, i) => ({ ...f, content: `export const value${i} = 2;\n` })) }, changes = before.files.map((f) => ({ path: f.path, status: 'modified' as const, addedLines: 1, deletedLines: 1 }));
  const graph = analyzeGraph(before, after, changes, { components: before.files.map((f, i) => ({ name: `Component ${i}`, prefix: `src/c${i}/` })) }), files = before.files.map((f, i) => ({ path: f.path, before: f.content, after: after.files[i]!.content, patch: '@@ -1 +1 @@\n-a\n+b' }));
  return { id: 'fixture', repositoryId: 'fixture', repository: 'fixture', title: 'Real source fixture', demo: true, graph, files, plan: planReview(graph, files), contributions: [], warnings: [] };
}
describe('bounded review workspace and declared responsibility', () => {
  it('pages component/file graphs without claiming omitted nodes are displayed and retains ontology meanings', () => {
    const analysis = fixture(140), first = projectReviewGraph(analysis), second = projectReviewGraph(analysis, { offset: 50 });
    expect(first.nodes).toHaveLength(50); expect(first.page.total).toBe(140); expect(first.page.next).toBe(50); expect(second.nodes.map((n) => n.id).some((id) => first.nodes.some((n) => n.id === id))).toBe(false);
    const inside = projectReviewGraph(analysis, { component: first.nodes[0]!.id }); expect(inside.nodes.some((n) => n.path)).toBe(true); expect(inside.component!.id).toBe(first.nodes[0]!.id);
    expect(projectReviewGraph(analysis, { search: 'src/c139/value.ts' }).nodes).toHaveLength(1); expect(() => projectReviewGraph(analysis, { limit: 101 })).toThrow(); expect(() => projectReviewGraph(analysis, { component: 'not a component' })).toThrow();
    expect(reviewOntology(analysis).entityTypes.some((t) => t.name === 'file' && t.count === 140)).toBe(true); expect(reviewWorkspaceOverview(analysis).validation.status).toBe('unavailable'); expect(reviewWorkspaceOverview(analysis).interpretation).toContain('No model'); expect(reviewFindingPage(analysis).page.total).toBe(0);
  });
  it('groups symbol calls into distinct file nodes while preserving exact evidence and related callers', () => {
    const a=fixture(2), file=a.graph.nodes.find((n)=>n.kind==='file')!, caller=a.graph.nodes.find((n)=>n.kind==='file'&&n.id!==file.id)!;
    const ref={path:file.path!,line:25,ref:a.graph.headRef,detail:'Changed declaration'};
    a.graph.nodes.push({...file,id:'symbol:changed',kind:'symbol',label:'pay',after:ref},{...caller,id:'symbol:caller',kind:'symbol',label:'invoke',after:{...ref,path:caller.path!}});
    a.graph.edges.push({id:'call',source:'symbol:caller',target:'symbol:changed',relation:'calls',change:'added',evidence:[{...ref,path:caller.path!,line:31}]});
    const view=projectReviewGraph(a,{component:file.component});
    expect(view.nodes.map((n)=>n.id)).toEqual([file.id,caller.id]);expect(view.nodes.some((n)=>n.kind==='symbol')).toBe(false);
    expect(view.edges[0]).toMatchObject({source:caller.id,target:file.id,relation:'calls',evidence:[{path:caller.path,line:31}]});expect(view.coverage.displayedRelationships).toBe(1);expect(view.coverage.note).toContain('grouped by file');
  });
  it('shows service resources without inventing a component owner or runtime call', () => {
    const a=fixture(1), reference={path:a.files[0]!.path,ref:a.graph.headRef,line:1,detail:'Literal declaration'};
    a.graph.nodes.push({id:'resource:payments',kind:'resource',label:'http:GET /payments',component:'resources',change:'removed',potentiallyAffected:false,addedLines:0,deletedLines:0,before:reference});
    a.graph.edges.push({id:'route-declaration',source:a.graph.nodes.find((n)=>n.path===a.files[0]!.path&&n.kind==='file')!.id,target:'resource:payments',relation:'resource_declares',change:'removed',evidence:[reference]});
    a.graph.edges.push({id:'unrelated-import',source:a.graph.nodes.find((n)=>n.kind==='file')!.id,target:'resource:payments',relation:'imports',change:'added',evidence:[reference]});
    const projected=projectReviewGraph(a,{layer:'boundaries'});expect(projected.edges.every((edge)=>edge.relation.startsWith('resource_'))).toBe(true);expect(projected.coverage.indexedRelationships).toBe(1);expect(projected.nodes.some((n)=>n.id==='resource:payments')).toBe(true);expect(projected.edges.some((e)=>e.relation==='resource_declares')).toBe(true);expect(projected.coverage.note).toContain('runtime');expect(()=>projectReviewGraph(a,{layer:'unknown'})).toThrow('Unsupported');
  });
  it('bounds presentation for 2,001 components and exposes remaining pages instead of silently showing 24', () => {
    const a=fixture(1), base=a.graph.nodes.find((n)=>n.kind==='component')!;a.graph.nodes=Array.from({length:2001},(_,i)=>({...base,id:'component:'+i,component:'c'+i,label:'Component '+i}));a.graph.edges=[];
    const projected=projectReviewGraph(a,{limit:40});expect(projected.page.total).toBe(2001);expect(projected.nodes).toHaveLength(40);expect(projected.page.next).toBe(40);expect(Buffer.byteLength(JSON.stringify(projected))).toBeLessThan(100000);
  });
  it('connects changed files through actual intermediate imports and omits package noise without inventing a direct caller', () => {
    const before={ref:'a'.repeat(40),files:[{path:'lib/response.js',content:"const utils = require('./utils');\nexports.links = value => value;\n"},{path:'lib/utils.js',content:'exports.value = 1;\n'},{path:'lib/express.js',content:"module.exports = require('./response');\n"},{path:'index.js',content:"module.exports = require('./lib/express');\n"},{path:'test/links.js',content:"const express = require('../index');\n"}]},after={ref:'b'.repeat(40),files:before.files.map(f=>({...f,content:['lib/response.js','test/links.js'].includes(f.path)?f.content+'// changed\n':f.content}))};
    const a=fixture(1);a.graph=analyzeGraph(before,after,[{path:'lib/response.js',status:'modified',addedLines:1,deletedLines:0},{path:'test/links.js',status:'modified',addedLines:1,deletedLines:0}],{});a.files=before.files.map(f=>({path:f.path,before:f.content,after:after.files.find(x=>x.path===f.path)!.content,patch:'@@ -1 +1 @@'}));
    const graph=projectReviewGraph(a,{layer:'files',focus:'lib/response.js'});expect(graph.nodes.map(n=>n.path)).toEqual(expect.arrayContaining(['lib/response.js','lib/express.js','index.js','test/links.js']));expect(graph.edges.some(e=>e.source==='file:test/links.js'&&e.target==='file:lib/response.js')).toBe(false);expect(graph.edges.every(e=>e.relation==='imports')).toBe(true);expect(graph.nodes.some(n=>n.path==='lib/utils.js')).toBe(false);expect(graph.coverage).toMatchObject({omittedNeighbors:1});expect(projectReviewGraph(a,{layer:'files',focus:'lib/response.js',nearby:true}).nodes.some(n=>n.path==='lib/utils.js')).toBe(true);expect(reviewFilePage(a,{changedOnly:true}).files.map(f=>f.path)).toEqual(['lib/response.js','test/links.js']);expect(()=>projectReviewGraph(a,{layer:'files',focus:'../outside'})).toThrow('not in');
  });
  it('uses last matching supported CODEOWNERS declarations and exposes unsupported/cleared assignments', () => {
    const policy = parseOwnership('* @default\n/src/ @team/backend\nsrc/private/** @security\nsrc/public/*\n*.java @jvm\n', '.github/CODEOWNERS', 'base');
    const result = reviewOwnership(['src/pay.ts','src/private/pay.ts','src/public/pay.ts','deep/Thing.java','other.md'], policy);
    expect(result.files.find((f) => f.path === 'src/pay.ts')!.owners).toEqual(['@team/backend']); expect(result.files.find((f) => f.path === 'src/private/pay.ts')!.owners).toEqual(['@security']); expect(result.files.find((f) => f.path === 'src/public/pay.ts')!.status).toBe('unassigned'); expect(result.files.find((f) => f.path === 'deep/Thing.java')!.owners).toEqual(['@jvm']);
    const partial = reviewOwnership(['src/pay.ts'], parseOwnership('* @default\n!src/ @unsupported\n', 'CODEOWNERS', 'base')); expect(partial.files[0]!.status).toBe('partial'); expect(partial.limitations.join(' ')).toContain('membership');
  });
  it('reads ownership from the resolved base tip, never the proposed head policy', async () => {
    const a = fixture(1), reads: string[] = [], source = { id: 'fixture', resolve: async (ref: string) => ref === 'base' ? a.graph.baseRef : a.graph.headRef, mergeBase: async () => a.graph.baseRef, changes: async () => [{ path: a.files[0]!.path, status: 'modified' as const, addedLines: 1, deletedLines: 1, isBinary: false, isGenerated: false }], patch: async () => a.files[0]!.patch,
      read: async (ref: string, path: string) => { reads.push(`${ref}:${path}`); return path === '.github/CODEOWNERS' ? ref === a.graph.baseRef ? '* @base-owner' : '* @attacker' : undefined; },
      snapshot: async (ref: string) => ({ snapshot: { ref, files: [{ path: a.files[0]!.path, content: ref === a.graph.baseRef ? a.files[0]!.before : a.files[0]!.after }] }, digests: {}, coverage: { eligible: 1, loaded: 1, bytes: 30, cachedBlobs: 0, omitted: [] } }) };
    const result = await createProject('/fixture', { source }).analyze('base','head'); expect(result.ownership!.files[0]!.owners).toEqual(['@base-owner']); expect(reads.some((r) => r === `${a.graph.headRef}:.github/CODEOWNERS`)).toBe(false);
  });
});
describe('evidence-directed context rather than file prefixes', () => {
  it('retrieves changed declarations deep in a file and their before/after locations within bounds', () => {
    const a = fixture(1), text = Array.from({ length: 4000 }, (_, i) => `// Padding line ${i}`).join('\n') + '\nexport function pay(region: string) { return region; }\n'; a.files[0]!.before = text.replace('region: string',''); a.files[0]!.after = text; a.files[0]!.patch = '@@ -4001 +4001 @@\n-old\n+new';
    const retrieved = new EvidenceContextRetriever().retrieve(a, 'Explain the new region argument', new Set(), 'pr', 8);
    for (const side of ['before','after']) expect(retrieved.excerpts.some((e) => e.side === side && e.startLine <= 4001 && e.endLine >= 4001)).toBe(true);
    expect(retrieved.excerpts.every((e) => Buffer.byteLength(e.text) <= 5000)).toBe(true); expect(retrieved.warnings.join(' ')).toContain('only lines'); expect(new EvidenceContextRetriever().retrieve(a, 'Explain', new Set(), 'selected', 8).excerpts).toEqual([]);
  });
  it('includes an unchanged connected caller in related mode and excludes unrelated source', () => {
    const a = fixture(3), changed = a.files[0]!.path, caller = a.files[1]!.path, unrelated = a.files[2]!.path; a.files[1]!.patch = ''; a.graph.dependencies = [{ source: `file:${caller}`, target: `file:${changed}`, change: 'unchanged' }];
    const result = new EvidenceContextRetriever().retrieve(a, 'What can the caller do?', new Set([changed]), 'related', 8); expect(result.excerpts.some((e) => e.path === caller)).toBe(true); expect(result.excerpts.some((e) => e.path === changed || e.path === unrelated)).toBe(false);
  });
});
