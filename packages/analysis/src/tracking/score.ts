import { nonExecutableLines } from './executable.js';
import { createHash } from 'node:crypto';
import type { ChangeAnalysis } from '../types.js';
import type { ReviewDebtSnapshot, TrackingCounts, TrackingFileResult, TrackingPolicy, TrackingScore, EvidenceContext, EvidenceObservation } from './types.js';
import { trackingSource, defaultTrackingSourcePolicy, type TrackingSourcePolicy } from './source.js';
import { defaultTrackingAdapters, TrackingEvidenceAdapters, normalizedTrackingEvidence } from './adapters.js';
export const defaultTrackingPolicy: TrackingPolicy = { id: 'recorded-evidence-gaps', version: 2, reviewWeight: 50, coverageWeight: 50 };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const emptyTrackingCounts = (): TrackingCounts => ({ addedSourceLines: 0, deletedSourceLines: 0, aiLines: 0, humanAttributedLines: 0, attributionUnknownLines: 0, reviewEvidenceLines: 0, noReviewEvidenceLines: 0, reviewUnknownLines: 0, machineOnlyReviewLines: 0, aiWithoutReviewEvidenceLines: 0, aiReviewUnknownLines: 0, coveredChangedLines: 0, uncoveredChangedLines: 0, coverageUnknownLines: 0, nonInstrumentedChangedLines: 0, nonExecutableChangedLines: 0, aiNoReviewAndUncoveredLines: 0 });
export function sumTrackingCounts(values: TrackingCounts[]): TrackingCounts {
    const result = emptyTrackingCounts();
    for (const value of values)
        for (const key of Object.keys(result) as (keyof TrackingCounts)[])
            result[key] += value[key];
    return result;
}
function fraction(missing: number, known: number, unknown: number): [
    number,
    number
] { const total = known + unknown; return total ? [missing / total, (missing + unknown) / total] : [0, 0]; }
export function scoreTracking(counts: TrackingCounts, sourceComplete: boolean, policy: TrackingPolicy = defaultTrackingPolicy): TrackingScore {
    if(!counts||Object.keys(emptyTrackingCounts()).some(name=>!Number.isSafeInteger(counts[name as keyof TrackingCounts])||counts[name as keyof TrackingCounts]<0)||counts.aiLines+counts.humanAttributedLines+counts.attributionUnknownLines!==counts.addedSourceLines||counts.reviewEvidenceLines+counts.noReviewEvidenceLines+counts.reviewUnknownLines!==counts.addedSourceLines||counts.coveredChangedLines+counts.uncoveredChangedLines+counts.coverageUnknownLines+counts.nonInstrumentedChangedLines+counts.nonExecutableChangedLines!==counts.addedSourceLines)throw new Error('Tracking counts require nonnegative integer partitions of the same source population.');
    if (!policy.id || policy.id.length > 100 || !Number.isSafeInteger(policy.version) || policy.version < 1 || ![policy.reviewWeight, policy.coverageWeight].every(value => Number.isFinite(value) && value >= 0) || policy.reviewWeight + policy.coverageWeight !== 100)
        throw new Error('Tracking policy requires named/versioned nonnegative weights totaling 100.');
    const review = fraction(counts.noReviewEvidenceLines, counts.reviewEvidenceLines + counts.noReviewEvidenceLines, counts.reviewUnknownLines), coverage = fraction(counts.uncoveredChangedLines, counts.coveredChangedLines + counts.uncoveredChangedLines, counts.coverageUnknownLines + counts.nonInstrumentedChangedLines);
    const components = [{ id: 'recorded-review-gap', numerator: counts.noReviewEvidenceLines, denominator: counts.addedSourceLines, unknown: counts.reviewUnknownLines, lower: review[0], upper: review[1], weight: policy.reviewWeight }, { id: 'changed-line-coverage-gap', numerator: counts.uncoveredChangedLines, denominator: counts.coveredChangedLines + counts.uncoveredChangedLines, unknown: counts.coverageUnknownLines + counts.nonInstrumentedChangedLines, lower: coverage[0], upper: coverage[1], weight: policy.coverageWeight }];
    const applicable = counts.addedSourceLines > 0, known = sourceComplete && components.every(component => component.weight === 0 || component.unknown === 0);
    const lo = sourceComplete ? components.reduce((sum, c) => sum + c.lower * c.weight, 0) : 0, hi = sourceComplete ? components.reduce((sum, c) => sum + c.upper * c.weight, 0) : 100;
    return { value: applicable && known ? Math.round(lo) : null, lower: applicable ? (known ? Math.round(lo) : Math.floor(lo + 1e-9)) : 0, upper: applicable ? (known ? Math.round(hi) : Math.ceil(hi - 1e-9)) : 100, status: !sourceComplete ? 'incomplete' : !applicable ? 'not-applicable' : known ? 'complete' : 'incomplete', policy: { ...policy }, policyDigest: hash(policy), components, note: 'A configurable evidence-gap index, not measured review time, defect probability or merge approval. Unknown inputs are bounded, not scored as zero. AI attribution is a breakdown, not an extra penalty. Uninstrumented source stays uncertain unless its non-executable syntax was independently classified; deleted-only/no-added-source changes have no score.' };
}
export interface TrackingOptions {
    scope: string;
    evidence?: unknown;
    now?: string;
    state?: ReviewDebtSnapshot['state'];
    policy?: TrackingPolicy;
    adapters?: TrackingEvidenceAdapters;
    coverageSourceRoot?: string;
    sourcePolicy?: TrackingSourcePolicy;
}
export function trackReviewDebt(analysis: ChangeAnalysis, options: TrackingOptions): ReviewDebtSnapshot {
    if (analysis.target && analysis.target.kind !== 'comparison') throw new Error('Use repository current-source metrics for a snapshot/history target.');
    if (!options.scope || options.scope.length > 500 || /[\x00-\x1f]/.test(options.scope))
        throw new Error('Supply a bounded stable tracking scope.');
    const time = options.now ?? new Date().toISOString();
    if (!Number.isFinite(Date.parse(time)))
        throw new Error('Invalid observation time.');
    const observedAt = new Date(time).toISOString();
    const state = options.state ?? 'open';
    if (!['open', 'closed', 'merged'].includes(state))
        throw new Error('Invalid tracking scope state.');
    const sourcePolicy = options.sourcePolicy ?? defaultTrackingSourcePolicy;
    const source = trackingSource(analysis, 250000, sourcePolicy), observations = (options.adapters ?? defaultTrackingAdapters).collect(options.evidence, { analysis, files: source.files, now: observedAt, coverageSourceRoot: options.coverageSourceRoot });
    const observation = (channel: string) => observations.find(item => item.channel === channel && item.status !== 'invalid');
    const attribution = observation('attribution'), reviews = observation('review'), coverage = observation('coverage');
    const { files, counts } = measureEvidencePopulation({ analysis, files: source.files, now: observedAt }, observations);
    const score = scoreTracking(counts, source.complete, options.policy);
    score.policyDigest = hash({ policy: score.policy, sourcePolicy: { id: sourcePolicy.id, version: sourcePolicy.version, testRoots:analysis.sourceClassification?.testRoots??[] } });
    const evidence = observations.map(({ files: _files, ...item }) => item);
    const input = normalizedTrackingEvidence({analysis,files:source.files,now:observedAt}, observations);
    const snapshot = { input, version: 1 as const, sourcePolicy: { id: sourcePolicy.id, version: sourcePolicy.version }, repositoryId: analysis.repositoryId ?? hash(analysis.repository), repository: analysis.repository, scope: options.scope, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, observedAt, state, sourceComplete: source.complete, excludedFiles: source.excludedFiles, counts, score, files, evidence,
        limitations: [`Only added lines admitted by eligibility policy ${sourcePolicy.id} v${sourcePolicy.version} are scored; deleted lines are reported separately. The default policy excludes configuration, documentation, generated/private paths and tests; sensitive paths are always excluded.`, 'Counts describe declared attribution, recorded human range/comment evidence and supplied instrumentation. They do not prove authentic authorship, reading, assertions or correctness.', 'Approvals, finding dismissals and machine-only review do not credit all lines. AI/coverage/review overlap is displayed, not added again to the score.', 'Evidence is never carried to another head automatically. Current observation time is not historical creation-time evidence.', ...(!source.complete ? ['Changed-source/patch acquisition is incomplete; the score remains 0–100.'] : []), ...(!attribution ? ['AI attribution unavailable or rejected; unclassified lines remain unknown.'] : []), ...(!reviews ? ['Recorded line-review evidence unavailable or rejected.'] : []), ...(!coverage ? ['Head/source-bound coverage unavailable or rejected.'] : [])] };
    return { ...snapshot, id: hash({ repositoryId: snapshot.repositoryId, scope: snapshot.scope, base: snapshot.baseRef, head: snapshot.headRef, state, counts, policy: score.policyDigest, evidence: evidence.map(item => item.digest), sourceComplete: source.complete }) };
}

/** Shared normalized line accounting. Public callers supply a population with explicit units. */
export function measureEvidencePopulation(context: EvidenceContext, observations: EvidenceObservation[]) {
    const observation = (channel: string) => observations.find(item => item.channel === channel && item.status !== 'invalid');
    const attribution = observation('attribution'), reviews = observation('review'), coverage = observation('coverage');
    const files: TrackingFileResult[] = [];
    for (const file of context.files.values()) {
        const counts = emptyTrackingCounts();
        counts.addedSourceLines = file.added.length;
        counts.deletedSourceLines = file.deleted;
        const nonExecutable = nonExecutableLines(file.path, file.text ?? '');
        const assigned = attribution?.files.get(file.path), reviewed = reviews?.files.get(file.path), covered = coverage?.files.get(file.path), points: {
            kind: TrackingFileResult['ranges'][number]['kind'];
            line: number;
        }[] = [];
        for (const line of file.added) {
            const origin = assigned?.lines.get(line), review = reviewed?.lines.get(line), hits = covered?.lines.get(line), reviewKnown = review === 'reviewed' || reviewed?.complete === true;
            if (origin === 'ai') {
                counts.aiLines++;
                points.push({ kind: 'ai', line });
            }
            else if (origin === 'human')
                counts.humanAttributedLines++;
            else
                counts.attributionUnknownLines++;
            if (review === 'reviewed')
                counts.reviewEvidenceLines++;
            else if (reviewKnown) {
                counts.noReviewEvidenceLines++;
                points.push({ kind: 'no-review-evidence', line });
            }
            else
                counts.reviewUnknownLines++;
            if (review === 'machine-reviewed')
                counts.machineOnlyReviewLines++;
            if (origin === 'ai' && review !== 'reviewed') {
                if (reviewKnown)
                    counts.aiWithoutReviewEvidenceLines++;
                else
                    counts.aiReviewUnknownLines++;
            }
            if (hits === 'covered')
                counts.coveredChangedLines++;
            else if (hits === 'uncovered') {
                counts.uncoveredChangedLines++;
                points.push({ kind: 'uncovered', line });
            }
            else if (nonExecutable.has(line)) {counts.nonExecutableChangedLines++;points.push({kind:'non-executable',line});}
            else if (covered?.complete) {counts.nonInstrumentedChangedLines++;points.push({kind:'unknown-instrumentation',line});}
            else {
                counts.coverageUnknownLines++;
                points.push({ kind: 'unknown-coverage', line });
            }
            if (origin === 'ai' && reviewKnown && review !== 'reviewed' && hits === 'uncovered')
                counts.aiNoReviewAndUncoveredLines++;
        }
        const ranges: TrackingFileResult['ranges'] = [];
        for (const kind of ['ai', 'no-review-evidence', 'uncovered', 'unknown-coverage', 'unknown-instrumentation', 'non-executable'] as const)
            for (const point of points.filter(item => item.kind === kind)) {
                const previous = ranges.at(-1);
                if (previous?.kind === kind && previous.endLine + 1 === point.line)
                    previous.endLine = point.line;
                else
                    ranges.push({ kind, startLine: point.line, endLine: point.line });
            }
        files.push({ path: file.path, component: file.component, sourceSha256: file.sourceSha256, counts, ranges: ranges.slice(0, 500), omittedRanges: Math.max(0, ranges.length - 500) });
    }
    return { files, counts: sumTrackingCounts(files.map(file => file.counts)) };
}
