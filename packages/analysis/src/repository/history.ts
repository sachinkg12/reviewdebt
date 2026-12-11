import { git, GitRepository } from '../adapters/git/repository.js';
import { digest } from '../domain/hash.js';
import { isProductionSourcePath } from '@reviewdebt/graph';
import { parseChanges } from '../adapters/git/changes.js';
import { defaultTrackingSourcePolicy } from '../tracking/source.js';
import { isSensitiveSourcePath } from '../domain/source-policy.js';
import { inspectRepository, type InspectRepositoryOptions } from './inspect.js';
import type { RepositoryCommit, RepositoryHistoryReport } from './types.js';
export interface RepositoryHistoryOptions extends InspectRepositoryOptions { from?:string; to?:string; maxCommits?:number; since?:string; until?:string }
/** Bounded first-parent activity. Historical churn is never labeled outstanding debt. */
export async function inspectRepositoryHistory(repo:string,options:RepositoryHistoryOptions={}):Promise<{report:RepositoryHistoryReport;view:import('../types.js').ChangeAnalysis}> {
  const max=options.maxCommits??200;if(!Number.isSafeInteger(max)||max<1||max>2000)throw new Error('History limit must be 1–2000 commits.');
  const source=new GitRepository(repo),to=await source.resolve(options.to??options.ref??'HEAD'),from=options.from?await source.resolve(options.from):undefined;
  if(from&&await source.mergeBase(from,to)!==from)throw new Error('History start must be an ancestor of its end.');
  const dates:string[]=[];for(const [flag,date]of [['--since',options.since],['--until',options.until]] as const)if(date){if(!Number.isFinite(Date.parse(date)))throw new Error('Invalid history date.');dates.push(`${flag}=${new Date(date).toISOString()}`);}
  const refs=(await git(repo,['rev-list','--first-parent','--reverse',`--max-count=${max+1}`,...dates,from?`${from}..${to}`:to])).trim().split('\n').filter(Boolean),selected=refs.slice(-max),commits:RepositoryCommit[]=[];
  let shallowBoundary=false;
  const current=await inspectRepository(repo,{...options,ref:to});
  for(const ref of selected){
    const metadata=(await git(repo,['show','-s','--format=%P%x00%cI%x00%s',ref])).trimEnd().split('\0');
    // The pretty formatter suppresses parents at a shallow boundary. Inspect the
    // commit header so a truncated clone is never reported as a true root.
    const raw=await git(repo,['cat-file','-p',ref]),parent=/^parent ([a-f0-9]{40,64})$/m.exec(raw.split('\n\n')[0]!)?.[1]??null;
    let boundary=false;if(parent)try{await git(repo,['cat-file','-e',`${parent}^{commit}`]);}catch{boundary=true;shallowBoundary=true;}
    let changes:RepositoryCommit['changes'];
    if(boundary)changes=[];
    else if(parent)changes=await source.changes(parent,ref);
    else {const [status,stats]=await Promise.all([git(repo,['diff-tree','--root','--no-commit-id','-r','--name-status','-z',ref]),git(repo,['diff-tree','--root','--no-commit-id','-r','--numstat','-z',ref])]);changes=parseChanges(status,stats);}
    changes=changes.filter(file=>!isSensitiveSourcePath(file.path));
    const eligible=changes.filter(file=>isProductionSourcePath(file.path,current.report.sourcePolicy.testRoots)&&defaultTrackingSourcePolicy.include(file.path)&&!file.isBinary);
    commits.push({ref,parentRef:parent,...(boundary?{boundary:'shallow' as const}:{}),committedAt:metadata[1]!,subject:(metadata[2]??'').slice(0,500),changes,sourceAddedLines:eligible.reduce((sum,file)=>sum+file.addedLines,0),sourceDeletedLines:eligible.reduce((sum,file)=>sum+file.deletedLines,0)});
  }
  const complete=refs.length<=max&&!shallowBoundary;
  const target={kind:'history' as const,fromRef:from,toRef:to,commits:selected,policy:'first-parent-v1' as const,complete,window:{since:options.since?new Date(options.since).toISOString():undefined,until:options.until?new Date(options.until).toISOString():undefined,maxCommits:max}};
  const report:RepositoryHistoryReport={version:1,repository:current.report.repository,target,observedAt:new Date().toISOString(),commits,activity:{observedCommits:commits.length,sourceAddedLines:commits.reduce((sum,c)=>sum+c.sourceAddedLines,0),sourceDeletedLines:commits.reduce((sum,c)=>sum+c.sourceDeletedLines,0),changedPaths:new Set(commits.flatMap(c=>c.changes.map(file=>file.path))).size},current:current.report,
    limitations:['First-parent activity counts repeated edits as work; it is not the current review backlog.','Direct commits need no PR. Old review/AI provenance is unknown unless recorded.',...(shallowBoundary?['A shallow boundary has an unavailable parent; its churn was not counted and the history is incomplete.']:[]),...(refs.length>max?['History was limited; this is the latest bounded subset, not the complete requested window.']:[])]};
  current.view.id=digest({snapshot:current.view.id,target}).slice(0,24);current.view.target=target;current.view.title=`Repository history · ${commits.length} observed commits`;current.view.warnings.push(...report.limitations);current.view.repositoryHistory={target,activity:report.activity,commits};
  return{report,view:current.view};
}
