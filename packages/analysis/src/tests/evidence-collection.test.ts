import { describe,it,expect } from 'vitest';
import { analyzeGraph,planReview } from '@reviewdebt/graph';
import { evidenceContext,coverageEvidence,declaredRanges,packageTrackingEvidence,collectReviewComments,trackReviewDebt,TrackingHistoryRepository,MemoryStateStore } from '../index.js';
const ref='1'.repeat(40),base='0'.repeat(40);
function source(){const text='export const a=1;\nexport const b=2;\nexport const c=3;\n',path='a.ts',graph=analyzeGraph({ref:base,files:[]},{ref,files:[{path,content:text}]}),files=[{path,after:text,patch:'@@ -0,0 +1,3 @@\n+export const a=1;\n+export const b=2;\n+export const c=3;\n'}];return{id:'collection',repositoryId:'collection',repository:'collection',title:'Example',demo:true,graph,files,warnings:[],plan:planReview(graph,files)};}
describe('actual evidence acquisition contracts',()=>{
 it('packages selected LCOV and declarations with source bindings and no raw report/individual actors',()=>{
  const a=source(),context=evidenceContext(a),input=packageTrackingEvidence(context,[coverageEvidence(context,'SF:/ci/root/a.ts\nDA:1,1\nDA:2,0\nDA:3,1\nLF:3\nLH:2\nend_of_record\n',true),declaredRanges(context,'attribution',['a.ts:1:2'])],'/ci/root');
  const result=trackReviewDebt(a,{scope:'PR:1',evidence:input});expect(result.counts).toMatchObject({aiLines:2,coveredChangedLines:2,uncoveredChangedLines:1,reviewUnknownLines:3});expect(result.score.value).toBeNull();expect(JSON.stringify(input)).not.toContain('/ci/root');expect(JSON.stringify(input)).not.toContain('DA:');expect(input.artifacts[0]!.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
 });
 it('collects current right-side platform comments, excludes stale/left comments, and never expands approvals',async()=>{
  const a=source(),context=evidenceContext(a),info=async()=>({headRef:ref,author:'author'});
  const collected=await collectReviewComments(context,{info,comments:async()=>[
   {id:1,path:'a.ts',commit_id:ref,line:1,side:'RIGHT',user:{login:'maintainer',type:'User'}},
   {id:2,path:'a.ts',commit_id:base,line:2,side:'RIGHT',user:{login:'maintainer',type:'User'}},
   {id:3,path:'a.ts',commit_id:ref,line:3,side:'LEFT',user:{login:'maintainer',type:'User'}}
  ]});expect(collected.complete).toBe(true);
  const result=trackReviewDebt(a,{scope:'PR:1',evidence:packageTrackingEvidence(context,[collected.artifact])});expect(result.counts).toMatchObject({reviewEvidenceLines:1,noReviewEvidenceLines:2});expect(collected.artifact.references).toEqual([{kind:'platform-comment',id:'1'}]);
 });
 it('keeps partial collections unknown and discards collection if the head advances',async()=>{
  const context=evidenceContext(source());const comments=Array.from({length:100},(_,index)=>({id:index+1,path:'a.ts',commit_id:ref,line:1,side:'RIGHT',user:{login:'reviewer',type:'User'}}));
  const partial=await collectReviewComments(context,{info:async()=>({headRef:ref,author:'author'}),comments:async()=>comments},1);expect(partial.complete).toBe(false);
  const s=trackReviewDebt(source(),{scope:'PR:1',evidence:packageTrackingEvidence(context,[partial.artifact])});expect(s.counts.reviewUnknownLines).toBe(2);expect(s.counts.noReviewEvidenceLines).toBe(0);
  let calls=0;await expect(collectReviewComments(context,{info:async()=>({headRef:++calls===1?ref:base,author:'author'}),comments:async()=>[]})).rejects.toThrow('changed during');
 });
 it('preserves source history in explicit migrations and archives closed scopes without data loss',async()=>{
  const repository=new TrackingHistoryRepository(new MemoryStateStore(),{scopes:1,entriesPerScope:10}),s=trackReviewDebt(source(),{scope:'PR:1',state:'closed'});
  await repository.record(s,0);const preview=await repository.previewMigration('collection','logical');expect(preview.conflicts).toEqual([]);await repository.migrate('collection','logical',1,0);
  expect((await repository.get('collection')).scopes).toHaveLength(1);expect((await repository.get('logical')).scopes).toHaveLength(1);
  const archived=await repository.archive('logical','PR:1',1);expect(archived.scopes).toHaveLength(0);expect(archived.archives).toHaveLength(1);
  await repository.record({...s,repositoryId:'logical',scope:'PR:2',id:'new-scope'},2);expect((await repository.get('logical')).scopes[0]!.scope).toBe('PR:2');
  await expect(repository.restore('logical',archived.archives![0]!.key,3)).rejects.toThrow('conflicts');
  await repository.archive('logical','PR:2',3);await repository.restore('logical',archived.archives![0]!.key,4);expect((await repository.get('logical')).scopes[0]!.scope).toBe('PR:1');
 });
});
