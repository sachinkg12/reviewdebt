import { describe, it, expect } from 'vitest';
import { analyzeGraph, planReview, isTestSourcePath } from '@reviewdebt/graph';
import { trackReviewDebt, sourceHash, GitHubPullRequests, importTrackingReport, TrackingHistoryRepository, MemoryStateStore, repositoryRemote, repositoryIdentity, reviewWorkspaceOverview } from '../index.js';
import { nonExecutableLines } from '../tracking/executable.js';
const head = '1'.repeat(40), base = '0'.repeat(40), now = '2026-12-10T12:00:00Z';
function fixture(text = 'export function charge(value: number) {\n  return value;\n}\n') {
  const path = 'src/a.ts', graph = analyzeGraph({ref:base,files:[]},{ref:head,files:[{path,content:text}]}), lines = text.trimEnd().split('\n');
  const files = [{path,after:text,patch:`@@ -0,0 +1,${lines.length} @@\n`+lines.map(line=>'+'+line).join('\n')+'\n'}];
  return {id:'audit',repositoryId:'fixture',repository:'fixture',title:'Audit',demo:true,graph,files,warnings:[],plan:planReview(graph,files)};
}
function evidence(a:ReturnType<typeof fixture>,report:string) {
  const binding={path:'src/a.ts',sourceSha256:sourceHash(a.files[0]!.after),complete:true};
  return {version:1,repositoryId:a.repositoryId,headRef:head,artifacts:[
    {format:'review-ranges-v1',headRef:head,producer:'Controlled claims',observedAt:now,files:[{...binding,ranges:[{startLine:1,endLine:3,actor:'human',reviewer:'reviewer',basis:'range-attestation'}]}]},
    {format:'lcov-v1',headRef:head,producer:'Controlled coverage',observedAt:now,files:[binding],report}
  ]};
}
describe('adversarial product regressions',()=>{
  it('does not present empty instrumentation as complete zero; proves only supported non-executable syntax',()=>{
    const a=fixture(),s=trackReviewDebt(a,{scope:'PR:1',now,evidence:evidence(a,'SF:src/a.ts\nLF:0\nLH:0\nend_of_record\n')});
    expect(s.counts).toMatchObject({nonInstrumentedChangedLines:2,nonExecutableChangedLines:1});expect(s.score).toMatchObject({value:null,status:'incomplete',lower:0,upper:50});
    const comment=fixture('// documentation\n\n// more documentation\n');
    const c=trackReviewDebt(comment,{scope:'PR:1',now,evidence:evidence(comment,'SF:src/a.ts\nLF:0\nLH:0\nend_of_record\n')});
    expect(c.counts.nonExecutableChangedLines).toBe(3);expect(c.score.value).toBe(0);
  });
  it('recomputes imported normalized records and rejects changed score fields or source',()=>{
    const a=fixture(),s=trackReviewDebt(a,{scope:'PR:1',now,evidence:evidence(a,'SF:src/a.ts\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n')});
    expect(importTrackingReport(a,s,'PR:1').score.value).toBe(25);
    expect(()=>importTrackingReport(a,{...s,score:{...s.score,value:0}},'PR:1')).toThrow('totals');
    const other=fixture('export const changed=1;\n');expect(()=>importTrackingReport(other,s,'PR:1')).toThrow('totals');
    expect(JSON.stringify(s.input)).not.toContain('reviewer');expect(JSON.stringify(s.input)).not.toContain('DA:');
  });
  it('shares logical repository identity across PRs and credentials while preserving source identity',async()=>{
    const api=new GitHubPullRequests({allowedRepositories:['o/r']},async()=>{throw Error('No network');});
    const make=(number:number)=>api.source({url:`https://github.com/o/r/pull/${number}`,owner:'o',repository:'r',number,title:'Fixture',body:'',baseRef:base,headRef:head,headRepository:'o/r',changedFiles:1});
    const [one,two]=await Promise.all([make(1),make(2)]);expect(one.id).not.toBe(two.id);
    const [first,second]=await Promise.all([one.identity(),two.identity()]);expect(first.id).toBe(second.id);
    const repo=new TrackingHistoryRepository(new MemoryStateStore());
    await repo.record(trackReviewDebt({...fixture(),repositoryId:first.id},{scope:'PR:1',now}),0);
    await repo.record(trackReviewDebt({...fixture(),repositoryId:second.id},{scope:'PR:2',now}),1);
    expect((await repo.summary(first.id)).openScopes).toBe(2);
    expect(repositoryRemote('https://SECRET@github.com/O/R.git')).toBe('github.com/o/r');
    expect(repositoryIdentity('clone1','git@github.com:o/r.git').id).toBe(first.id);
    expect(repositoryIdentity('clone2','ssh://git@github.com/o/r').id).toBe(first.id);
    expect(repositoryIdentity('x','https://other.example/o/r').id).not.toBe(first.id);
  });
  it.each(['src/payment_test.go','src/test_payment.py','src/payment_test.py','src/PaymentTest.java','src/a.test.ts'])('classifies %s as test source',path=>expect(isTestSourcePath(path)).toBe(true));
  it('keeps template content and invalid/unsupported syntax out of non-executable proofs',()=>{
    expect([...nonExecutableLines('a.ts','const value=`start\n// not a comment\nend`;\n')]).not.toContain(2);
    expect(nonExecutableLines('a.ts','function broken( {\n// comment\n').size).toBe(0);
    expect(nonExecutableLines('a.py','# comment\n').size).toBe(0);
    expect(isTestSourcePath('src/Contest.java')).toBe(false);
  });
  it('accounts for CommonJS assigned functions and describes body-only changes',()=>{
    const path='lib/a.js',before='exports.run = function(value) { return value; };\n',after='exports.run = function(value) { return String(value); };\n';
    const graph=analyzeGraph({ref:base,files:[{path,content:before}]},{ref:head,files:[{path,content:after}]}),files=[{path,before,after,patch:''}];
    const a={...fixture(),graph,files,plan:planReview(graph,files)};
    expect(graph.review?.functions.find(f=>f.name==='exports.run')).toMatchObject({change:'modified',signatureChanged:false,exposure:'exported'});
    expect(reviewWorkspaceOverview(a).changes.join(' ')).toContain('implementation changed');
    expect(graph.review?.observations.some(f=>f.kind==='call-added')).toBe(true);
  });
});
