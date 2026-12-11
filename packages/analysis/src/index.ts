export { analyzeRepository, git, parseChanges, readComponentRules, resolveCommit } from './git.js';
export type { ReviewMetadata } from './git.js';
export { executeReview, localBrief, makeProvider, promptFor, providerStatus, validateExplanation } from './explain.js';
export type { ExplanationProvider, ProviderStatus, ReviewExecution } from './explain.js';
export type { Analysis, Explanation, ReviewEvidence, SemanticReviewRun } from './types.js';
export { runSemanticReview, reviewEvidence } from './semantic-review.js';
export type { SemanticReviewOptions } from './semantic-review.js';
export { renderSemanticReview } from './semantic-markdown.js';

export { analyzeChange, createProject } from './application/bootstrap.js';
export type { CreateProjectOptions } from './application/bootstrap.js';
export { ReviewProject } from './application/project.js';
export type { ProjectOptions } from './application/project.js';
export { GitRepository, defaultSourceLimits } from './adapters/git/repository.js';
export { FileStateStore } from './adapters/storage/files.js';
export { MemoryStateStore } from './adapters/storage/memory.js';
export { AnalysisPlugins } from './domain/plugins.js';
export type { AnalysisPlugin, AnalysisContribution, PluginInput, ReviewFinding, ContractOperation } from './domain/plugins.js';
export type { StateStore, RunCheckpoint } from './ports/storage.js';
export type { RepositorySource, SourceLimits, SnapshotResult } from './ports/repository.js';
export type { ReviewPlanner, ReviewScheduler, ExplanationValidator, ValidationIssue, TokenCounter, ModelInvocation } from './ports/review.js';
export { ModelBudget, byteTokenCounter } from './domain/budget.js';
export type { ReviewBudget, BudgetUsage, ModelPrices } from './domain/budget.js';
export { sourceCompatibilityPlugin } from './plugins/source.js';
export { openApiPlugin } from './plugins/openapi.js';
export { dependencyPlanner, reviewScheduler } from './planning/dependency.js';
export type { ChangeAnalysis } from './types.js';

export { defaultProviderRegistry, makeConfiguredProvider, ProviderRegistry, ProviderRequestError } from './adapters/providers/index.js';
export type { ProviderFactory, ProviderConfig } from './adapters/providers/index.js';

export { ReviewStrategies, defaultReviewStrategies, dependencyStrategy, diffOnlyStrategy } from './planning/strategies.js';
export type { ReviewStrategy } from './planning/strategies.js';
export { ExplanationValidators, criticalEvidenceValidator } from './validation/pipeline.js';
export { unitCacheKey } from './application/cache.js';
export type { SourcePolicy } from './ports/repository.js';

export { renderStaticReview, renderReviewOverview, escapeMarkdown } from './reporting.js';

export { evaluateCases, scoreAnnotations, EvaluationTargets, evaluationTargets } from './evaluation/harness.js';
export type { EvaluationCase, EvaluationReport, EvaluationResult, ClaimAnnotation, ClaimRecord } from './evaluation/harness.js';
export type { EvaluationTarget, EvaluationTargetAdapter } from './evaluation/harness.js';
export { scoreOmissions, measureTasks, policySensitivity } from './evaluation/measurements.js';
export type { OmissionAnnotation, TimedTask } from './evaluation/measurements.js';

export { collectFindings, findingIdentity, reviewAttention } from './domain/findings.js';
export type { Assertion, FindingRecord, FindingReview, FindingDisagreement, ReviewAttention } from './domain/findings.js';

export { ReviewHistoryRepository } from './history/repository.js';
export type { ReviewHistory, HistoricalFinding, FindingDisposition } from './history/repository.js';
export { attachReviewHistory } from './history/attach.js';

export { TokenCounters, defaultTokenCounters } from './adapters/providers/tokenizers.js';
export type { TokenCounterFactory } from './adapters/providers/tokenizers.js';

export { boundaryPlugin, createBoundaryPlugin, literalBoundaryExtractor } from './plugins/boundaries.js';
export type { BoundaryExtractor, BoundaryFact } from './plugins/boundaries.js';

export { graphqlPlugin, protobufPlugin, createSchemaPlugin } from './plugins/schemas.js';

export { behaviorPlugin, createBehaviorPlugin, behaviorRules } from './plugins/behavior.js';
export type { BehaviorRule } from './plugins/behavior.js';

export { ConversationService, validateConversationAnswer } from './conversation/service.js';
export { ConversationRepository, EncryptedConversationStore } from './conversation/storage.js';
export { defaultConversationProviders, ConversationProviders } from './conversation/providers.js';
export type { ConversationProviderFactory, ConversationTransport } from './conversation/providers.js';
export { defaultConversationPolicy, conversationBinding, conversationSourcePath, assertPath as assertConversationSourcePath } from './conversation/policy.js';
export { defaultConversationLimits } from './conversation/types.js';
export type { ConversationBinding, ContextMode, ContextAttachment, ConversationSource, ConversationCitation, ConversationAnswer, ConversationMessage, ConversationRequest, ConversationProvider, ConversationProviderStatus, ConversationLimits, ConversationTurn, ReviewConversation, PrepareConversationInput, ConversationPreview, ConversationProgress, ConversationSourceReader, ConversationPolicy } from './conversation/types.js';
export { GitHubPullRequests, GitHubPullRequestSource, parsePullRequestUrl } from './adapters/github/pull-request.js';
export type { GitHubConnection, PullRequestInfo, PullRequestIdentity } from './adapters/github/pull-request.js';

export { parseOwnership, reviewOwnership } from './domain/ownership.js';
export type { OwnershipPolicy, ReviewOwnership } from './domain/ownership.js';
export { projectReviewGraph, reviewWorkspaceOverview, reviewFindingPage, reviewOntology } from './presentation/workspace.js';
export type { ReviewViewQuery, ViewNode, ViewEdge } from './presentation/workspace.js';

export { EvidenceContextRetriever, defaultContextRetriever } from './conversation/retrieval.js';
export type { RetrievalCandidate, ContextRetrievalRule, RetrievedContext, ConversationContextRetriever } from './conversation/retrieval.js';

export { GitHubReviewReports, validateGitHubReportPolicy } from './adapters/github/reports.js';
export type { GitHubReportPolicy, GitHubReportReader, AcquiredReviewReport } from './adapters/github/reports.js';

export { ReviewGraphLayers, defaultReviewGraphLayers } from './presentation/workspace.js';
export type { ReviewGraphLayer } from './presentation/workspace.js';
export { RevisionMismatchError } from './ports/revision.js';

export { isSensitiveSourcePath, assertReviewRequestSharing, sourceSharingFromEnvironment } from './domain/source-policy.js';
export type { SourceSharingPolicy } from './domain/source-policy.js';

export { reviewFilePage } from './presentation/file-focus.js';

export { trackReviewDebt, scoreTracking, defaultTrackingPolicy, emptyTrackingCounts, sumTrackingCounts } from './tracking/score.js';
export { TrackingEvidenceAdapters, defaultTrackingAdapters, attributionRanges, reviewRanges, lcovCoverage, trackingEvidenceEnvelope } from './tracking/adapters.js';
export { TrackingHistoryRepository } from './tracking/history.js';
export { trackingSource, sourceHash, defaultTrackingSourcePolicy } from './tracking/source.js';
export type { ReviewDebtSnapshot, TrackingTrend, TrackingEvidence, TrackingArtifact, TrackingPolicy, TrackingEvidenceAdapter, EvidenceContext, EvidenceObservation, TrackingCounts, TrackingScore, TrackingRepositoryHistory } from './tracking/types.js';

export { renderReviewDebt } from './tracking/reporting.js';
export { readTrackingEvidence } from './tracking/input.js';

export type { TrackingSourcePolicy } from './tracking/source.js';

export { repositoryIdentity, repositoryRemote } from './domain/repository-identity.js';
export type { RepositoryIdentity } from './domain/repository-identity.js';

export { importTrackingReport } from './tracking/import.js';

export { inspectRepository } from './repository/inspect.js';
export { inspectRepositoryHistory } from './repository/history.js';
export type { InspectRepositoryOptions } from './repository/inspect.js';
export type { RepositoryHistoryOptions } from './repository/history.js';
export type { AnalysisTarget, RepositoryInspection, RepositoryHistoryReport, RepositoryMeter, CurrentSourceCounts, RepositoryCommit } from './repository/types.js';

export { RepositoryObservations } from './repository/observations.js';
export { renderRepositoryInspection, renderRepositoryHistory } from './repository/reporting.js';

export { evidenceContext, coverageEvidence, declaredRanges, collectReviewComments, packageTrackingEvidence, readCoverageArtifact } from './tracking/collectors.js';
export type { ReviewComment, ReviewCommentSource } from './tracking/collectors.js';
export { RepositoryAnalyzers, repositoryAnalyzers } from './repository/analyzers.js';
export type { RepositoryAnalyzer } from './repository/analyzers.js';
