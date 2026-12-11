import { createHash } from 'node:crypto';
import type { EvidenceChannel, EvidenceContext, EvidenceFile, EvidenceObservation, EvidenceValue, TrackingArtifact, TrackingEvidence, TrackingEvidenceAdapter } from './types.js';
import { canonicalTrackingPath } from './source.js';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const object = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Evidence object required.'); return value as Record<string, unknown>; };
const text = (value: unknown, max = 200): string => { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value))
    throw new Error('Evidence requires bounded text fields.'); return value; };
function array(value: unknown, max = 20000): unknown[] { if (!Array.isArray(value) || value.length > max)
    throw new Error('Evidence list is absent or exceeds its limit.'); return value; }
function timestamp(value: unknown, now: string): string { const time = Date.parse(text(value, 50)); if (!Number.isFinite(time) || time > Date.parse(now) + 60000)
    throw new Error('Evidence timestamp is invalid or in the future.'); return new Date(time).toISOString(); }
function base(artifact: TrackingArtifact, context: EvidenceContext, channel: EvidenceChannel, adapter: string): EvidenceObservation {
    if (artifact.headRef !== context.analysis.graph.headRef)
        throw new Error('Evidence belongs to a different head revision.');
    if(artifact.sourceDigest!==undefined&&!/^[a-f0-9]{64}$/.test(artifact.sourceDigest))throw new Error('Invalid original evidence digest.');
    const references=artifact.references===undefined?undefined:array(artifact.references,10000).map(value=>{const ref=object(value);if(!['platform-comment','workflow-run','declaration'].includes(String(ref.kind)))throw new Error('Invalid evidence reference.');return{kind:ref.kind as 'platform-comment'|'workflow-run'|'declaration',id:text(ref.id,80)};});
    return { sourceDigest:artifact.sourceDigest,references, channel, adapter, status: 'available', producer: text(artifact.producer), observedAt: timestamp(artifact.observedAt, context.now), digest: hash(artifact), files: new Map(), notes: ['Producer-supplied evidence, not proof of authentic authorship, attention or test quality.'] };
}
function boundFile(value: unknown, context: EvidenceContext): {
    row: Record<string, unknown>;
    file: EvidenceFile;
} {
    const row = object(value), path = canonicalTrackingPath(row.path), source = context.files.get(path);
    if (!source || source.text === undefined)
        throw new Error('Evidence references a source file outside the changed-source scope.');
    if (row.sourceSha256 !== source.sourceSha256)
        throw new Error('Evidence source digest does not match the pinned file.');
    if (typeof row.complete !== 'boolean')
        throw new Error('Each evidence file needs an explicit completeness flag.');
    return { row, file: { path, complete: row.complete, lines: new Map() } };
}
const rangeWork = new WeakMap<EvidenceContext, number>();
function addRange(file: EvidenceFile, row: Record<string, unknown>, value: EvidenceValue, context: EvidenceContext) {
    const start = row.startLine, end = row.endLine, source = context.files.get(file.path)!;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || Number(start) < 1 || Number(end) < Number(start) || Number(end) > source.sourceLines)
        throw new Error('Evidence line range is outside the pinned file.');
    // Only changed lines affect this ledger. Bound repeated range work per adapter.
    const budget = rangeWork.get(context) ?? 0;
    if (budget + source.added.length > 2000000)
        throw new Error('Evidence range work limit exceeded.');
    rangeWork.set(context, budget + source.added.length);
    for (const line of source.added) {
        if (line < Number(start) || line > Number(end))
            continue;
        const previous = file.lines.get(line);
        if (previous && previous !== value && [previous, value].every(v => v === 'ai' || v === 'human'))
            throw new Error('Conflicting AI/human attribution for the same line.');
        // Human range evidence wins over a machine-only observation; neither proves comprehension.
        if (previous !== 'reviewed')
            file.lines.set(line, value);
    }
}
export const attributionRanges: TrackingEvidenceAdapter = { id: 'attribution-ranges-v1', channel: 'attribution', collect(artifact, context) {
        const result = base(artifact, context, this.channel, this.id);
        for (const value of array(artifact.files)) {
            const { row, file } = boundFile(value, context);
            if (result.files.has(file.path))
                throw new Error('Duplicate evidence file.');
            for (const raw of array(row.ranges)) {
                const range = object(raw);
                if (!['ai', 'human'].includes(String(range.origin)) || !['author-declared', 'generator-record'].includes(String(range.basis)))
                    throw new Error('Declare attribution origin and basis explicitly.');
                addRange(file, range, range.origin as EvidenceValue, context);
            }
            result.files.set(file.path, file);
        }
        result.notes.push('Unclassified lines stay unknown, including outside ranges in a file declared complete. No code-style AI detector is used.');
        return result;
    } };
export const reviewRanges: TrackingEvidenceAdapter = { id: 'review-ranges-v1', channel: 'review', collect(artifact, context) {
        const result = base(artifact, context, this.channel, this.id);
        const author = artifact.author === undefined ? undefined : text(artifact.author).toLowerCase();
        for (const value of array(artifact.files)) {
            const { row, file } = boundFile(value, context);
            if (result.files.has(file.path))
                throw new Error('Duplicate evidence file.');
            for (const raw of array(row.ranges)) {
                const range = object(raw), reviewer = text(range.reviewer);
                if (!['human', 'bot', 'model'].includes(String(range.actor)))
                    throw new Error('Specify review actor type.');
                if (!['range-attestation', 'line-comment'].includes(String(range.basis)))
                    throw new Error('Specify the recorded review basis.');
                const human = range.actor === 'human' && !/\[bot\]$/i.test(reviewer) && reviewer.toLowerCase() !== author;
                addRange(file, range, human ? 'reviewed' : 'machine-reviewed', context);
            }
            result.files.set(file.path, file);
        }
        if (artifact.events)
            result.events = array(artifact.events, 1000).map(value => { const event = object(value); return { kind: text(event.kind, 50), actor: text(event.actor), headRef: text(event.headRef, 64) }; }).filter(event => event.headRef === context.analysis.graph.headRef);
        result.notes.push('Range attestations/comments are recorded evidence, not proof of reading. Whole-PR approvals and model output do not credit every line.');
        return result;
    } };
export const lcovCoverage: TrackingEvidenceAdapter = { id: 'lcov-v1', channel: 'coverage', collect(artifact, context) {
        const result = base(artifact, context, this.channel, this.id), bindings = new Map<string, EvidenceFile>();
        for (const value of array(artifact.files)) {
            const { file } = boundFile(value, context);
            if (bindings.has(file.path))
                throw new Error('Duplicate coverage binding.');
            bindings.set(file.path, file);
        }
        if (typeof artifact.report !== 'string' || Buffer.byteLength(artifact.report) > 2000000)
            throw new Error('Supply a bounded LCOV report.');
        let active: EvidenceFile | undefined, recordOpen = false;
        const seen = new Set<string>();
        let recordLines = new Map<number, number>(), reportedLines: number | undefined, reportedHits: number | undefined;
        for (const raw of artifact.report.split(/\r?\n/)) {
            if (raw.startsWith('SF:')) {
                if (recordOpen)
                    throw new Error('LCOV record is missing end_of_record.');
                recordOpen = true;
                recordLines = new Map();
                reportedLines = undefined;
                reportedHits = undefined;
                let path = raw.slice(3).replaceAll('\\', '/'), prefix = context.coverageSourceRoot?.replaceAll('\\', '/').replace(/\/$/, '');
                if (prefix && path.startsWith(prefix + '/'))
                    path = path.slice(prefix.length + 1);
                if (path.startsWith('./'))
                    path = path.slice(2);
                path = canonicalTrackingPath(path);
                active = bindings.get(path);
                if (active) {
                    seen.add(path);
                    result.files.set(path, active);
                }
                continue;
            }
            if (raw === 'end_of_record') {
                if (!recordOpen)
                    throw new Error('Unexpected LCOV record ending.');
                if (reportedLines !== undefined && reportedLines !== recordLines.size || reportedHits !== undefined && reportedHits !== [...recordLines.values()].filter(hits => hits > 0).length)
                    throw new Error('LCOV line totals do not match supplied line data.');
                recordOpen = false;
                active = undefined;
                continue;
            }
            if (raw.startsWith('DA:')) {
                if (!recordOpen)
                    throw new Error('LCOV line data without a source record.');
                const match = /^DA:(\d+),(\d+)(?:,[a-fA-F0-9]+)?$/.exec(raw);
                if (!match)
                    throw new Error('Malformed LCOV line data.');
                const line = Number(match[1]), hits = Number(match[2]);
                if (!Number.isSafeInteger(hits) || !Number.isSafeInteger(line) || line < 1)
                    throw new Error('Malformed LCOV line coordinate/count.');
                recordLines.set(line, Math.max(recordLines.get(line) ?? 0, hits));
                if (active) {
                    if (line > context.files.get(active.path)!.sourceLines)
                        throw new Error('LCOV line is outside pinned source.');
                    if (hits > 0 || active.lines.get(line) !== 'covered')
                        active.lines.set(line, hits > 0 ? 'covered' : 'uncovered');
                }
                continue;
            }
            if (/^(?:LF|LH):/.test(raw)) {
                const value = Number(raw.slice(3));
                if (!recordOpen || !/^\d+$/.test(raw.slice(3)) || !Number.isSafeInteger(value))
                    throw new Error('Malformed LCOV line total.');
                if (raw.startsWith('LF:'))
                    reportedLines = value;
                else
                    reportedHits = value;
                continue;
            }
            if (raw && !/^(?:TN|FN|FNDA|FNF|FNH|LF|LH|BRDA|BRF|BRH|VER):/.test(raw))
                throw new Error('Unsupported or malformed LCOV record.');
        }
        if (recordOpen)
            throw new Error('Truncated LCOV record.');
        if ([...bindings.keys()].some(path => !seen.has(path))) {
            result.status = 'partial';
            result.notes.push('Some bound files have no LCOV source record; their changed lines remain unknown.');
        }
        result.notes.push('Hit counts describe supplied instrumented lines. Missing files are unknown, and coverage does not establish assertions or test quality.');
        return result;
    } };
export class TrackingEvidenceAdapters {
    private readonly adapters = new Map<string, TrackingEvidenceAdapter>();
    register(adapter: TrackingEvidenceAdapter): this { if (!adapter.id || this.adapters.has(adapter.id))
        throw new Error('Duplicate/empty tracking adapter.'); this.adapters.set(adapter.id, adapter); return this; }
    collect(input: unknown, context: EvidenceContext): EvidenceObservation[] {
        if (input === undefined)
            return [];
        if (Buffer.byteLength(JSON.stringify(input)) > 4000000)
            throw new Error('Tracking evidence exceeds 4 MB.');
        const bundle = object(input);
        if (bundle.version !== 1 || bundle.repositoryId !== context.analysis.repositoryId || bundle.headRef !== context.analysis.graph.headRef)
            throw new Error('Tracking evidence repository/head binding does not match.');
        const seen = new Set<EvidenceChannel>();
        return array(bundle.artifacts, 12).map(value => {
            const artifact = object(value) as unknown as TrackingArtifact, adapter = this.adapters.get(artifact.format);
            if (!adapter)
                throw new Error('Unsupported tracking evidence format.');
            if (seen.has(adapter.channel))
                throw new Error('Select one canonical input per evidence channel.');
            seen.add(adapter.channel);
            try {
                rangeWork.delete(context);
                return adapter.collect(artifact, context);
            }
            catch (error) {
                return { channel: adapter.channel, adapter: adapter.id, status: 'invalid' as const, producer: 'unaccepted input', observedAt: context.now, digest: hash(artifact), files: new Map(), notes: [error instanceof Error ? error.message : 'Invalid tracking evidence.'] };
            }
        });
    }
}
const normalizedChannels: Record<EvidenceChannel, EvidenceValue[]> = { attribution: ['ai', 'human'], review: ['reviewed', 'machine-reviewed'], coverage: ['covered', 'uncovered'] };
function normalizedAdapter(channel: EvidenceChannel): TrackingEvidenceAdapter {
    return { id: `normalized-${channel}-v1`, channel, collect(artifact, context) {
        const result = base(artifact, context, channel, this.id);
        for (const value of array(artifact.files)) {
            const { row, file } = boundFile(value, context);
            if (result.files.has(file.path)) throw new Error('Duplicate normalized evidence file.');
            for (const value of array(row.ranges)) {
                const range = object(value);
                if (!normalizedChannels[channel].includes(range.value as EvidenceValue)) throw new Error('Normalized value does not belong to its evidence channel.');
                addRange(file, range, range.value as EvidenceValue, context);
            }
            result.files.set(file.path, file);
        }
        result.notes.push('Normalized imported producer claims. Actor authenticity and source support are not independently established by serialization.');
        return result;
    } };
}
/** Portable admitted facts, never source bodies, individual reviewers or raw LCOV. */
export function normalizedTrackingEvidence(context: EvidenceContext, observations: EvidenceObservation[]): TrackingEvidence | undefined {
    const artifacts = observations.filter(item => item.status !== 'invalid').map(item => ({
        sourceDigest:item.sourceDigest??item.digest,references:item.references,format: `normalized-${item.channel}-v1`, headRef: context.analysis.graph.headRef, producer: item.producer, observedAt: item.observedAt,
        files: [...item.files.values()].map(file => {
            const ranges: { startLine: number; endLine: number; value: EvidenceValue }[] = [];
            for (const [line, value] of [...file.lines].sort((a, b) => a[0] - b[0])) {
                const previous = ranges.at(-1);
                if (previous?.value === value && previous.endLine + 1 === line) previous.endLine = line;
                else ranges.push({ startLine: line, endLine: line, value });
            }
            return { path: file.path, sourceSha256: context.files.get(file.path)!.sourceSha256, complete: file.complete, ranges };
        })
    }));
    const result = trackingEvidenceEnvelope(context.analysis, artifacts);
    return Buffer.byteLength(JSON.stringify(result)) <= 4000000 ? result : undefined;
}
export const defaultTrackingAdapters = new TrackingEvidenceAdapters().register(attributionRanges).register(reviewRanges).register(lcovCoverage);
for (const channel of Object.keys(normalizedChannels) as EvidenceChannel[]) defaultTrackingAdapters.register(normalizedAdapter(channel));
export function trackingEvidenceEnvelope(analysis: ChangeAnalysisLike, artifacts: TrackingArtifact[]): TrackingEvidence { return { version: 1, repositoryId: analysis.repositoryId!, headRef: analysis.graph.headRef, artifacts }; }
type ChangeAnalysisLike = EvidenceContext['analysis'];
