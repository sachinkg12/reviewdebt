import type { ChangeGraph } from '@reviewdebt/graph';
import type { RepositoryIdentity } from '../domain/repository-identity.js';
import type { ChangeAnalysis } from '../types.js';
import type { ReviewDebtSnapshot, TrackingCounts, TrackingScore, TrackingEvidence } from '../tracking/types.js';
export type AnalysisTarget = { kind: 'comparison'; baseRef: string; headRef: string; pullRequest?: string }
  | { kind: 'snapshot'; ref: string; requestedRef: string }
  | { kind: 'history'; fromRef?: string; toRef: string; commits: string[]; policy: 'first-parent-v1'; complete: boolean; window?: {since?:string;until?:string;maxCommits:number} };
export type CurrentSourceCounts = Omit<TrackingCounts, 'addedSourceLines' | 'deletedSourceLines'> & { currentSourceLines: number };
export interface RepositoryMeter {
  unit: 'current-source-lines'; counts: CurrentSourceCounts; score: TrackingScore;
  files: { path: string; component: string; sourceSha256?: string; counts: CurrentSourceCounts; ranges: ReviewDebtSnapshot['files'][number]['ranges']; omittedRanges: number }[];
  input?: TrackingEvidence; evidence: ReviewDebtSnapshot['evidence'];
}
export interface RepositoryInspection {
  version: 1; id: string; target: Extract<AnalysisTarget, {kind:'snapshot'}>; repository: RepositoryIdentity;
  observedAt: string; sourcePolicy: {id:string;version:number;testRoots:string[]};
  acquisition: { eligible: number; loaded: number; bytes: number; omitted: {path:string;reason:string}[] };
  inventory: { path: string; role: 'source' | 'test' | 'other'; component: string; lines: number; sourceSha256: string; syntaxSupported: boolean }[];
  summary: { files: number; sourceFiles: number; testFiles: number; components: number; representedRelationships: number; unsupportedSyntaxFiles: number };
  graph: ChangeGraph; meter: RepositoryMeter;
  checks: { id: string; version?:string; status: 'complete' | 'partial' | 'not-applicable'; note: string }[];
  limitations: string[];
}
export interface RepositoryInspectionResult { report: RepositoryInspection; view: ChangeAnalysis }
export interface RepositoryCommit {
  ref: string; parentRef: string | null; committedAt: string; subject: string;
  boundary?: 'shallow';
  changes: {path:string;previousPath?:string;status:string;addedLines:number;deletedLines:number;isBinary:boolean}[];
  sourceAddedLines: number; sourceDeletedLines: number;
}
export interface RepositoryHistoryReport {
  version: 1; repository: RepositoryIdentity; target: Extract<AnalysisTarget,{kind:'history'}>; observedAt:string;
  commits: RepositoryCommit[]; activity: { observedCommits:number; sourceAddedLines:number; sourceDeletedLines:number; changedPaths:number };
  current: RepositoryInspection; limitations:string[];
}
