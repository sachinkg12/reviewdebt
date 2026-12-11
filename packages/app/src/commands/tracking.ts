import type { Command } from 'commander';
import { resolve } from 'node:path';
import { analyzeChange, FileStateStore, GitRepository, TrackingHistoryRepository, ReviewHistoryRepository, trackReviewDebt, trackingSource, renderReviewDebt, readTrackingEvidence, repositoryIdentity } from '@reviewdebt/analysis';
import { renderStandalone } from '../server.js';
import { repositoryOptions, projectOptions, writeArtifact } from './common.js';
import type { CommonOptions } from './common.js';

export function registerTrackingCommands(program: Command): void {
  repositoryOptions(program.command('debt').description('Score recorded review/coverage gaps on pinned Git source; no model or test execution.'))
    .option('--evidence <json>', 'Explicit revision/source-bound evidence envelope')
    .option('--coverage-root <path>', 'Trusted build source prefix to strip from LCOV SF records')
    .option('--review-weight <percent>', 'Review contribution; coverage receives the remainder', '50')
    .option('--status <state>', 'open, closed or merged', 'open')
    .option('--record', 'Record compact metrics in protected local history (opt in)')
    .option('--allow-diverged-head', 'Explicitly record a replaced scope head after a force push/rebase; old observations remain historical')
    .option('--template <path>', 'Write source bindings with NO asserted evidence')
    .option('--out <path>', 'Markdown report; JSON snapshot saved beside it', 'reviewdebt-debt.md')
    .option('--html <path>', 'Self-contained local analysis viewer')
    .action(async (options: CommonOptions & { evidence?: string; coverageRoot?: string; reviewWeight: string; status: string; record?: boolean; allowDivergedHead?:boolean; template?: string; out: string; html?: string }) => {
      if (!options.scope) throw new Error('--scope is required: use a stable repository PR/branch identity.');
      if (options.demo) throw new Error('debt requires real pinned Git source. Use tests for synthetic evidence.');
      const git = new GitRepository(options.repo), history = new TrackingHistoryRepository(new FileStateStore(resolve(options.repo, options.stateDir)));
      const identity = options.repositoryId ? repositoryIdentity(git.id, undefined, options.repositoryId) : await git.identity();
      const previous = options.record ? await history.get(identity.id) : undefined;
      const analysis = await analyzeChange(options.repo, options.base, options.head, options.title, options.description ?? '', projectOptions(options));
      const snapshot = trackReviewDebt(analysis, { scope: options.scope, evidence: options.evidence ? await readTrackingEvidence(options.evidence) : undefined, coverageSourceRoot: options.coverageRoot,
        state: options.status as 'open' | 'closed' | 'merged', policy: { id: 'recorded-evidence-gaps', version: 2, reviewWeight: Number(options.reviewWeight), coverageWeight: 100 - Number(options.reviewWeight) } });
      analysis.tracking = snapshot;
      if (options.template) await writeArtifact(options.template, JSON.stringify({ version: 1, repositoryId: snapshot.repositoryId, headRef: snapshot.headRef, artifacts: [],
        sourceBindings: [...trackingSource(analysis).files.values()].filter(file => file.sourceSha256).map(file => ({ path: file.path, sourceSha256: file.sourceSha256, complete: false, addedLines: file.added })),
        note: 'No attribution, review or coverage is asserted. See README.md for evidence creation; never infer complete evidence from this template.' }, null, 2) + '\n');
      if (options.record) {
        const scope = previous!.scopes.find(item => item.scope === options.scope), latest = scope?.entries.find(item => item.id === scope.latestId);
        if (latest && latest.headRef !== snapshot.headRef && !(await git.mergeBase(latest.headRef,snapshot.headRef).then(base=>base===latest.headRef).catch(()=>false))) {
          if(!options.allowDivergedHead)throw new Error('An older/diverged head cannot replace this scope. Inspect history, then use --allow-diverged-head explicitly for a force push/rebase.');
          snapshot.limitations.push('An explicitly replaced scope head was recorded. Prior observations remain historical; old line evidence was not transferred.');
        }
        await history.record(snapshot, previous!.generation);
        analysis.trackingTrend = await history.trend(snapshot.repositoryId, snapshot.scope);
      }
      await writeArtifact(options.out, renderReviewDebt(snapshot, undefined, analysis.trackingTrend));
      await writeArtifact(options.out + '.json', JSON.stringify(snapshot, null, 2) + '\n');
      if (options.record) await writeArtifact(options.out + '.history.json', JSON.stringify(await history.summary(identity.id), null, 2) + '\n');
      if (options.html) await writeArtifact(options.html, await renderStandalone(analysis));
      console.log(`${snapshot.score.value ?? `${snapshot.score.lower}–${snapshot.score.upper}`} (${snapshot.score.status}): ${resolve(options.out)}`);
    });
  program.command('findings-migrate').description('Preview/copy one explicitly mapped legacy finding scope without replacing decisions.')
    .requiredOption('--from-id <hash>','Old repository/source ID').requiredOption('--to-id <hash>','New logical repository ID').requiredOption('--scope <identity>','Exact finding scope').option('--repo <path>','Repository',process.cwd()).option('--state-dir <path>','Protected store','.reviewdebt-cache').option('--apply','Apply copy; original stays protected')
    .action(async(options:{fromId:string;toId:string;scope:string;repo:string;stateDir:string;apply?:boolean})=>{const history=new ReviewHistoryRepository(new FileStateStore(resolve(options.repo,options.stateDir))),source=await history.get(options.fromId,options.scope);if(!source)throw new Error('Legacy finding scope not found.');const result=await history.migrate(options.fromId,options.toId,options.scope,source.generation,options.apply);console.log(JSON.stringify({scope:result.source.scope,generation:result.source.generation,findings:result.source.findings.length,applied:result.applied,originalRetained:true},null,2));});
  program.command('debt-migrate').description('Inspect/copy explicitly mapped legacy tracking history; the original records stay protected.')
    .requiredOption('--from-id <hash>','Legacy repository/source ID').requiredOption('--to-id <hash>','Explicit logical destination ID').option('--repo <path>','Repository',process.cwd()).option('--state-dir <path>','Protected store','.reviewdebt-cache').option('--max-scopes <number>','Explicit active scope capacity','100').option('--apply','Apply the inspected conflict-free copy; default is read-only preview')
    .action(async(options:{fromId:string;toId:string;repo:string;stateDir:string;maxScopes:string;apply?:boolean})=>{const history=new TrackingHistoryRepository(new FileStateStore(resolve(options.repo,options.stateDir)),{scopes:Number(options.maxScopes),entriesPerScope:100}),plan=await history.previewMigration(options.fromId,options.toId);if(options.apply)await history.migrate(options.fromId,options.toId,plan.sourceGeneration,plan.targetGeneration);console.log(JSON.stringify({from:plan.from,to:plan.to,scopes:plan.scopes,conflicts:plan.conflicts,applied:options.apply===true,originalRetained:true},null,2));});
  program.command('debt-history').description('Export compact local observations and latest-open-scope totals.')
    .option('--repo <path>', 'Repository identity', process.cwd()).option('--state-dir <path>', 'Protected history directory', '.reviewdebt-cache')
    .option('--repository-id <identity>', 'Explicit local mapping').option('--archive <scope>', 'Archive an explicitly closed scope').option('--restore <key>', 'Restore a retained scope archive').option('--max-scopes <number>', 'Active scope capacity', '100').option('--out <path>', 'Summary JSON', 'reviewdebt-history.json')
    .action(async (options: { repo: string; stateDir: string; out: string; repositoryId?: string; archive?:string;restore?:string;maxScopes:string }) => {
      const history = new TrackingHistoryRepository(new FileStateStore(resolve(options.repo, options.stateDir)),{scopes:Number(options.maxScopes),entriesPerScope:100});
      const git = new GitRepository(options.repo), identity = options.repositoryId ? repositoryIdentity(git.id, undefined, options.repositoryId) : await git.identity();
      if(options.archive&&options.restore)throw new Error('Archive and restore are separate operations; inspect history between them.');
      const previous=await history.get(identity.id);if(options.archive)await history.archive(identity.id,options.archive,previous.generation);if(options.restore)await history.restore(identity.id,options.restore,previous.generation);
      await writeArtifact(options.out, JSON.stringify(await history.summary(identity.id), null, 2) + '\n'); console.log(resolve(options.out));
    });
}
