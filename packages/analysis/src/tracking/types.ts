import type { ChangeAnalysis } from '../types.js';
export type EvidenceChannel = 'attribution' | 'review' | 'coverage';
export type EvidenceValue = 'ai' | 'human' | 'reviewed' | 'machine-reviewed' | 'covered' | 'uncovered';
export interface TrackingArtifact {
    sourceDigest?: string;
    references?: {kind:'platform-comment'|'workflow-run'|'declaration';id:string}[];
    format: string;
    headRef: string;
    producer: string;
    observedAt: string;
    files: unknown[];
    report?: string;
    author?: string;
    events?: unknown[];
}
export interface TrackingEvidence {
    version: 1;
    repositoryId: string;
    headRef: string;
    artifacts: TrackingArtifact[];
}
export interface ChangedTrackingFile {
    path: string;
    component: string;
    sourceSha256?: string;
    sourceLines: number;
    added: number[];
    deleted: number;
    complete: boolean;
    text?: string;
}
export interface EvidenceContext {
    analysis: Pick<ChangeAnalysis, 'repositoryId'> & { graph: Pick<ChangeAnalysis['graph'], 'headRef'> }; 
    files: Map<string, ChangedTrackingFile>;
    now: string;
    coverageSourceRoot?: string;
}
export interface EvidenceFile {
    path: string;
    complete: boolean;
    lines: Map<number, EvidenceValue>;
}
export interface EvidenceObservation {
    sourceDigest?: string;
    references?: {kind:'platform-comment'|'workflow-run'|'declaration';id:string}[];
    channel: EvidenceChannel;
    adapter: string;
    status: 'available' | 'partial' | 'invalid';
    producer: string;
    observedAt: string;
    digest: string;
    files: Map<string, EvidenceFile>;
    notes: string[];
    events?: {
        kind: string;
        actor: string;
        headRef: string;
    }[];
}
export interface TrackingEvidenceAdapter {
    id: string;
    channel: EvidenceChannel;
    collect(artifact: TrackingArtifact, context: EvidenceContext): EvidenceObservation;
}
export interface TrackingPolicy {
    id: string;
    version: number;
    reviewWeight: number;
    coverageWeight: number;
}
export interface TrackingCounts {
    addedSourceLines: number;
    deletedSourceLines: number;
    aiLines: number;
    humanAttributedLines: number;
    attributionUnknownLines: number;
    reviewEvidenceLines: number;
    noReviewEvidenceLines: number;
    reviewUnknownLines: number;
    machineOnlyReviewLines: number;
    aiWithoutReviewEvidenceLines: number;
    aiReviewUnknownLines: number;
    coveredChangedLines: number;
    uncoveredChangedLines: number;
    coverageUnknownLines: number;
    nonInstrumentedChangedLines: number;
    nonExecutableChangedLines: number;
    aiNoReviewAndUncoveredLines: number;
}
export interface TrackingFileResult {
    path: string;
    component: string;
    sourceSha256?: string;
    counts: TrackingCounts;
    ranges: {
        kind: 'ai' | 'no-review-evidence' | 'uncovered' | 'unknown-coverage' | 'unknown-instrumentation' | 'non-executable';
        startLine: number;
        endLine: number;
    }[];
    omittedRanges: number;
}
export interface TrackingScore {
    value: number | null;
    lower: number;
    upper: number;
    status: 'complete' | 'incomplete' | 'not-applicable';
    policy: TrackingPolicy;
    policyDigest: string;
    components: {
        id: string;
        numerator: number;
        denominator: number;
        unknown: number;
        lower: number;
        upper: number;
        weight: number;
    }[];
    note: string;
}
export interface ReviewDebtSnapshot {
    input?: TrackingEvidence;
    version: 1;
    sourcePolicy: {
        id: string;
        version: number;
    };
    id: string;
    repositoryId: string;
    repository: string;
    scope: string;
    baseRef: string;
    headRef: string;
    observedAt: string;
    state: 'open' | 'closed' | 'merged';
    sourceComplete: boolean;
    excludedFiles: number;
    counts: TrackingCounts;
    score: TrackingScore;
    files: TrackingFileResult[];
    evidence: Omit<EvidenceObservation, 'files'>[];
    limitations: string[];
}
export interface TrackingHistoryEntry {
    sourcePolicy: ReviewDebtSnapshot['sourcePolicy'];
    id: string;
    snapshotId: string;
    baseRef: string;
    headRef: string;
    observedAt: string;
    state: ReviewDebtSnapshot['state'];
    sourceComplete: boolean;
    counts: TrackingCounts;
    score: TrackingScore;
    evidenceDigests: string[];
    evidence: Pick<EvidenceObservation, 'channel' | 'adapter' | 'status' | 'producer' | 'observedAt' | 'digest' | 'sourceDigest'>[];
}
export interface TrackingScopeHistory {
    scope: string;
    firstObservedAt: string;
    latestId: string;
    state: ReviewDebtSnapshot['state'];
    entries: TrackingHistoryEntry[];
    omittedEntries: number;
}
export interface TrackingRepositoryHistory {
    version: 1;
    repositoryId: string;
    generation: number;
    scopes: TrackingScopeHistory[];
    archives?: { key: string; scope: string; archivedAt: string }[];
    migrations?: { from: string; generation: number; copiedAt: string }[];
}
export interface TrackingTrend {
    scope: string;
    firstObservedAt: string;
    ageSeconds: number;
    observations: number;
    omittedEntries: number;
    comparable: boolean;
    scoreDelta: number | null;
    previous?: TrackingHistoryEntry;
    latest: TrackingHistoryEntry;
}
