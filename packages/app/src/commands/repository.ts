import type { Command } from 'commander';
import { resolve } from 'node:path';
import { FileStateStore, RepositoryObservations, inspectRepository, inspectRepositoryHistory, readTrackingEvidence, renderRepositoryInspection, renderRepositoryHistory } from '@reviewdebt/analysis';
import { writeArtifact } from './common.js';
import { renderStandalone } from '../server.js';
interface Options {repo:string;ref:string;from?:string;to?:string;since?:string;until?:string;maxCommits:string;out:string;html?:string;evidence?:string;coverageRoot?:string;repositoryId?:string;record?:boolean;stateDir:string;maxSourceFiles:string;maxSourceBytes:string}
export function registerRepositoryCommands(program:Command):void {
  for(const kind of ['repo-inspect','repo-history'])program.command(kind).description(kind==='repo-inspect'?'Inspect current committed repository source; no PR, parent, token or model needed.':'Read bounded first-parent commit activity and current source; no PR needed.')
    .option('--repo <path>','Git repository',process.cwd()).option('--ref <revision>','Current revision','HEAD').option('--from <revision>','Exclusive history start').option('--to <revision>','History end').option('--since <date>','History start date').option('--until <date>','History end date').option('--max-commits <number>','Bounded history limit','200')
    .option('--repository-id <identity>','Explicit logical mapping for local checkouts').option('--evidence <json>','Revision/source-bound current evidence').option('--coverage-root <path>','Trusted LCOV build prefix')
    .option('--record','Record compact current-source observations locally').option('--state-dir <path>','Protected local observation store','.reviewdebt-cache').option('--out <path>','Markdown plus JSON output',`reviewdebt-${kind}.md`).option('--html <path>','Optional source-containing standalone viewer')
    .option('--max-source-files <number>','Source acquisition file limit','20000').option('--max-source-bytes <number>','Source acquisition byte limit','128000000')
    .action(async(options:Options)=>{
      const settings={ref:options.ref,logicalRepository:options.repositoryId,evidence:options.evidence?await readTrackingEvidence(options.evidence):undefined,coverageSourceRoot:options.coverageRoot,limits:{maxFiles:Number(options.maxSourceFiles),maxTotalBytes:Number(options.maxSourceBytes)}};
      const result=kind==='repo-inspect'?await inspectRepository(options.repo,settings):await inspectRepositoryHistory(options.repo,{...settings,from:options.from,to:options.to,maxCommits:Number(options.maxCommits),since:options.since,until:options.until});
      const snapshot='current'in result.report?result.report.current:result.report;
      if(options.record){const store=new RepositoryObservations(new FileStateStore(resolve(options.repo,options.stateDir))),previous=await store.get(snapshot.repository.id);await store.record(snapshot,`snapshot:${options.ref}`,previous.generation);await writeArtifact(options.out+'.history.json',JSON.stringify(await store.get(snapshot.repository.id),null,2)+'\n');}
      await writeArtifact(options.out,'current'in result.report?renderRepositoryHistory(result.report):renderRepositoryInspection(result.report));
      await writeArtifact(options.out+'.json',JSON.stringify(result.report,null,2)+'\n');
      if(options.html)await writeArtifact(options.html,await renderStandalone(result.view));
      console.log(`${resolve(options.out)} · ${snapshot.summary.files} current files · ${snapshot.meter.counts.currentSourceLines} current source lines · ${snapshot.meter.score.status}`);
    });
}
