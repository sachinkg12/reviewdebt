import { createHash } from 'node:crypto';
import type { StateStore } from '../ports/storage.js';
import type { ReviewDebtSnapshot, TrackingHistoryEntry, TrackingRepositoryHistory, TrackingTrend } from './types.js';
import { emptyTrackingCounts, sumTrackingCounts } from './score.js';
const key = (id: string) => createHash('sha256').update('review-debt-history-v1:' + id).digest('hex');
const validDate = (value: string) => typeof value === 'string' && Number.isFinite(Date.parse(value));
function validate(history: TrackingRepositoryHistory, repositoryId: string): void {
    try {
        if (history.version !== 1 || history.repositoryId !== repositoryId || !Number.isSafeInteger(history.generation) || history.generation < 0 || !Array.isArray(history.scopes) || new Set(history.scopes.map(scope => scope.scope)).size !== history.scopes.length)
            throw new Error();
        if(history.archives&&(!Array.isArray(history.archives)||new Set(history.archives.map(item=>item.key)).size!==history.archives.length||history.archives.some(item=>!/^[a-f0-9]{64}$/.test(item.key)||typeof item.scope!=='string'||!item.scope||!validDate(item.archivedAt))))throw new Error();
        if(history.migrations&&(!Array.isArray(history.migrations)||history.migrations.some(item=>typeof item.from!=='string'||!Number.isSafeInteger(item.generation)||item.generation<0||!validDate(item.copiedAt))))throw new Error();
        for (const scope of history.scopes) {
            if (typeof scope.scope !== 'string' || !validDate(scope.firstObservedAt) || !['open', 'closed', 'merged'].includes(scope.state) || !Number.isSafeInteger(scope.omittedEntries) || scope.omittedEntries < 0 || !Array.isArray(scope.entries) || !scope.entries.some(entry => entry.id === scope.latestId) || new Set(scope.entries.map(entry => entry.id)).size !== scope.entries.length)
                throw new Error();
            for (const entry of scope.entries) {
                // v1 observations predate explicit non-executable classification. Keep them historical.
                entry.counts.nonExecutableChangedLines ??= 0;
                if (typeof entry.id !== 'string' || typeof entry.snapshotId !== 'string' || typeof entry.headRef !== 'string' || typeof entry.baseRef !== 'string' || !validDate(entry.observedAt) || !['open', 'closed', 'merged'].includes(entry.state) || typeof entry.sourceComplete !== 'boolean' || !Array.isArray(entry.evidence) || !Array.isArray(entry.evidenceDigests))
                    throw new Error();
                if (Object.keys(emptyTrackingCounts()).some(name => !Number.isSafeInteger(entry.counts[name as keyof typeof entry.counts]) || entry.counts[name as keyof typeof entry.counts] < 0))
                    throw new Error();
                const score = entry.score;
                if (!score || !['complete', 'incomplete', 'not-applicable'].includes(score.status) || !Number.isFinite(score.lower) || !Number.isFinite(score.upper) || score.lower < 0 || score.upper > 100 || score.lower > score.upper || score.value !== null && (!Number.isFinite(score.value) || score.value < 0 || score.value > 100) || typeof score.policyDigest !== 'string')
                    throw new Error();
            }
            if (scope.entries.find(entry => entry.id === scope.latestId)!.state !== scope.state)
                throw new Error();
        }
    }
    catch {
        throw new Error('Tracking history is invalid; it was not reset.');
    }
}
/** Protected metric history. Source, imported report bodies and individual actors are excluded. */
export class TrackingHistoryRepository {
    constructor(private readonly store: StateStore, private readonly limits = { scopes: 100, entriesPerScope: 100 }) {
        if (![limits.scopes, limits.entriesPerScope].every(value => Number.isSafeInteger(value) && value > 0))
            throw new Error('Positive history limits required.');
    }
    async get(repositoryId: string): Promise<TrackingRepositoryHistory> {
        const history = await this.store.get<TrackingRepositoryHistory>('history', key(repositoryId));
        if (history)
            validate(history, repositoryId);
        return history ?? { version: 1, repositoryId, generation: 0, scopes: [] };
    }
    async record(snapshot: ReviewDebtSnapshot, expectedGeneration: number): Promise<TrackingRepositoryHistory> {
        if (!this.store.update)
            throw new Error('Tracking history requires atomic storage.');
        const entry: TrackingHistoryEntry = {
            id: createHash('sha256').update(snapshot.id + snapshot.observedAt).digest('hex'), snapshotId: snapshot.id,
            sourcePolicy: snapshot.sourcePolicy, baseRef: snapshot.baseRef, headRef: snapshot.headRef, observedAt: snapshot.observedAt,
            state: snapshot.state, sourceComplete: snapshot.sourceComplete, counts: snapshot.counts, score: snapshot.score,
            evidenceDigests: snapshot.evidence.map(item => item.digest),
            evidence: snapshot.evidence.map(({ channel, adapter, status, producer, observedAt, digest, sourceDigest }) => ({ channel, adapter, status, producer, observedAt, digest, sourceDigest }))
        };
        return this.store.update<TrackingRepositoryHistory>('history', key(snapshot.repositoryId), previous => {
            const history = previous ?? { version: 1 as const, repositoryId: snapshot.repositoryId, generation: 0, scopes: [] };
            validate(history, snapshot.repositoryId);
            if (history.generation !== expectedGeneration)
                throw new Error('Tracking history advanced or is incompatible. Reload before recording.');
            const existing = history.scopes.find(scope => scope.scope === snapshot.scope);
            const latest = existing?.entries.find(item => item.id === existing.latestId);
            if (latest && Date.parse(entry.observedAt) < Date.parse(latest.observedAt))
                throw new Error('A late observation cannot replace newer tracking history.');
            if (latest?.snapshotId === entry.snapshotId)
                return history;
            if (!existing && history.scopes.length >= this.limits.scopes)
                throw new Error('Tracking scope limit reached; export/archive deliberately before adding more.');
            const entries = [...(existing?.entries ?? []), entry], removed = Math.max(0, entries.length - this.limits.entriesPerScope);
            const scope = { scope: snapshot.scope, firstObservedAt: existing?.firstObservedAt ?? entry.observedAt,
                latestId: entry.id, state: entry.state, entries: entries.slice(removed), omittedEntries: (existing?.omittedEntries ?? 0) + removed };
            const next = { ...history, generation: history.generation + 1, scopes: [...history.scopes.filter(item => item.scope !== scope.scope), scope].sort((a, b) => a.scope.localeCompare(b.scope)) };
            validate(next, snapshot.repositoryId);
            return next;
        });
    }
    async summary(repositoryId: string, now = new Date().toISOString()) {
        if (!validDate(now))
            throw new Error('Invalid summary time.');
        const history = await this.get(repositoryId), scopes = history.scopes.map(scope => {
            const latest = scope.entries.find(entry => entry.id === scope.latestId)!;
            const previous = scope.entries.filter(entry => entry.id !== scope.latestId).at(-1);
            const comparable = !!previous && previous.score.policyDigest === latest.score.policyDigest;
            return { ...scope, headRef: latest.headRef, ageSeconds: Math.max(0, Math.floor((Date.parse(now) - Date.parse(scope.firstObservedAt)) / 1000)),
                ageBasis: 'first-local-observation', latest, previous, comparable,
                scoreDelta: comparable && previous!.score.value !== null && latest.score.value !== null ? latest.score.value - previous!.score.value : null,
                observations: scope.entries.length };
        });
        const open = scopes.filter(scope => scope.state === 'open');
        return { ...history, scopes, openScopes: open.length, aggregate: sumTrackingCounts(open.map(scope => scope.latest.counts)),
            incompleteOpenScopes: open.filter(scope => scope.latest.score.status === 'incomplete').length,
            note: 'Repository totals use one latest observation per open scope. Different scopes can contain overlapping source. Line categories are not additive debt units. Age starts at first local observation, not inferred PR creation time. No reviewer time or dollars are inferred.' };
    }
    async trend(repositoryId: string, identity: string): Promise<TrackingTrend | undefined> {
        const summary = await this.summary(repositoryId), scope = summary.scopes.find(item => item.scope === identity);
        if (!scope) return undefined;
        const { firstObservedAt, ageSeconds, observations, omittedEntries, comparable, scoreDelta, previous, latest } = scope;
        return { scope: identity, firstObservedAt, ageSeconds, observations, omittedEntries, comparable, scoreDelta, previous, latest };
    }
    async previewMigration(from: string, to: string) {
        if (from === to) throw new Error('Migration source and destination must differ.');
        const [source, target] = await Promise.all([this.get(from), this.get(to)]);
        const conflicts = source.scopes.filter(scope => target.scopes.some(other => other.scope === scope.scope && JSON.stringify(other) !== JSON.stringify(scope))).map(scope => scope.scope);
        return { from, to, sourceGeneration: source.generation, targetGeneration: target.generation, scopes: source.scopes.map(scope => scope.scope), conflicts, source, target };
    }
    /** Explicit copy only; old protected history is retained, never deleted. */
    async migrate(from: string, to: string, expectedSource: number, expectedTarget: number) {
        if (!this.store.update) throw new Error('Atomic history storage required.');
        const plan = await this.previewMigration(from, to);
        if (plan.conflicts.length || plan.sourceGeneration !== expectedSource || plan.targetGeneration !== expectedTarget) throw new Error('Ambiguous or changed migration. Inspect/export the conflicting scopes.');
        if ((await this.get(from)).generation !== expectedSource) throw new Error('Source history changed during migration.');
        return this.store.update<TrackingRepositoryHistory>('history', key(to), stored => {
            const target = stored ?? plan.target; validate(target, to);
            if (target.generation !== expectedTarget) throw new Error('Destination history advanced. Reload migration.');
            const scopes = [...target.scopes, ...plan.source.scopes.filter(scope => !target.scopes.some(item => item.scope === scope.scope))];
            if (scopes.length > this.limits.scopes) throw new Error('Migration exceeds active scope limit. Increase it explicitly or archive closed scopes.');
            return { ...target, generation: target.generation + 1, scopes, migrations: [...(target.migrations ?? []), { from, generation: expectedSource, copiedAt: new Date().toISOString() }] };
        });
    }
    async archive(repositoryId: string, identity: string, expectedGeneration: number) {
        if (!this.store.update) throw new Error('Atomic storage required.');
        const previous = await this.get(repositoryId), scope = previous.scopes.find(item => item.scope === identity);
        if (previous.generation !== expectedGeneration || !scope) throw new Error('Scope/history changed. Reload before archive.');
        if (scope.state === 'open') throw new Error('Close the scope explicitly before archiving it.');
        const archiveKey = createHash('sha256').update(JSON.stringify({ repositoryId, scope, generation: expectedGeneration })).digest('hex');
        await this.store.put('history', archiveKey, { version: 1, repositoryId, scope });
        return this.store.update<TrackingRepositoryHistory>('history', key(repositoryId), stored => {
            if (!stored || stored.generation !== expectedGeneration) throw new Error('History advanced; the archive copy is retained and active state is unchanged.');
            return { ...stored, generation: stored.generation + 1, scopes: stored.scopes.filter(item => item.scope !== identity), archives: [...(stored.archives ?? []), { key: archiveKey, scope: identity, archivedAt: new Date().toISOString() }] };
        });
    }
    async restore(repositoryId: string, archiveKey: string, expectedGeneration: number) {
        if (!this.store.update || !/^[a-f0-9]{64}$/.test(archiveKey)) throw new Error('Supply a valid archive identity and atomic store.');
        const history = await this.get(repositoryId);
        if (!history.archives?.some(item => item.key === archiveKey)) throw new Error('Archive is not associated with this repository.');
        const saved = await this.store.get<{version:number;repositoryId:string;scope:TrackingRepositoryHistory['scopes'][number]}>('history', archiveKey);
        if (!saved || saved.version !== 1 || saved.repositoryId !== repositoryId || saved.scope?.scope!==history.archives.find(item=>item.key===archiveKey)!.scope) throw new Error('Archive is invalid.');
        validate({ version:1, repositoryId, generation:0, scopes:[saved.scope] }, repositoryId);
        return this.store.update<TrackingRepositoryHistory>('history', key(repositoryId), previous => {
            if (!previous || previous.generation !== expectedGeneration || previous.scopes.some(scope => scope.scope === saved.scope.scope) || previous.scopes.length >= this.limits.scopes) throw new Error('Restore conflicts with active history or its limits.');
            return { ...previous, generation:previous.generation+1, scopes:[...previous.scopes,saved.scope], archives:previous.archives?.filter(item=>item.key!==archiveKey) };
        });
    }
}
