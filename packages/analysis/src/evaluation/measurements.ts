import type { EvaluationReport } from './harness.js';
import type { TrackingCounts } from '../tracking/types.js';
import { scoreTracking } from '../tracking/score.js';
export interface OmissionAnnotation {caseId:string;strategy:string;factId:string;reviewer:string;judgment:'present'|'missing'|'uncertain';note?:string}
/** Reference facts are specified by the operator, not generated from the answer being scored. */
export function scoreOmissions(report:EvaluationReport,annotations:OmissionAnnotation[]){
  const facts=report.results.flatMap(result=>(result.referenceFacts??[]).map(fact=>({key:JSON.stringify([result.caseId,result.strategy,fact.id]),...fact}))),keys=new Set(facts.map(f=>f.key)),seen=new Set<string>();
  for(const a of annotations){const key=JSON.stringify([a.caseId,a.strategy,a.factId]),judgment=JSON.stringify([key,a.reviewer]);if(!keys.has(key)||!a.reviewer||!['present','missing','uncertain'].includes(a.judgment)||seen.has(judgment))throw new Error('Omission annotations require a known case/condition/reference fact and one valid judgment per reviewer.');seen.add(judgment);}
  const outcomes=facts.map(fact=>{const values=annotations.filter(a=>JSON.stringify([a.caseId,a.strategy,a.factId])===fact.key).map(a=>a.judgment);return!values.length?'unannotated':new Set(values).size>1?'disputed':values[0]!;});
  return{referenceFacts:facts.length,outcomes:Object.fromEntries(['present','missing','uncertain','disputed','unannotated'].map(value=>[value,outcomes.filter(item=>item===value).length])),note:'Condition/reference-fact outcomes; repeated conditions and raters are not independent repository samples. No automatic semantic truth or exhaustive defect recall is inferred.'};
}
export interface TimedTask {
  id:string;consent:true;participant:string;caseId:string;condition:string;group:string;
  startedAt:string;endedAt:string;setupMs:number;intervals:{kind:'pause'|'wait';startedAt:string;endedAt:string}[];
  correctness:'correct'|'incorrect'|'partial'|'unjudged';
}
/** Explicit operator-imported timing only. Nothing monitors browsing or sends telemetry. */
export function measureTasks(tasks:TimedTask[]){
  const ids=new Set<string>();
  return tasks.map(task=>{
    const start=Date.parse(task.startedAt),end=Date.parse(task.endedAt);
    if(task.consent!==true||!task.id||ids.has(task.id)||![task.participant,task.caseId,task.condition,task.group].every(value=>typeof value==='string'&&!!value)||!Number.isFinite(start)||!Number.isFinite(end)||end<start||!Number.isFinite(task.setupMs)||task.setupMs<0||!['correct','incorrect','partial','unjudged'].includes(task.correctness)||!Array.isArray(task.intervals))throw new Error('Timing requires explicit consent, unique task identity, grouping, valid times and correctness state.');ids.add(task.id);
    const intervals=task.intervals.map(item=>({...item,start:Date.parse(item.startedAt),end:Date.parse(item.endedAt)})).sort((a,b)=>a.start-b.start);let last=start;
    for(const item of intervals){if(!['pause','wait'].includes(item.kind)||!Number.isFinite(item.start)||!Number.isFinite(item.end)||item.start<last||item.end<item.start||item.end>end)throw new Error('Pause/wait intervals must be bounded by the task and must not overlap.');last=item.end;}
    const sum=(kind:string)=>intervals.filter(item=>item.kind===kind).reduce((total,item)=>total+item.end-item.start,0),pausedMs=sum('pause'),waitMs=sum('wait');
    return{...task,elapsedMs:end-start,pausedMs,waitMs,activeMs:end-start-pausedMs-waitMs,note:'Setup is recorded separately. Active time excludes explicit pauses/waits; no review cost or successful outcome is inferred from speed.'};
  });
}
/** Fixed alternatives, with no fitting or selection based on held-out outcomes. */
export function policySensitivity(counts:TrackingCounts,complete:boolean,weights:number[]=[0,25,50,75,100],target:'comparison'|'snapshot'='comparison'){
  if(!weights.length||weights.length>101||new Set(weights).size!==weights.length)throw new Error('Supply unique prespecified review weights.');
  return{target,unit:target==='comparison'?'added-source-lines':'current-source-lines',counts,results:weights.map(reviewWeight=>scoreTracking(counts,complete,{id:target==='comparison'?'recorded-evidence-gaps':'repository-recorded-evidence-gaps',version:2,reviewWeight,coverageWeight:100-reviewWeight})),note:'Sensitivity to prespecified policy weights; this is not validation of priority, defect risk, time or money. Compare groups and target units separately.'};
}
