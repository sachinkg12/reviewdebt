import type { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import { evaluateCases, scoreAnnotations, makeProvider, defaultConversationProviders, scoreOmissions, measureTasks, policySensitivity } from '@reviewdebt/analysis';
import type { EvaluationCase, EvaluationReport, ClaimAnnotation, OmissionAnnotation, TimedTask, ReviewDebtSnapshot } from '@reviewdebt/analysis';
import { modelOptions, repositoryOptions, executionOptions, projectOptions, writeArtifact } from './common.js';
import type { ModelOptions } from './common.js';
export function registerEvaluationCommands(program: Command): void {
  modelOptions(repositoryOptions(program.command('evaluate').description('Compare configured review strategies; model quality requires independent annotations.')))
    .requiredOption('--cases <path>', 'JSON array of repository/revision cases').option('--strategies <names>', 'Comma-separated registered strategies', 'diff-only,dependencies')
    .option('--provider <provider>', 'Explicitly enable real provider requests; absent means static-only').option('--out <path>', 'Evaluation JSON', 'reviewdebt-evaluation.json')
    .option('--chat-provider <provider>', 'Opt in to answering case questions with the existing conversation transport')
    .option('--consent-source-send', 'Confirm sending case question context to the explicitly selected chat provider')
    .action(async (options: ModelOptions & { cases: string; strategies: string; provider?: string; chatProvider?:string;consentSourceSend?:boolean }) => {
      if(options.chatProvider&&!options.consentSourceSend)throw new Error('--chat-provider requires --consent-source-send. Inspect the case files and configured destination first.');
      const cases = JSON.parse(await readFile(options.cases, 'utf8')) as EvaluationCase[];
      const provider = options.provider ? makeProvider(options.provider) : undefined;
      const report = await evaluateCases(cases, { provider, strategies: options.strategies.split(',').map((s) => s.trim()), project: projectOptions(options), review: executionOptions(options),conversationProvider:options.chatProvider?defaultConversationProviders.create(options.chatProvider):undefined,conversationConsent:options.consentSourceSend,conversationLimits:{inputBytes:Number(options.inputBytes),maxRequests:Number(options.maxRequests),outputTokens:Number(options.outputTokens),durationMs:Math.min(600000,Number(options.duration)*1000)} });
      console.log(await writeArtifact(options.out, JSON.stringify(report, null, 2) + '\n'));
    });
  program.command('score-evaluation').description('Score explicit human judgments; unannotated claims are not treated as correct.')
    .requiredOption('--report <path>', 'Evaluation JSON').requiredOption('--annotations <path>', 'Human claim annotations').option('--out <path>', 'Judgment summary JSON', 'reviewdebt-judgments.json')
    .action(async (options: { report: string; annotations: string; out: string }) => {
      const [report, annotations] = await Promise.all([readFile(options.report, 'utf8'), readFile(options.annotations, 'utf8')]);
      console.log(await writeArtifact(options.out, JSON.stringify(scoreAnnotations(JSON.parse(report) as EvaluationReport, JSON.parse(annotations) as ClaimAnnotation[]), null, 2) + '\n'));
    });
  program.command('measure-outcomes').description('Import explicit reference-fact judgments and consented task timing; no telemetry or inference of costs.')
    .requiredOption('--report <path>','Evaluation JSON').option('--omissions <path>','Independent reference-fact judgments').option('--tasks <path>','Explicit consented task timing JSON').option('--out <path>','Measured outcomes','reviewdebt-outcomes.json')
    .action(async(options:{report:string;omissions?:string;tasks?:string;out:string})=>{const report=JSON.parse(await readFile(options.report,'utf8'))as EvaluationReport;const omissions=options.omissions?scoreOmissions(report,JSON.parse(await readFile(options.omissions,'utf8'))as OmissionAnnotation[]):undefined,tasks=options.tasks?measureTasks(JSON.parse(await readFile(options.tasks,'utf8'))as TimedTask[]):undefined;if(!omissions&&!tasks)throw new Error('Choose an explicit judgments or tasks input.');console.log(await writeArtifact(options.out,JSON.stringify({version:1,caseDigest:report.caseDigest,omissions,tasks},null,2)+'\n'));});
  program.command('policy-sensitivity').description('Compare prespecified weights on a saved PR observation; does not fit or validate the policy.')
    .requiredOption('--snapshot <path>','PR meter JSON').option('--weights <percentages>','Prespecified review weights','0,25,50,75,100').option('--out <path>','Sensitivity JSON','reviewdebt-sensitivity.json')
    .action(async(options:{snapshot:string;weights:string;out:string})=>{const snapshot=JSON.parse(await readFile(options.snapshot,'utf8'))as ReviewDebtSnapshot;if(snapshot.version!==1||!snapshot.counts||!snapshot.sourceComplete)throw new Error('A compatible complete-source PR observation is required; evidence may still be unknown.');console.log(await writeArtifact(options.out,JSON.stringify(policySensitivity(snapshot.counts,snapshot.sourceComplete,options.weights.split(',').map(Number)),null,2)+'\n'));});
}
