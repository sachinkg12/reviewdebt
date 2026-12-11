import { indexSources } from '../application/source-index.js';
import { sourceConfiguration } from '../domain/source-configuration.js';
import { createHash } from 'node:crypto';
import { analyzeGraph, isProductionSourcePath, isTestSourcePath, planReview } from '@reviewdebt/graph';
import { createProject, type CreateProjectOptions } from '../application/bootstrap.js';
import { repositoryIdentity } from '../domain/repository-identity.js';
import { defaultTrackingAdapters, normalizedTrackingEvidence } from '../tracking/adapters.js';
import { measureEvidencePopulation, scoreTracking } from '../tracking/score.js';
import { defaultTrackingSourcePolicy, sourceHash } from '../tracking/source.js';
import type { ChangedTrackingFile, TrackingCounts } from '../tracking/types.js';
import type { CurrentSourceCounts, RepositoryInspectionResult, RepositoryInspection } from './types.js';
import type { ChangeAnalysis } from '../types.js';
import { repositoryAnalyzers, type RepositoryAnalyzers } from './analyzers.js';
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const currentSourceCounts = ({addedSourceLines,deletedSourceLines:_deleted,...counts}:TrackingCounts):CurrentSourceCounts => ({...counts,currentSourceLines:addedSourceLines});
export interface InspectRepositoryOptions extends CreateProjectOptions { ref?:string; evidence?:unknown; coverageSourceRoot?:string; now?:string; analyzers?:RepositoryAnalyzers }
/** A real one-revision analysis. No parent, synthetic base, PR metadata or execution required. */
export async function inspectRepository(repo:string, options:InspectRepositoryOptions={}):Promise<RepositoryInspectionResult> {
  const project = createProject(repo,options), source=project.options.source, requestedRef=options.ref??'HEAD', ref=await source.resolve(requestedRef);
  const identity=options.logicalRepository?repositoryIdentity(source.id,undefined,options.logicalRepository):await source.identity?.()??repositoryIdentity(source.id);
  const loaded=await source.snapshot(ref,new Set(),{limits:options.limits,store:options.store}), snapshot=loaded.snapshot;
  const configuration=await sourceConfiguration(source,ref);
  const parsers=project.options.parsers??[];
  // The graph renderer receives equal pinned snapshots with no change set. This
  // is a stable inventory projection, never a diff against an empty repository.
  const index=await indexSources([snapshot],parsers,options.store);
  const graph=analyzeGraph(snapshot,snapshot,[],{includeAll:true,comparisonAnalysis:false,sourceFacts:index.facts,components:options.components??configuration.components,testRoots:configuration.testRoots,parsers,importResolvers:project.options.importResolvers});
  for(const node of graph.nodes)delete node.before;
  const components=new Map(graph.nodes.filter(node=>node.kind==='file'||node.kind==='test').map(node=>[node.path,node.component]));
  const files=new Map<string,ChangedTrackingFile>(), inventory:RepositoryInspection['inventory']=[];
  let positions=0;
  for(const file of snapshot.files){
    const lineCount=file.content?file.content.replace(/\r\n/g,'\n').split('\n').length-(file.content.endsWith('\n')?1:0):0;
    const role=isTestSourcePath(file.path,configuration.testRoots)?'test':isProductionSourcePath(file.path,configuration.testRoots)?'source':'other';
    const component=components.get(file.path)??'unknown',digest=sourceHash(file.content);
    inventory.push({path:file.path,role,component,lines:lineCount,sourceSha256:digest,syntaxSupported:parsers.some(parser=>parser.supports(file.path))});
    if(!defaultTrackingSourcePolicy.include(file.path)||isTestSourcePath(file.path,configuration.testRoots))continue;
    positions+=lineCount;if(positions>1000000)throw new Error('Repository meter exceeds one million eligible source positions; narrow the trusted source scope. No partial denominator was scored.');
    files.set(file.path,{path:file.path,component,sourceSha256:digest,sourceLines:lineCount,added:Array.from({length:lineCount},(_,index)=>index+1),deleted:0,complete:true,text:file.content});
  }
  const observedAt=new Date(options.now??Date.now()).toISOString(),context={analysis:{repositoryId:identity.id,graph:{headRef:ref}},files,now:observedAt,coverageSourceRoot:options.coverageSourceRoot};
  const observations=defaultTrackingAdapters.collect(options.evidence,context),measured=measureEvidencePopulation(context,observations);
  const complete=!loaded.coverage.omitted.some(item=>defaultTrackingSourcePolicy.include(item.path)&&!isTestSourcePath(item.path,configuration.testRoots));
  const score=scoreTracking(measured.counts,complete,{id:'repository-recorded-evidence-gaps',version:2,reviewWeight:50,coverageWeight:50});
  score.components=score.components.map(component=>({...component,id:component.id.replace('changed-line','current-line')}));
  score.note=score.note.replaceAll('added','current').replace('deleted-only/no-current-source changes','empty current-source targets');
  score.policyDigest=hash({policy:score.policy,target:'snapshot',sourcePolicy:defaultTrackingSourcePolicy.version,testRoots:configuration.testRoots});
  const target={kind:'snapshot' as const,ref,requestedRef};
  const meter={unit:'current-source-lines' as const,counts:currentSourceCounts(measured.counts),score,files:measured.files.map(file=>({...file,counts:currentSourceCounts(file.counts)})),input:normalizedTrackingEvidence(context,observations),evidence:observations.map(({files:_files,...item})=>item)};
  const report:RepositoryInspection={version:1,id:hash({repository:identity.id,target,source:snapshot.files.map(file=>loaded.digests[file.path]),policy:score.policyDigest}).slice(0,24),target,repository:identity,observedAt,sourcePolicy:{id:defaultTrackingSourcePolicy.id,version:defaultTrackingSourcePolicy.version,testRoots:configuration.testRoots},
    acquisition:{eligible:loaded.coverage.eligible,loaded:loaded.coverage.loaded,bytes:loaded.coverage.bytes,omitted:loaded.coverage.omitted},inventory,graph,meter,
    summary:{files:inventory.length,sourceFiles:inventory.filter(file=>file.role==='source').length,testFiles:inventory.filter(file=>file.role==='test').length,components:graph.metrics.changedComponents||graph.nodes.filter(node=>node.kind==='component').length,representedRelationships:graph.edges.filter(edge=>!['contains','declares'].includes(edge.relation)).length,unsupportedSyntaxFiles:inventory.filter(file=>file.role==='source'&&!file.syntaxSupported).length},
    checks:[],
    limitations:['Current source is not newly added source or a record of never-reviewed code.','Coverage and review are supplied evidence; absence of historical records remains unknown.','Only supported static syntax is represented; runtime and external consumers remain unknown.',...(!complete?['Source acquisition is partial; no complete meter result is claimed.']:[])]};
  report.checks=await(options.analyzers??repositoryAnalyzers()).analyze(report);
  const view:ChangeAnalysis={id:report.id,title:`Repository at ${ref.slice(0,12)}`,description:'Pinned repository inventory and available evidence; no pull request or author change intent supplied.',demo:false,repository:identity.name,repositoryId:identity.id,repositoryIdentity:identity,sourceContextId:source.id,sourceClassification:{version:2,testRoots:configuration.testRoots},target,
    graph,files:snapshot.files.map(file=>({path:file.path,after:file.content,patch:''})),warnings:report.limitations,contributions:[],sourceDigests:Object.fromEntries(snapshot.files.map(file=>[file.path,{after:sourceHash(file.content)}])),
    sourceCoverage:{before:{eligible:0,loaded:0,bytes:0,cachedBlobs:0,omitted:[]},after:loaded.coverage},plan:{budgetBytes:24000,units:[],changedPaths:[],omittedPaths:loaded.coverage.omitted.map(item=>item.path),crossComponentEdges:0,representedBoundaryEdges:0,totalInputBytes:0,maxInputBytes:0,limitations:['Repository snapshot: change-review planning is not applicable.']},
    repositorySnapshot:{meter,summary:report.summary,checks:report.checks,acquisition:report.acquisition}};
  // Keep a normal source plan for the shared selection/chat mechanisms without
  // representing the inventory as new changes. Source-only questions use retrieval.
  view.plan= {...view.plan, ...planReview(graph,view.files), changedPaths:[]};
  return {report,view};
}
