import { inspectRepository, RepositoryObservations, defaultTrackingSourcePolicy } from '@reviewdebt/analysis';
import type { ChangeAnalysis } from '@reviewdebt/analysis';
import type { ReviewWorkspace } from './workspace.js';
export async function repositoryTrackingView(workspace:ReviewWorkspace,value:ChangeAnalysis,data:Record<string,unknown>,offset:number,limit:number): Promise<unknown> {
  const scope=workspace.scopes.get(value.id)??`repository:snapshot:${value.graph.headRef}`,store=new RepositoryObservations(workspace.store);
  const previous=await store.get(value.repositoryId!);
  if(data.evidence!==undefined){
    const result=await inspectRepository(workspace.repo,{ref:value.graph.headRef,evidence:data.evidence});
    if(result.report.repository.id!==value.repositoryId)throw new Error('Repository mapping changed. Reload the current repository.');
    value.repositorySnapshot=result.view.repositorySnapshot;
  }
  const current=value.repositorySnapshot!;
  if(data.record===true)await store.record({repository:value.repositoryIdentity!,target:{kind:'snapshot',ref:value.graph.headRef,requestedRef:value.graph.headRef},meter:current.meter,observedAt:new Date().toISOString()},scope,previous.generation);
  const history=await store.get(value.repositoryId!),entries=history.entries.filter(item=>item.scope===scope),latest=entries.at(-1),prior=entries.at(-2),comparable=!!latest&&!!prior&&latest.score.policyDigest===prior.score.policyDigest;
  const files=current.meter.files.slice(offset,offset+limit);
  const {input:_input,...meter}=current.meter;
  return{activity:value.repositoryHistory?{...value.repositoryHistory,commits:value.repositoryHistory.commits.slice(-50).map(({changes,...commit})=>({...commit,changedFiles:changes.length})),displayed:Math.min(50,value.repositoryHistory.commits.length)}:undefined,snapshot:{...meter,population:'current',id:value.id,scope,headRef:value.graph.headRef,observedAt:new Date().toISOString(),sourcePolicy:{id:defaultTrackingSourcePolicy.id,version:defaultTrackingSourcePolicy.version},sourceComplete:current.acquisition.omitted.length===0,files:files.map(file=>({...file,ranges:file.ranges.slice(0,20),omittedRanges:file.omittedRanges+Math.max(0,file.ranges.length-20)})),limitations:value.warnings},
    page:{offset,displayed:files.length,total:current.meter.files.length,next:offset+limit<current.meter.files.length?offset+limit:null},
    history:{openScopes:0,aggregate:latest?.counts??{},scopes:latest?[{scope,entries:entries.slice(-30),observations:entries.length,omittedEntries:history.omitted,hiddenEntries:Math.max(0,entries.length-30),ageSeconds:Math.max(0,Math.floor((Date.now()-Date.parse(history.firstObservedAt!))/1000)),comparable,scoreDelta:comparable&&latest.score.value!==null&&prior!.score.value!==null?latest.score.value-prior!.score.value:null}]:[]},
    template:{version:1,repositoryId:value.repositoryId,headRef:value.graph.headRef,artifacts:[],sourceBindings:files.map(file=>({path:file.path,sourceSha256:file.sourceSha256,complete:false})),note:'Displayed current-source page only; no attribution/review/coverage is asserted.'},
    note:'Current repository source, no PR required. Historical missing review remains unknown. Recording uses the configured local store (memory by default); files/history are paged. No model request or repository execution.'};
}
