import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { ChangeAnalysis } from '../types.js';
import type { EvidenceContext, TrackingArtifact, TrackingEvidence } from './types.js';
import { trackingSource } from './source.js';
import { defaultTrackingAdapters, normalizedTrackingEvidence } from './adapters.js';
import { sourceHash } from './source.js';
import { defaultTrackingSourcePolicy } from './source.js';

export interface ReviewComment { id:number;path:string;commit_id:string;line?:number|null;start_line?:number|null;side?:string;start_side?:string|null;user:{login:string;type?:string}|null }
export interface ReviewCommentSource {
  info():Promise<{headRef:string;author:string}>;
  comments(page:number):Promise<ReviewComment[]>;
}
export async function readCoverageArtifact(path:string):Promise<string> {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const stat=await handle.stat();if(!stat.isFile()||stat.size>2000000)throw new Error('Coverage must be a regular file under 2 MB.');const bytes=Buffer.alloc(2000001);let length=0;while(length<bytes.length){const part=await handle.read(bytes,length,bytes.length-length,null);if(!part.bytesRead)break;length+=part.bytesRead;}if(length>2000000)throw new Error('Coverage exceeded 2 MB.');return bytes.subarray(0,length).toString('utf8');}finally{await handle.close();}
}
export function evidenceContext(analysis:ChangeAnalysis,now=new Date().toISOString()):EvidenceContext {
  if(!analysis.repositorySnapshot)return{analysis,files:trackingSource(analysis).files,now};
  const meterPaths=new Set(analysis.repositorySnapshot.meter.files.map(file=>file.path)),components=new Map(analysis.graph.nodes.filter(node=>node.kind==='file'||node.kind==='test').map(node=>[node.path,node.component]));
  const files=new Map<string,import('./types.js').ChangedTrackingFile>();
  for(const row of analysis.files){if(row.after===undefined||!defaultTrackingSourcePolicy.include(row.path)||!meterPaths.has(row.path))continue;const lines=row.after?row.after.split('\n').length-(row.after.endsWith('\n')?1:0):0;files.set(row.path,{path:row.path,component:components.get(row.path)??'unknown',sourceSha256:sourceHash(row.after),sourceLines:lines,added:Array.from({length:lines},(_,index)=>index+1),deleted:0,complete:true,text:row.after});}
  return{analysis,files,now};
}
export function coverageEvidence(context:EvidenceContext,report:string,complete=false):TrackingArtifact {
  return{sourceDigest:createHash('sha256').update(report).digest('hex'),format:'lcov-v1',headRef:context.analysis.graph.headRef,producer:'Explicit local/CI LCOV artifact; execution identity is not authenticated by the file',observedAt:context.now,report,files:[...context.files.values()].filter(file=>file.sourceSha256).map(file=>({path:file.path,sourceSha256:file.sourceSha256,complete}))};
}
export function declaredRanges(context:EvidenceContext,channel:'attribution'|'review',ranges:string[],actor?:string,author?:string):TrackingArtifact {
  if(ranges.length>20000)throw new Error('Too many explicit ranges.');
  const rows=new Map<string,{path:string;sourceSha256:string;complete:boolean;ranges:unknown[]}>();
  for(const value of ranges){const match=/^(.+):(\d+):(\d+)$/.exec(value);if(!match)throw new Error('Use repository-path:start-line:end-line.');const path=match[1]!,source=context.files.get(path);if(!source?.sourceSha256)throw new Error('Declared range must belong to eligible pinned source.');const row=rows.get(path)??{path,sourceSha256:source.sourceSha256,complete:false,ranges:[]};
    row.ranges.push(channel==='attribution'?{startLine:Number(match[2]),endLine:Number(match[3]),origin:'ai',basis:'author-declared'}:{startLine:Number(match[2]),endLine:Number(match[3]),reviewer:actor,actor:'human',basis:'range-attestation'});rows.set(path,row);
  }
  return{format:channel==='attribution'?'attribution-ranges-v1':'review-ranges-v1',headRef:context.analysis.graph.headRef,producer:channel==='attribution'?'Explicit author AI declaration (not automatic detection)':'Explicit local human range attestation (identity not authenticated)',observedAt:context.now,author,files:[...rows.values()]};
}
/** Current-head platform comment evidence; approvals never expand into line credits. */
export async function collectReviewComments(context:EvidenceContext,source:ReviewCommentSource,maxPages=20):Promise<{artifact:TrackingArtifact;complete:boolean;pages:number;observedComments:number}> {
  if(!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>100)throw new Error('Invalid review page limit.');
  const info=await source.info();if(info.headRef!==context.analysis.graph.headRef||typeof info.author!=='string'||!info.author)throw new Error('Current review head/author could not be verified.');
  const rows=new Map([...context.files.values()].filter(file=>file.sourceSha256).map(file=>[file.path,{path:file.path,sourceSha256:file.sourceSha256,complete:false,ranges:[] as unknown[]}]));
  let complete=false,pages=0,observedComments=0;const seen=new Set<number>(),references:{kind:'platform-comment';id:string}[]=[];
  for(let page=1;page<=maxPages;page++){
    const comments=await source.comments(page);pages++;if(!Array.isArray(comments)||comments.length>100)throw new Error('Invalid review-comment page.');
    for(const comment of comments){if(!Number.isSafeInteger(comment.id)||seen.has(comment.id))continue;seen.add(comment.id);observedComments++;
      const row=rows.get(comment.path);if(!row||comment.commit_id!==info.headRef||comment.side!=='RIGHT'||comment.line==null||!comment.user||typeof comment.user.login!=='string')continue;
      if(comment.start_line!==undefined&&comment.start_line!==null&&comment.start_side!=='RIGHT')continue;
      references.push({kind:'platform-comment',id:String(comment.id)});
      row.ranges.push({startLine:comment.start_line??comment.line,endLine:comment.line,reviewer:comment.user.login,actor:comment.user.type==='User'?'human':'bot',basis:'line-comment'});
    }
    if(comments.length<100){complete=true;break;}
  }
  const refreshed=await source.info();if(refreshed.headRef!==info.headRef||refreshed.author!==info.author)throw new Error('PR changed during review collection; records were not credited.');
  for(const row of rows.values())row.complete=complete;
  return{artifact:{references,format:'review-ranges-v1',headRef:info.headRef,producer:`Platform current-head inline comments (${complete?'exhaustive pages':'bounded partial collection'}); not proof of reading`,observedAt:context.now,author:info.author,files:[...rows.values()]},complete,pages,observedComments};
}
export function packageTrackingEvidence(context:EvidenceContext,artifacts:TrackingArtifact[],coverageSourceRoot?:string):TrackingEvidence {
  const input={version:1 as const,repositoryId:context.analysis.repositoryId!,headRef:context.analysis.graph.headRef,artifacts};
  const observations=defaultTrackingAdapters.collect(input,{...context,coverageSourceRoot});
  if(observations.some(item=>item.status==='invalid'))throw new Error('Collected input was rejected: '+observations.filter(item=>item.status==='invalid').flatMap(item=>item.notes).join(' '));
  const normalized=normalizedTrackingEvidence(context,observations);if(!normalized)throw new Error('Normalized evidence exceeds its export limit.');return normalized;
}
