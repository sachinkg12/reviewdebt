import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysis as fixture } from './helpers.js';
import { trackReviewDebt, scoreTracking } from '../tracking/score.js';
import { trackingSource, sourceHash } from '../tracking/source.js';
import { TrackingHistoryRepository } from '../tracking/history.js';
import { TrackingEvidenceAdapters, attributionRanges, reviewRanges, lcovCoverage } from '../tracking/adapters.js';
import { renderReviewDebt } from '../tracking/reporting.js';
import { readTrackingEvidence } from '../tracking/input.js';
import { MemoryStateStore } from '../adapters/storage/memory.js';
import { FileStateStore } from '../adapters/storage/files.js';
import type { TrackingArtifact } from '../tracking/types.js';
const now = '2026-12-10T12:00:00.000Z';
function source(head = 'a'.repeat(40)) {
  const text = 'export const a=1;\nexport const b=2;\nexport const c=3;\nexport const d=4;\n';
  const result = fixture({}, { 'src/a.ts': text, 'test/a.test.ts': 'test();\n' }, head);
  result.files[0]!.patch = '@@ -0,0 +1,4 @@\n' + text.trimEnd().split('\n').map(line => '+' + line).join('\n') + '\n';
  return result;
}
function evidence(a = source()) {
  const binding = { path: 'src/a.ts', sourceSha256: sourceHash(a.files[0]!.after!), complete: true };
  const artifact = (format: string, ranges: unknown[]): TrackingArtifact => ({ format, headRef: a.graph.headRef, producer: 'Controlled test fixture', observedAt: now, files: [{ ...binding, ranges }] });
  return { version: 1, repositoryId: a.repositoryId, headRef: a.graph.headRef, artifacts: [
    artifact('attribution-ranges-v1', [{ startLine: 1, endLine: 3, origin: 'ai', basis: 'generator-record' }, { startLine: 4, endLine: 4, origin: 'human', basis: 'author-declared' }]),
    { ...artifact('review-ranges-v1', [{ startLine: 1, endLine: 2, reviewer: 'reviewer', actor: 'human', basis: 'range-attestation' }, { startLine: 3, endLine: 4, reviewer: 'assistant', actor: 'model', basis: 'line-comment' }]), author: 'author' },
    { ...artifact('lcov-v1', []), report: 'TN:test\nSF:src/a.ts\nDA:1,1\nDA:2,0\nDA:3,0\nDA:4,1\nLF:4\nLH:2\nend_of_record\n' }
  ] };
}
const snapshot = (a = source(), input: unknown = evidence(a), time = now) => trackReviewDebt(a, { scope: 'PR:1', evidence: input, now: time });
describe('revision-bound review debt tracking', () => {
  it('computes hand-counted gaps, overlap and instrumented denominators separately', () => {
    const s = snapshot();
    expect(s.sourceComplete).toBe(true); expect(s.excludedFiles).toBe(1);
    expect(s.counts).toMatchObject({ addedSourceLines: 4, aiLines: 3, humanAttributedLines: 1, reviewEvidenceLines: 2, noReviewEvidenceLines: 2, machineOnlyReviewLines: 2, aiWithoutReviewEvidenceLines: 1, coveredChangedLines: 2, uncoveredChangedLines: 2, nonInstrumentedChangedLines: 0, aiNoReviewAndUncoveredLines: 1 });
    // Half without a review record and half of four instrumented lines uncovered.
    expect(s.score).toMatchObject({ value: 50, lower: 50, upper: 50, status: 'complete' });
    expect(s.score.components.map(item => item.denominator)).toEqual([4, 4]);
    expect(renderReviewDebt(s, 'https://github.com/owner/repo')).toContain(`/blob/${s.headRef}/src/a.ts#L3`);
    expect(JSON.stringify(s)).not.toContain('export const'); expect(JSON.stringify(s)).not.toContain('DA:');
  });
  it('keeps missing channels unknown and does not penalize AI attribution again', () => {
    const a = source(), unknown = trackReviewDebt(a, { scope: 'PR:1', now });
    expect(unknown.score).toMatchObject({ value: null, lower: 0, upper: 100, status: 'incomplete' });
    expect(unknown.counts).toMatchObject({ attributionUnknownLines: 4, reviewUnknownLines: 4, coverageUnknownLines: 4, noReviewEvidenceLines: 0 });
    const input = evidence(a); input.artifacts.shift(); const noAttribution = snapshot(a, input);
    expect(noAttribution.score.value).toBe(50); expect(noAttribution.counts.attributionUnknownLines).toBe(4);
  });
  it('bounds partial evidence instead of marking omitted coverage lines uncovered', () => {
    const input = evidence(); (input.artifacts[2]!.files[0] as any).complete = false; input.artifacts[2]!.report=input.artifacts[2]!.report!.replace('DA:4,1\n','').replace('LF:4','LF:3').replace('LH:2','LH:1');
    const s = snapshot(source(), input);
    expect(s.counts.coverageUnknownLines).toBe(1); expect(s.score).toMatchObject({ value: null, lower: 50, upper: 63 });
  });
  it.each(['head', 'digest', 'range', 'future', 'conflict'])('rejects %s attribution while preserving other independent evidence', failure => {
    const a = source(), input = evidence(a), attr = input.artifacts[0]!, file = attr.files[0] as any;
    if (failure === 'head') attr.headRef = 'b'.repeat(40);
    if (failure === 'digest') file.sourceSha256 = '0'.repeat(64);
    if (failure === 'range') file.ranges[0].endLine = 5;
    if (failure === 'future') attr.observedAt = '2027-01-01';
    if (failure === 'conflict') file.ranges.push({ startLine: 1, endLine: 1, origin: 'human', basis: 'author-declared' });
    const s = snapshot(a, input); expect(s.evidence[0]!.status).toBe('invalid'); expect(s.counts.aiLines).toBe(0); expect(s.counts.attributionUnknownLines).toBe(4); expect(s.score.value).toBe(50);
  });
  it('does not count bots, models, authors or whole-PR approvals as human range review', () => {
    const input = evidence(), artifact = input.artifacts[1]!, row = artifact.files[0] as any;
    row.ranges = [ { startLine: 1, endLine: 1, reviewer: 'x[bot]', actor: 'human', basis: 'line-comment' }, { startLine: 2, endLine: 2, reviewer: 'author', actor: 'human', basis: 'line-comment' }, { startLine: 3, endLine: 4, reviewer: 'model', actor: 'model', basis: 'line-comment' } ];
    artifact.events = [{ kind: 'approved', actor: 'reviewer', headRef: source().graph.headRef }];
    const s = snapshot(source(), input); expect(s.counts.reviewEvidenceLines).toBe(0); expect(s.counts.noReviewEvidenceLines).toBe(4); expect(s.counts.machineOnlyReviewLines).toBe(4);
  });
  it('deduplicates overlapping human ranges and repeated LCOV runs', () => {
    const input = evidence(), row = input.artifacts[1]!.files[0] as any;
    row.ranges.push({ startLine: 2, endLine: 3, reviewer: 'second', actor: 'human', basis: 'line-comment' });
    input.artifacts[2]!.report += 'SF:src/a.ts\nDA:2,1\nDA:1,0\nend_of_record\n';
    const s = snapshot(source(), input); expect(s.counts.reviewEvidenceLines).toBe(3); expect(s.counts.coveredChangedLines).toBe(3); expect(s.counts.uncoveredChangedLines).toBe(1);
  });
  it.each(['../secrets.ts', '/etc/passwd', 'C:/repo/a.ts'])('rejects unsafe LCOV source %s without reading any path', path => {
    const input = evidence(); input.artifacts[2]!.report = `SF:${path}\nDA:1,1\nend_of_record\n`;
    const s = snapshot(source(), input); expect(s.evidence[2]!.status).toBe('invalid'); expect(s.counts.coverageUnknownLines).toBe(4);
  });
  it('accepts only an explicitly configured LCOV source root and leaves absent files unknown', () => {
    const a = source(), input = evidence(); input.artifacts[2]!.report = input.artifacts[2]!.report!.replace('SF:src', 'SF:/ci/root/src');
    expect(trackReviewDebt(a, { scope: 'PR:1', evidence: input, now, coverageSourceRoot: '/ci/root' }).score.value).toBe(50);
    input.artifacts[2]!.report = 'SF:src/other.ts\nDA:1,1\nend_of_record\n';
    const s = snapshot(a, input); expect(s.evidence[2]!.status).toBe('partial'); expect(s.counts.coverageUnknownLines).toBe(4);
  });
  it('never reuses previous-head evidence and rejects wrong repositories or duplicate channels', () => {
    const input = evidence(); expect(() => snapshot(source('b'.repeat(40)), input)).toThrow('binding');
    input.repositoryId = 'other'; expect(() => snapshot(source(), input)).toThrow('binding');
    const duplicate = evidence(); duplicate.artifacts.push(duplicate.artifacts[0]!); expect(() => snapshot(source(), duplicate)).toThrow('canonical');
  });
  it('does not score deleted-only changes or incomplete source as a clean result', () => {
    const a = source(); a.files = [{ path: 'src/a.ts', before: 'old\n', patch: '@@ -1 +0,0 @@\n-old\n' }];
    const s = trackReviewDebt(a, { scope: 'PR:1', now }); expect(s.counts.deletedSourceLines).toBe(1); expect(s.score.status).toBe('not-applicable'); expect(s.score.value).toBeNull();
    const partial = source(); partial.files[0]!.patch = partial.files[0]!.patch.slice(0, -20);
    const incomplete = snapshot(partial); expect(incomplete.sourceComplete).toBe(false); expect(incomplete.score).toMatchObject({ value: null, lower: 0, upper: 100 });
  });
  it('distinguishes fully omitted source from a known pure rename with no added lines', () => {
    const omitted=source();omitted.files[0]={path:'src/a.ts',patch:''};omitted.sourceCoverage={before:{eligible:1,loaded:0,bytes:0,cachedBlobs:0,omitted:[{path:'src/a.ts',reason:'byte limit'}]},after:{eligible:1,loaded:0,bytes:0,cachedBlobs:0,omitted:[{path:'src/a.ts',reason:'byte limit'}]}};
    const unknown=trackReviewDebt(omitted,{scope:'PR:1',now});expect(unknown.score).toMatchObject({status:'incomplete',value:null,lower:0,upper:100});
    const renamed=source();renamed.files=[{path:'src/a.ts',previousPath:'src/old.ts',before:'same\n',after:'same\n',patch:'similarity index 100%\nrename from src/old.ts\nrename to src/a.ts\n'}];
    const result=trackReviewDebt(renamed,{scope:'PR:1',now});expect(result.sourceComplete).toBe(true);expect(result.score.status).toBe('not-applicable');expect(result.score.value).toBeNull();
  });
  it('detects inconsistent diff text, excludes unchanged context and supports CRLF source', () => {
    const a = source(); a.files.push({ path: 'src/context.ts', before: 'same', after: 'same', patch: '' });
    expect(trackingSource(a).files.size).toBe(1);
    a.files[0]!.after = a.files[0]!.after!.replaceAll('\n', '\r\n'); expect(trackingSource(a).complete).toBe(true);
    a.files[0]!.patch = a.files[0]!.patch.replace('a=1', 'a=999'); expect(trackingSource(a).complete).toBe(false);
  });
  it('rejects nonfinite policies and bounds repeated range processing', () => {
    expect(() => scoreTracking(snapshot().counts, true, { id: 'bad', version: 1, reviewWeight: NaN, coverageWeight: 50 })).toThrow('policy');
    const a = source(), input = evidence(); (input.artifacts[0]!.files[0] as any).ranges = Array(20001).fill({ startLine: 1, endLine: 4, origin: 'ai', basis: 'author-declared' });
    expect(snapshot(a, input).evidence[0]!.status).toBe('invalid');
  });
  it('allows independent registered evidence adapters and prevents duplicate IDs', () => {
    const registry = new TrackingEvidenceAdapters().register(attributionRanges).register(reviewRanges).register(lcovCoverage);
    expect(() => registry.register(attributionRanges)).toThrow('Duplicate');
    expect(trackReviewDebt(source(), { scope: 'PR:1', evidence: evidence(), now, adapters: registry }).score.value).toBe(50);
  });
  it('extends eligibility through a versioned policy and still excludes sensitive paths', () => {
    const a=source();a.files.push({path:'src/logic.extra',after:'custom\n',patch:'@@ -0,0 +1 @@\n+custom\n'});
    a.files.push({path:'.env',after:'SECRET\n',patch:'@@ -0,0 +1 @@\n+SECRET\n'});
    const result=trackReviewDebt(a,{scope:'PR:1',now,sourcePolicy:{id:'custom-extension',version:1,include:path=>path.endsWith('.extra')||path==='.env'}});
    expect(result.files.map(file=>file.path)).toEqual(['src/logic.extra']);expect(result.counts.addedSourceLines).toBe(1);expect(result.sourcePolicy.id).toBe('custom-extension');
    expect(result.score.policyDigest).not.toBe(snapshot().score.policyDigest);
  });
  it.each(['LF:garbage','LH:2','LF:0'])('rejects inconsistent LCOV totals %s', value => {
    const input=evidence();input.artifacts[2]!.report=`SF:src/a.ts\nDA:1,1\n${value}\nend_of_record\n`;
    expect(snapshot(source(),input).evidence[2]!.status).toBe('invalid');
  });
});
describe('compact history, persistence and concurrency', () => {
  it('keeps observations, uses latest open scopes once, and handles revisiting a head', async () => {
    const repo = new TrackingHistoryRepository(new MemoryStateStore()); const first = snapshot();
    await repo.record(first, 0); await repo.record({ ...first, observedAt: '2026-12-10T12:01:00Z' }, 1);
    expect((await repo.get('fixture')).generation).toBe(1);
    const second = snapshot(source('b'.repeat(40)), undefined, '2026-12-10T12:02:00Z');
    await repo.record(second, 1); await repo.record({ ...first, observedAt: '2026-12-10T12:03:00Z' }, 2);
    let summary = await repo.summary('fixture', '2026-12-10T12:04:00Z');
    expect(summary.aggregate.addedSourceLines).toBe(4); expect(summary.scopes[0]!.observations).toBe(3); expect(summary.scopes[0]!.ageSeconds).toBe(240);
    expect(summary.scopes[0]!.latest.observedAt).toBe('2026-12-10T12:03:00Z');
    expect(renderReviewDebt(first,undefined,await repo.trend('fixture','PR:1'))).toContain('Retained observations: 3');
    await repo.record({ ...first, id: 'closed', state: 'merged', observedAt: '2026-12-10T12:05:00Z' }, 3);
    summary = await repo.summary('fixture'); expect(summary.openScopes).toBe(0); expect(summary.aggregate.addedSourceLines).toBe(0);
  });
  it('fails concurrent/stale updates and makes changed policies incomparable', async () => {
    const repo = new TrackingHistoryRepository(new MemoryStateStore()); const first = snapshot();
    const results = await Promise.allSettled([repo.record(first, 0), repo.record({ ...first, id: 'other' }, 0)]);
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    await expect(repo.record({ ...first, id: 'late', observedAt: '2026-01-01' }, 1)).rejects.toThrow('late');
    const next = trackReviewDebt(source(), { scope: 'PR:1', evidence: evidence(), now: '2026-12-10T12:05:00Z', policy: { id: 'alternative', version: 1, reviewWeight: 100, coverageWeight: 0 } });
    await repo.record(next, 1); const summary = await repo.summary('fixture'); expect(summary.scopes[0]!.comparable).toBe(false); expect(summary.scopes[0]!.scoreDelta).toBeNull();
  });
  it('persists metrics without source/LCOV and preserves protected history during pruning', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-debt-history-'));
    try {
      const store = new FileStateStore(root, { maxBytes: 1, maxAgeMs: 0 });
      const repo = new TrackingHistoryRepository(store, { scopes: 2, entriesPerScope: 2 }); await repo.record(snapshot(), 0);
      await repo.record({ ...snapshot(), id: 'two', observedAt: '2026-12-10T12:01:00Z' }, 1);
      await repo.record({ ...snapshot(), id: 'three', observedAt: '2026-12-10T12:02:00Z' }, 2); await store.maintain();
      const saved = await new TrackingHistoryRepository(new FileStateStore(root)).get('fixture'); expect(saved.scopes[0]!.entries).toHaveLength(2); expect(saved.scopes[0]!.omittedEntries).toBe(1);
      const path = join(root, 'history', (await readdir(join(root, 'history'))).find(path => path.endsWith('.json'))!);
      const text = await readFile(path, 'utf8'); expect(text).not.toContain('export const'); expect(text).not.toContain('DA:'); expect(text).not.toContain('reviewer');
      await writeFile(path, '{broken'); await expect(repo.get('fixture')).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('reads only bounded regular evidence files and refuses symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-debt-input-'));
    try { const path = join(root, 'input.json'); await writeFile(path, JSON.stringify(evidence())); expect((await readTrackingEvidence(path) as any).version).toBe(1); await symlink(path, join(root, 'link.json')); await expect(readTrackingEvidence(join(root, 'link.json'))).rejects.toThrow(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
});
