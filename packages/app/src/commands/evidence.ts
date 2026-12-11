import type { Command } from 'commander';
import { analyzeChange, inspectRepository, evidenceContext, coverageEvidence, declaredRanges, packageTrackingEvidence, collectReviewComments, GitHubPullRequests, parsePullRequestUrl, readCoverageArtifact } from '@reviewdebt/analysis';
import type { ReviewComment } from '@reviewdebt/analysis';
import { writeArtifact } from './common.js';
const append=(value:string,previous:string[])=>[...previous,value];
export function registerEvidenceCommands(program:Command):void {
  program.command('evidence-create').description('Collect pinned source bindings and explicit coverage/review/AI records without editing JSON or executing repository code.')
    .option('--repo <path>','Git repository',process.cwd()).option('--ref <revision>','Current snapshot revision','HEAD').option('--base <revision>','Optional comparison base').option('--head <revision>','Comparison head','HEAD')
    .option('--repository-id <identity>','Explicit logical mapping').option('--coverage <path>','Local LCOV file').option('--coverage-root <path>','Trusted build prefix').option('--coverage-complete','Producer explicitly declares complete instrumentation scope')
    .option('--declare-ai <path:start:end>','Explicit author AI declaration; repeatable',append,[]).option('--review-range <path:start:end>','Explicit human attestation; repeatable',append,[]).option('--reviewer <identity>','Declared local reviewer identity').option('--author <identity>','Known author for self-review exclusion')
    .option('--github-pr <url>','Read current-head inline comments; requires a trusted repository allowlist').option('--max-review-pages <number>','Bounded review acquisition','20').option('--out <path>','Normalized source-bound envelope','reviewdebt-evidence.json')
    .action(async(options:{repo:string;ref:string;base?:string;head:string;repositoryId?:string;coverage?:string;coverageRoot?:string;coverageComplete?:boolean;declareAi:string[];reviewRange:string[];reviewer?:string;author?:string;githubPr?:string;maxReviewPages:string;out:string})=>{
      const analysis=options.base?await analyzeChange(options.repo,options.base,options.head,'','',{logicalRepository:options.repositoryId}):(await inspectRepository(options.repo,{ref:options.ref,logicalRepository:options.repositoryId})).view;
      const context=evidenceContext(analysis),artifacts=[];
      if(options.coverage)artifacts.push(coverageEvidence(context,await readCoverageArtifact(options.coverage),options.coverageComplete===true));
      if(options.declareAi.length)artifacts.push(declaredRanges(context,'attribution',options.declareAi));
      if(options.reviewRange.length){if(!options.reviewer)throw new Error('--reviewer is required for a local attestation.');if(options.githubPr)throw new Error('Choose one canonical review source per envelope.');artifacts.push(declaredRanges(context,'review',options.reviewRange,options.reviewer,options.author));}
      if(options.githubPr){const identity=parsePullRequestUrl(options.githubPr),allowed=JSON.parse(process.env.REVIEWDEBT_ALLOWED_GITHUB_REPOSITORIES??'[]');const api=new GitHubPullRequests({allowedRepositories:allowed,token:process.env.REVIEWDEBT_GITHUB_TOKEN});await api.info(options.githubPr);
        const collected=await collectReviewComments(context,{info:async()=>{const value=await api.json(`/repos/${identity.owner}/${identity.repository}/pulls/${identity.number}`)as{head:{sha:string};user:{login:string}};return{headRef:value.head.sha,author:value.user.login};},comments:async(page)=>await api.json(`/repos/${identity.owner}/${identity.repository}/pulls/${identity.number}/comments?per_page=100&page=${page}`)as ReviewComment[]},Number(options.maxReviewPages));artifacts.push(collected.artifact);}
      if(!artifacts.length)throw new Error('Select coverage, explicit declarations, attestations or platform comments; no evidence was invented.');
      const result=packageTrackingEvidence(context,artifacts,options.coverageRoot);console.log(await writeArtifact(options.out,JSON.stringify(result,null,2)+'\n'));
    });
}
