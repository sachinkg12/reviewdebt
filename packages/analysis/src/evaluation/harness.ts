import { performance } from 'node:perf_hooks';
import { analyzeChange } from '../application/bootstrap.js';
import type { CreateProjectOptions } from '../application/bootstrap.js';
import type { ExplanationProvider } from '../explain.js';
import { runSemanticReview } from '../semantic-review.js';
import type { SemanticReviewOptions } from '../semantic-review.js';
import type { ChangeAnalysis, SemanticReviewRun } from '../types.js';
import { defaultReviewStrategies } from '../planning/strategies.js';
import type { ReviewStrategies } from '../planning/strategies.js';
import { digest } from '../domain/hash.js';
import { inspectRepository } from '../repository/inspect.js';
import { inspectRepositoryHistory } from '../repository/history.js';
import type { AnalysisTarget } from '../repository/types.js';
import { ConversationService } from '../conversation/service.js';
import { ConversationRepository } from '../conversation/storage.js';
import type { ConversationProvider, PrepareConversationInput, ConversationTurn } from '../conversation/types.js';
export type EvaluationTarget = {kind:'comparison';base:string;head:string}|{kind:'snapshot';ref:string}|{kind:'history';from?:string;to:string;maxCommits?:number};
export interface EvaluationCase {
  id: string; repo: string; base?: string; head?: string; target?:EvaluationTarget; title?: string; description?: string;
  selection?:string; split?:'development'|'calibration'|'held-out'; group?:string; replicate?:number; cacheCondition?:'cold'|'warm'|'unspecified';
  referenceFacts?:{id:string;statement:string}[]; question?:Omit<PrepareConversationInput,'limits'>;
  expectedStaticFindings?: { rule: string; path: string }[];
}
export interface ClaimRecord { id: string; kind: 'change' | 'effect' | 'answer'; statement: string; evidenceIds: string[] }
export interface EvaluationResult {
  caseId: string; strategy: string; baseRef: string; headRef: string; pipelineVersions?: Record<string, string>;
  staticAssertions: { expected: number; matched: number; missing: string[]; additional: string[] };
  elapsedMs: number; model?: SemanticReviewRun; claims: ClaimRecord[];
  target?:AnalysisTarget; acquisitionMs?:number; unit?:'comparison'|'current-source'|'historical-activity';
  question?:Pick<ConversationTurn,'status'|'answer'|'warnings'|'accounting'>;
  condition?:Pick<EvaluationCase,'selection'|'split'|'group'|'replicate'|'cacheCondition'>;
  referenceFacts?:EvaluationCase['referenceFacts'];
}
export interface ClaimAnnotation { claimId: string; judgment: 'supported' | 'unsupported' | 'uncertain'; reviewer: string; note?: string }
export interface EvaluationReport { version: 1; protocolVersion?:2; caseDigest?:string; configurationDigest?:string; execution: 'static-only' | 'provider-requests' | 'scripted'; results: EvaluationResult[]; failures?:{caseId:string;stage:'acquisition'|'condition';condition?:string;reason:string}[]; limitations: string[] }
export interface EvaluationTargetAdapter {kind:EvaluationTarget['kind'];analyze(item:EvaluationCase,target:EvaluationTarget,options?:CreateProjectOptions):Promise<ChangeAnalysis>}
export class EvaluationTargets {
  private readonly adapters=new Map<string,EvaluationTargetAdapter>();
  register(adapter:EvaluationTargetAdapter):this{if(this.adapters.has(adapter.kind))throw new Error('Duplicate evaluation target adapter.');this.adapters.set(adapter.kind,adapter);return this;}
  async analyze(item:EvaluationCase,target:EvaluationTarget,options?:CreateProjectOptions){const adapter=this.adapters.get(target.kind);if(!adapter)throw new Error('Unsupported evaluation target.');return adapter.analyze(item,target,options);}
}
export function evaluationTargets(){return new EvaluationTargets()
  .register({kind:'comparison',analyze:(item,target,options)=>{if(target.kind!=='comparison')throw new Error('Invalid comparison target.');return analyzeChange(item.repo,target.base,target.head,item.title,item.description,options);}})
  .register({kind:'snapshot',analyze:async(item,target,options)=>{if(target.kind!=='snapshot')throw new Error('Invalid snapshot target.');return(await inspectRepository(item.repo,{...options,ref:target.ref})).view;}})
  .register({kind:'history',analyze:async(item,target,options)=>{if(target.kind!=='history')throw new Error('Invalid history target.');return(await inspectRepositoryHistory(item.repo,{...options,from:target.from,to:target.to,maxCommits:target.maxCommits})).view;}});
}
export async function evaluateCases(cases: EvaluationCase[], options: {
  provider?: ExplanationProvider; strategies?: string[]; registry?: ReviewStrategies; review?: SemanticReviewOptions;
  project?: CreateProjectOptions; execution?: EvaluationReport['execution'];
  analyze?: (item: EvaluationCase) => Promise<ChangeAnalysis>;
  targets?:EvaluationTargets; conversationProvider?:ConversationProvider; conversationConsent?:boolean;
  conversationLimits?:PrepareConversationInput['limits'];
} = {}): Promise<EvaluationReport> {
  if (!Array.isArray(cases) || !cases.length || cases.length > 1000 || new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error('Evaluation requires 1–1000 cases with unique IDs.');
  const targetOf=(item:EvaluationCase):EvaluationTarget=>item.target??{kind:'comparison',base:item.base??'',head:item.head??''};
  for(const item of cases){const target=targetOf(item),refs=target.kind==='comparison'?[target.base,target.head]:target.kind==='snapshot'?[target.ref]:target.kind==='history'?[target.to]:[];
    if(!item.id||!item.repo||!refs.length||refs.some(ref=>typeof ref!=='string'||!ref))throw new Error('Every case requires id, repo and explicit target revisions (legacy base/head accepted).');
    if(item.referenceFacts&&(new Set(item.referenceFacts.map(f=>f.id)).size!==item.referenceFacts.length||item.referenceFacts.some(f=>!f.id||!f.statement)))throw new Error('Reference facts require unique IDs and statements.');
  }
  if(options.conversationProvider&&options.conversationConsent!==true)throw new Error('Explicit consent is required before evaluation sends selected source to a conversation provider.');
  const registry = options.registry ?? defaultReviewStrategies, names = options.strategies ?? ['diff-only', 'dependencies'];
  const selected = names.map((name) => registry.get(name)), results: EvaluationResult[] = [],failures:NonNullable<EvaluationReport['failures']>=[];
  if(!selected.length)throw new Error('At least one registered condition is required.');
  for (const item of cases) {
    const target=targetOf(item),acquisitionStart=performance.now();let analysis:ChangeAnalysis;
    try{analysis=await(options.analyze?.(item)??(options.targets??evaluationTargets()).analyze(item,target,options.project));}
    catch{failures.push({caseId:item.id,stage:'acquisition',reason:'Target acquisition failed; no model request was made for this case.'});continue;}
    const acquisitionMs=Math.round(performance.now()-acquisitionStart);
    const expected = new Set((item.expectedStaticFindings ?? []).map((f) => `${f.rule}:${f.path}`));
    const actual = new Set(analysis.contributions?.flatMap((c) => c.findings.flatMap((f) => f.paths.map((path) => `${f.rule}:${path}`))) ?? []);
    // Change-review strategies do not turn repository inventory into a fabricated diff.
    const conditions=target.kind==='comparison'?selected:[{id:'repository-context',prepare:(a:ChangeAnalysis)=>a,planner:selected[0]!.planner}];
    for (const strategy of conditions) {try{
      const start = performance.now(), prepared = strategy.prepare(analysis);
      if(target.kind!=='comparison'&&options.provider)throw new Error('Repository questions use the conversation provider contract, not the comparison report prompt.');
      const model = options.provider ? await runSemanticReview(prepared, options.provider, { ...options.review, planner: strategy.planner }) : undefined;
      let question:EvaluationResult['question'];
      if(item.question&&options.conversationProvider){
        const service=new ConversationService(new ConversationRepository(),()=>options.conversationProvider!),scope=`evaluation:${item.id}:${strategy.id}`;
        try{const thread=await service.create(prepared,scope,options.conversationProvider.id.split('/')[0]!),preview=await service.prepare(prepared,scope,thread.id,{...item.question,limits:options.conversationLimits});
          const result=await service.send(prepared,scope,preview.id,true),turn=result.turns.at(-1)!;question={status:turn.status,answer:turn.answer,warnings:turn.warnings,accounting:turn.accounting};
        }finally{service.cancelAll();}
      }
      const claims: ClaimRecord[] = [
        ...(model?.explanation?.changes ?? []).map((c) => ({ ...c, kind: 'change' as const })),
        ...(model?.explanation?.effects ?? []).map((c) => ({ statement: c.statement, evidenceIds: c.evidenceIds, kind: 'effect' as const })),
        ...(question?.answer?[{statement:question.answer.answer,evidenceIds:question.answer.citations.map(c=>c.sourceId),kind:'answer' as const}]:[]),
      ].map((claim) => ({ ...claim, id: digest({ case: item.id, strategy: strategy.id, ...claim }) }));
      results.push({ caseId: item.id, strategy: strategy.id, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, pipelineVersions: analysis.pipelineVersions,
        target:analysis.target??{kind:'comparison',baseRef:analysis.graph.baseRef,headRef:analysis.graph.headRef},acquisitionMs,unit:target.kind==='comparison'?'comparison':target.kind==='snapshot'?'current-source':'historical-activity',question,
        condition:{selection:item.selection,split:item.split,group:item.group??item.repo,replicate:item.replicate,cacheCondition:item.cacheCondition??'unspecified'},referenceFacts:item.referenceFacts,
        staticAssertions: { expected: expected.size, matched: [...expected].filter((key) => actual.has(key)).length, missing: [...expected].filter((key) => !actual.has(key)), additional: [...actual].filter((key) => !expected.has(key)) },
        elapsedMs: Math.round(performance.now() - start), model, claims });
    }catch(error){failures.push({caseId:item.id,stage:'condition',condition:strategy.id,reason:error instanceof Error?error.message.slice(0,300):'Condition failed.'});}
    }
  }
  return { version: 1,protocolVersion:2,caseDigest:digest(cases),configurationDigest:digest({strategies:names,review:options.review,provider:options.provider?.id,conversationProvider:options.conversationProvider?.id,conversationLimits:options.conversationLimits}),failures, execution: options.execution ?? (options.provider||options.conversationProvider ? 'provider-requests' : 'static-only'), results,
    limitations: ['Static assertions compare explicitly listed rule/path expectations; additional findings are not automatically false positives.',
      'Model claims are unjudged until independent annotations are supplied. Reference validity and scripted transport tests are not semantic accuracy.',
      'Comparisons require the same provider and budgets. Record actual usage, partial processing, and counter limitations alongside outcomes.',
      'A single run and convenience sample do not establish general performance, scientific validity, or developer adoption.'] };
}
export function scoreAnnotations(report: EvaluationReport, annotations: ClaimAnnotation[]) {
  const known = new Set(report.results.flatMap((r) => r.claims.map((c) => c.id)));
  const seen = new Set<string>();
  for (const annotation of annotations) {
    const key = `${annotation.reviewer}:${annotation.claimId}`;
    if (!known.has(annotation.claimId) || !annotation.reviewer || !['supported', 'unsupported', 'uncertain'].includes(annotation.judgment) || seen.has(key)) throw new Error('Annotations must name an existing claim, reviewer, valid judgment, and unique reviewer/claim pair.');
    seen.add(key);
  }
  const supported = annotations.filter((a) => a.judgment === 'supported').length, unsupported = annotations.filter((a) => a.judgment === 'unsupported').length;
  const groups=[...known].map(id=>annotations.filter(a=>a.claimId===id)),outcomes=groups.map(group=>!group.length?'unannotated':new Set(group.map(a=>a.judgment)).size>1?'disputed':group[0]!.judgment);
  return { claims: known.size, annotatedClaims: new Set(annotations.map((a) => a.claimId)).size, unannotatedClaims:outcomes.filter(value=>value==='unannotated').length, claimOutcomes:Object.fromEntries(['supported','unsupported','uncertain','disputed','unannotated'].map(value=>[value,outcomes.filter(item=>item===value).length])), judgments: annotations.length, supported, unsupported,
    uncertain: annotations.length - supported - unsupported, supportRateAmongDecisiveJudgments: supported + unsupported ? supported / (supported + unsupported) : null,
    denominator: supported + unsupported, interpretation: 'Fraction of decisive human judgments marked supported; uncertain judgments are excluded. This is not defect recall or an automatic truth assessment.' };
}
