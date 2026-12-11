import { describe, expect, it } from 'vitest';
import { evaluateCases, scoreAnnotations } from '../evaluation/harness.js';
import { analysis, answer } from './helpers.js';
import { scoreOmissions,measureTasks,policySensitivity,emptyTrackingCounts } from '../index.js';
const a = analysis({ 'src/a.ts': 'export function a() { return 1; }' }, { 'src/a.ts': 'export function a() { return 2; }' });
const cases = [{ id: 'case', repo: 'fixture', base: 'base', head: 'head' }];
describe('evaluation and independent judgments', () => {
  it('keeps static-only execution separate from model quality and leaves unjudged accuracy undefined', async () => {
    const report = await evaluateCases(cases, { analyze: async () => a });
    expect(report.execution).toBe('static-only'); expect(report.results).toHaveLength(2);
    expect(report.results.every((r) => !r.model && !r.claims.length)).toBe(true);
    expect(scoreAnnotations(report, []).supportRateAmongDecisiveJudgments).toBeNull();
  });
  it('exports stable claim IDs and computes only the supplied human judgments', async () => {
    const report = await evaluateCases(cases, { analyze: async () => a, provider: { id: 'scripted', explain: async (u) => answer(u) }, execution: 'scripted' });
    const ids = report.results.flatMap((r) => r.claims.map((c) => c.id));
    expect(ids.length).toBeGreaterThan(2);
    const metrics = scoreAnnotations(report, [{ claimId: ids[0]!, reviewer: 'reviewer-a', judgment: 'supported' }, { claimId: ids[1]!, reviewer: 'reviewer-a', judgment: 'uncertain' }]);
    expect(metrics.annotatedClaims).toBe(2); expect(metrics.denominator).toBe(1); expect(metrics.supportRateAmongDecisiveJudgments).toBe(1);
    expect(() => scoreAnnotations(report, [{ claimId: 'unknown', reviewer: 'reviewer', judgment: 'supported' }])).toThrow('existing claim');
  });
  it('keeps repository targets separate, retains failures, and can ask the existing bounded chat service',async()=>{
    const snapshot={...a,target:{kind:'snapshot' as const,ref:a.graph.headRef,requestedRef:'HEAD'}};
    let calls=0;const report=await evaluateCases([{id:'snapshot',repo:'fixture',target:{kind:'snapshot',ref:'HEAD'},split:'held-out',group:'repo-one',referenceFacts:[{id:'fact',statement:'Current declaration exists.'}],question:{question:'Explain the current declaration',mode:'selected',attachments:[{kind:'file',path:'src/a.ts',side:'after'}]}},{id:'failed',repo:'unavailable',target:{kind:'history',to:'HEAD'}}],{analyze:async item=>{if(item.id==='failed')throw Error('Unavailable');return snapshot;},conversationProvider:{id:'scripted/model',destination:'offline fixture',answer:async request=>{calls++;const source=request.sources[0]!;return{answer:'A current declaration is present.',citations:[{sourceId:source.id,startLine:source.startLine,endLine:source.endLine}],unknowns:[]};}},conversationConsent:true,execution:'scripted'});
    expect(calls).toBe(1);expect(report.results).toHaveLength(1);expect(report.results[0]!).toMatchObject({unit:'current-source',strategy:'repository-context',target:{kind:'snapshot'},condition:{split:'held-out',group:'repo-one'}});expect(report.failures).toEqual([{caseId:'failed',stage:'acquisition',reason:expect.any(String)}]);
    expect(scoreAnnotations(report,[]).claimOutcomes.unannotated).toBe(1);
    expect(scoreOmissions(report,[]).outcomes.unannotated).toBe(1);expect(scoreOmissions(report,[{caseId:'snapshot',strategy:'repository-context',factId:'fact',reviewer:'independent-rater',judgment:'missing'}]).outcomes.missing).toBe(1);
  });
  it('records consented task time without turning a fast wrong answer into benefit',()=>{
    const task={id:'task',consent:true as const,participant:'pseudonym',caseId:'case',condition:'source',group:'repo',startedAt:'2026-12-10T00:00:00Z',endedAt:'2026-12-10T00:01:00Z',setupMs:15000,correctness:'incorrect' as const,intervals:[{kind:'wait' as const,startedAt:'2026-12-10T00:00:10Z',endedAt:'2026-12-10T00:00:20Z'}]};
    expect(measureTasks([task])[0]!).toMatchObject({elapsedMs:60000,activeMs:50000,waitMs:10000,correctness:'incorrect'});expect(()=>measureTasks([{...task,consent:false as never}])).toThrow('consent');expect(()=>measureTasks([{...task,intervals:[...task.intervals,...task.intervals]}])).toThrow('overlap');
  });
  it('retains incomplete evidence under every fixed sensitivity policy',()=>{
    const counts={...emptyTrackingCounts(),addedSourceLines:10,attributionUnknownLines:10,reviewUnknownLines:10,coverageUnknownLines:10};const result=policySensitivity(counts,true);expect(result.results).toHaveLength(5);expect(result.results.every(score=>score.value===null&&score.lower===0&&score.upper===100)).toBe(true);expect(()=>policySensitivity({...counts,addedSourceLines:-1},true)).toThrow('counts');
  });
});
