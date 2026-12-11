import { isProductionSourcePath, isTestSourcePath } from '@reviewdebt/graph';
import { createHash } from 'node:crypto';
import type { ChangeAnalysis } from '../types.js';
import type { ChangedTrackingFile } from './types.js';
import { isSensitiveSourcePath } from '../domain/source-policy.js';
const EXCLUDED = /(?:^|\/)(?:node_modules|vendor|dist|build|coverage|__generated__|generated|tests?|spec|__tests__)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i;
export interface TrackingSourcePolicy {
    id: string;
    version: number;
    include(path: string): boolean;
}
export const defaultTrackingSourcePolicy: TrackingSourcePolicy = { id: 'non-test-source', version: 2, include: path => isProductionSourcePath(path) && !EXCLUDED.test(path) };
export const sourceHash = (text: string) => createHash('sha256').update(text).digest('hex');
export function canonicalTrackingPath(value: unknown): string {
    if (typeof value !== 'string' || !value || value.length > 1000 || value.startsWith('/') || /^[a-z]:/i.test(value) || /[\\\x00-\x1f]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..') || isSensitiveSourcePath(value))
        throw new Error('Evidence requires a safe repository-relative source path.');
    return value;
}
const lines = (text: string) => text ? text.replace(/\r\n/g, '\n').split('\n').slice(0, text.endsWith('\n') ? -1 : undefined) : [];
/** Validate hunk counters AND the added/deleted text against pinned source. */
function changedLines(patch: string, before?: string, after?: string) {
    const oldLines = lines(before ?? ''), newLines = lines(after ?? ''), added = new Set<number>();
    let oldAt = 0, newAt = 0, oldRemaining = 0, newRemaining = 0, deleted = 0, hunks = 0, complete = true;
    for (const line of patch.split('\n')) {
        const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (hunk) {
            if (oldRemaining || newRemaining)
                complete = false;
            oldAt = Number(hunk[1]);
            newAt = Number(hunk[3]);
            oldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
            newRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
            hunks++;
            continue;
        }
        if (!oldRemaining && !newRemaining)
            continue;
        if (line.startsWith('\\ No newline'))
            continue;
        const text = line.slice(1).replace(/\r$/, '');
        if (line.startsWith('+') && newRemaining > 0) {
            if (newLines[newAt - 1] !== text)
                complete = false;
            added.add(newAt++);
            newRemaining--;
        }
        else if (line.startsWith('-') && oldRemaining > 0) {
            if (oldLines[oldAt - 1] !== text)
                complete = false;
            oldAt++;
            oldRemaining--;
            deleted++;
        }
        else if (line.startsWith(' ') && oldRemaining > 0 && newRemaining > 0) {
            if (newLines[newAt - 1] !== text || oldLines[oldAt - 1] !== text)
                complete = false;
            oldAt++;
            newAt++;
            oldRemaining--;
            newRemaining--;
        }
        else
            complete = false;
    }
    return { added: [...added].sort((a, b) => a - b), deleted, complete: complete && !oldRemaining && !newRemaining && hunks > 0 };
}
export function trackingSource(analysis: ChangeAnalysis, maxAddedLines = 250000, policy: TrackingSourcePolicy = defaultTrackingSourcePolicy): {
    files: Map<string, ChangedTrackingFile>;
    excludedFiles: number;
    complete: boolean;
} {
    const admitted=(path:string)=>policy.include(path)&&!isTestSourcePath(path,analysis.sourceClassification?.testRoots);
    const files = new Map<string, ChangedTrackingFile>();
    let excludedFiles = 0, total = 0, complete = ![...(analysis.sourceCoverage?.before.omitted ?? []), ...(analysis.sourceCoverage?.after.omitted ?? [])].some(item => admitted(item.path) && !isSensitiveSourcePath(item.path));
    if (!policy.id || !Number.isSafeInteger(policy.version) || policy.version < 1)
        throw new Error('Version the source eligibility policy.');
    const components = new Map(analysis.graph.nodes.filter(node => node.kind === 'file' || node.kind === 'test').map(node => [node.path, node.component]));
    const changedPaths = new Set(analysis.graph.nodes.filter(node => ['file', 'test'].includes(node.kind) && node.change !== 'unchanged').map(node => node.path));
    for (const file of analysis.files) {
        if (!file.patch && !changedPaths.has(file.path) && file.before === file.after)
            continue;
        if (!admitted(file.path) || isSensitiveSourcePath(file.path)) {
            excludedFiles++;
            continue;
        }
        canonicalTrackingPath(file.path);
        const parsed = changedLines(file.patch, file.before, file.after);
        // A pure rename/mode change or an empty file has no textual hunks.
        // Equality of the pinned contents establishes zero changed source lines.
        if (!file.patch.includes('@@') && (file.before ?? '') === (file.after ?? '') && (file.before !== undefined || file.after !== undefined)) parsed.complete = true;
        total += parsed.added.length;
        if (total > maxAddedLines)
            throw new Error('Tracking added-line limit exceeded; no partial denominator was scored.');
        const available = parsed.complete && !analysis.truncatedPaths?.includes(file.path) && (file.after !== undefined || file.before !== undefined);
        complete &&= available;
        files.set(file.path, { path: file.path, component: components.get(file.path) ?? 'unknown', sourceSha256: file.after === undefined ? undefined : sourceHash(file.after), sourceLines: lines(file.after ?? '').length, added: parsed.added, deleted: parsed.deleted, complete: available, text: file.after });
    }
    return { files, excludedFiles, complete };
}
