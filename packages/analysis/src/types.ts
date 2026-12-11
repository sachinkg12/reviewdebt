import type { Report } from '@reviewdebt/core';
import type { ChangeGraph, ReviewPlan } from '@reviewdebt/graph';
export interface ChangeAnalysis {
  target?: import('./repository/types.js').AnalysisTarget;
  repositorySnapshot?: Pick<import('./repository/types.js').RepositoryInspection, 'meter' | 'summary' | 'checks' | 'acquisition'>;
  repositoryHistory?: Pick<import('./repository/types.js').RepositoryHistoryReport, 'target' | 'activity' | 'commits'>;
  tracking?: import('./tracking/types.js').ReviewDebtSnapshot;
  trackingTrend?: import('./tracking/types.js').TrackingTrend;
  id: string;
  title: string;
  description?: string;
  comparisonBaseRef?: string;
  revisionStatus?: { state: 'current' | 'unverified' | 'outdated'; message: string };
  repository: string;
  demo: boolean;
  graph: ChangeGraph;
  plan: ReviewPlan;
  files: { path: string; previousPath?: string; patch: string; before?: string; after?: string }[];
  warnings: string[];
  semanticReview?: SemanticReviewRun;
  importedReview?: { explanation: Explanation; note: string; origin?: { kind: 'manual' | 'github-workflow'; workflow?: string; runId?: number; artifactId?: number; headRef?: string; digest?: string } };
  contributions?: import('./domain/plugins.js').AnalysisContribution[];
  indexReuse?: import('./application/dependency-index.js').DependencyIndexStats & { parserFacts: number };
  sourceDigests?: Record<string, { before?: string; after?: string }>;
  repositoryId?: string;
  sourceContextId?: string;
  sourceClassification?: {version:2;testRoots:string[]};
  repositoryIdentity?: import('./domain/repository-identity.js').RepositoryIdentity;
  truncatedPaths?: string[];
  sourceCoverage?: { before: import('./ports/repository.js').SnapshotResult['coverage']; after: import('./ports/repository.js').SnapshotResult['coverage'] };
  findingReview?: import('./domain/findings.js').FindingReview;
  history?: import('./history/repository.js').ReviewHistory;
  attention?: import('./domain/findings.js').ReviewAttention;
  pipelineVersions?: Record<string, string>;
  ownership?: import('./domain/ownership.js').ReviewOwnership;
  validationEvidence?: { status: 'available' | 'unavailable'; headRef: string; checks: { name: string; status: string; conclusion: string | null; url?: string }[]; warnings: string[] };
}
/** Compatibility envelope for the original deterministic review-burden scanner. */
export interface Analysis extends ChangeAnalysis { report: Report }
export interface Explanation {
  provider: string;
  model?: string;
  summary: string;
  changes: { statement: string; evidenceIds: string[]; assertion?: import('./domain/findings.js').Assertion }[];
  questions: string[];
  unknowns: string[];
  intent?: { statement: string; basis: 'author-stated' | 'inferred'; evidenceIds: string[] };
  effects?: { statement: string; evidenceIds: string[]; assumption: string; validation: string; assertion?: import('./domain/findings.js').Assertion }[];
  usage?: { inputTokens: number; outputTokens: number };
}
export interface ReviewEvidence {
  id: string; label: string;
  contextual?: boolean;
  sources: { path: string; line: number; ref: string; detail: string; code?: string }[];
}
export interface SemanticReviewRun {
  status: 'complete' | 'partial' | 'unavailable';
  provider: string; baseRef: string; headRef: string;
  explanation?: Explanation;
  evidence: ReviewEvidence[];
  coverage: {
    planned: number; completed: number; pending: number; omittedPaths: string[];
    sourceRequests: number; synthesisRequests: number; cachedResults: number;
    budgetBytes: number; maxInputBytes: number; contextItemsOmitted: number;
  };
  results: { unitId: string; explanation: Explanation }[];
  units: { id: string; phase: 'file' | 'boundary' | 'synthesis'; paths: string[]; evidenceIds: string[]; inputBytes?: number; status: 'pending' | 'accepted' | 'failed' }[];
  failures: { unitId: string; reason: string }[];
  limitations: string[];
  accounting?: import('./domain/budget.js').BudgetUsage;
  validation?: import('./ports/review.js').ValidationIssue[];
  findingReview?: import('./domain/findings.js').FindingReview;
  staticFindings?: import('./domain/plugins.js').ReviewFinding[];
}
