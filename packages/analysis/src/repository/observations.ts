import { createHash } from 'node:crypto';
import type { StateStore } from '../ports/storage.js';
import type { CurrentSourceCounts, RepositoryInspection } from './types.js';
import type { TrackingScore } from '../tracking/types.js';
import { scoreTracking } from '../tracking/score.js';
interface Observation { id:string;headRef:string;observedAt:string;scope:string;counts:CurrentSourceCounts;score:TrackingScore }
interface History {version:1;repositoryId:string;generation:number;entries:Observation[];omitted:number;firstObservedAt?:string}
const key=(repositoryId:string)=>createHash('sha256').update('repository-observations-v1:'+repositoryId).digest('hex');
function validate(value:History,repositoryId:string):void{
  try{
    if(value.version!==1||value.repositoryId!==repositoryId||!Number.isSafeInteger(value.generation)||value.generation<0||!Number.isSafeInteger(value.omitted)||value.omitted<0||!Array.isArray(value.entries)||new Set(value.entries.map(entry=>entry.id)).size!==value.entries.length||value.firstObservedAt&&!Number.isFinite(Date.parse(value.firstObservedAt)))throw new Error();
    for(const entry of value.entries){
      if(!/^[a-f0-9]{64}$/.test(entry.id)||!/^[a-f0-9]{40,64}$/.test(entry.headRef)||!entry.scope||entry.scope.length>500||!Number.isFinite(Date.parse(entry.observedAt)))throw new Error();
      scoreTracking({...entry.counts,addedSourceLines:entry.counts.currentSourceLines,deletedSourceLines:0},true,entry.score.policy);
      if(!['complete','incomplete','not-applicable'].includes(entry.score.status)||!Number.isFinite(entry.score.lower)||!Number.isFinite(entry.score.upper)||entry.score.lower<0||entry.score.upper>100||entry.score.lower>entry.score.upper||entry.score.value!==null&&(!Number.isFinite(entry.score.value)||entry.score.value<0||entry.score.value>100))throw new Error();
    }
  }catch{throw new Error('Repository observation history is invalid; it was not reset.');}
}
/** Same protected storage boundary, with current-source units distinct from change scopes. */
export class RepositoryObservations {
  constructor(private readonly store:StateStore,private readonly limit=500){if(!Number.isSafeInteger(limit)||limit<1||limit>10000)throw new Error('Invalid repository observation retention.');}
  async get(repositoryId:string):Promise<History>{const value=await this.store.get<History>('history',key(repositoryId));if(value)validate(value,repositoryId);return value??{version:1,repositoryId,generation:0,entries:[],omitted:0};}
  async record(report:Pick<RepositoryInspection,'repository'|'target'|'meter'|'observedAt'>,scope:string,generation:number){
    if(!this.store.update)throw new Error('Atomic storage required.');
    if(!scope||scope.length>500||/[\x00-\x1f]/.test(scope))throw new Error('Supply a bounded repository observation scope.');
    const previous=await this.get(report.repository.id);if(previous.generation!==generation)throw new Error('Repository history advanced. Reload.');
    const id=createHash('sha256').update(JSON.stringify({scope,ref:report.target.ref,counts:report.meter.counts,policy:report.meter.score.policyDigest,evidence:report.meter.evidence.map(item=>item.digest)})).digest('hex');
    const entry={id,headRef:report.target.ref,observedAt:report.observedAt,scope,counts:report.meter.counts,score:report.meter.score};
    return this.store.update<History>('history',key(report.repository.id),stored=>{
      const current=stored??{version:1 as const,repositoryId:report.repository.id,generation:0,entries:[],omitted:0};if(current.generation!==generation)throw new Error('Repository history advanced. Reload.');
      validate(current,report.repository.id);
      const latest=current.entries.filter(item=>item.scope===scope).at(-1);if(latest?.id===id)return current;
      if(latest&&Date.parse(latest.observedAt)>Date.parse(entry.observedAt))throw new Error('A late observation cannot replace newer repository history.');
      const entries=[...current.entries,entry],omitted=Math.max(0,entries.length-this.limit);
      const next={...current,generation:current.generation+1,entries:entries.slice(omitted),omitted:current.omitted+omitted,firstObservedAt:current.firstObservedAt??entry.observedAt};validate(next,report.repository.id);return next;
    });
  }
}
