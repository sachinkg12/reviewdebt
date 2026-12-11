import type { StateStore } from '../ports/storage.js';
import type { ChangeAnalysis } from '../types.js';
import type { FindingRecord } from '../domain/findings.js';
import { collectFindings } from '../domain/findings.js';
import { digest } from '../domain/hash.js';
export type FindingDisposition = 'open' | 'acknowledged' | 'dismissed';
export interface HistoricalFinding extends FindingRecord {
  lifecycle: 'new' | 'continuing' | 'resolved' | 'unverified' | 'reopened';
  firstSeen: string; lastSeen: string;
  disposition: { state: FindingDisposition; reason: string; reviewer: string };
}
export interface ReviewHistory {
  version: 1; repositoryId: string; scope: string; baseRef: string; headRef: string; generation: number;
  findings: HistoricalFinding[];
  note: string;
}
export class ReviewHistoryRepository {
  constructor(private readonly store: StateStore) {}
  private key(repositoryId: string, scope: string) { if (!scope.trim() || scope.length > 500) throw new Error('History scope must contain 1–500 characters.'); return digest({ repositoryId, scope }); }
  async get(repositoryId: string, scope: string): Promise<ReviewHistory | undefined> {
    const result = await this.store.get<ReviewHistory>('history', this.key(repositoryId, scope));
    if (result && (result.version !== 1 || result.repositoryId !== repositoryId || result.scope !== scope || !Array.isArray(result.findings))) throw new Error('Review history is malformed or belongs to another scope.');
    return result;
  }
  async record(analysis: ChangeAnalysis, scope: string, expectedHead?: string): Promise<ReviewHistory> {
    const repositoryId = analysis.repositoryId ?? analysis.repository, key = this.key(repositoryId, scope);
    if (!this.store.update) throw new Error('History requires a StateStore with atomic update support.');
    return this.store.update<ReviewHistory>('history', key, (previous) => {
      if (previous && previous.headRef !== expectedHead && previous.headRef !== analysis.graph.headRef) throw new Error('Review history advanced; reload it before saving this revision.');
      const findings = (analysis.findingReview ?? collectFindings(analysis, analysis.semanticReview)).findings;
      const old = new Map(previous?.findings.map((f) => [f.id, f]) ?? []);
      const current = new Set(findings.map((f) => f.id));
      const completeStatic = !analysis.sourceCoverage?.before.omitted.length && !analysis.sourceCoverage?.after.omitted.length && !analysis.truncatedPaths?.length && !analysis.graph.metrics.unresolvedImports && !analysis.contributions?.some((c) => c.limitations.some((l) => l.startsWith('Plugin did not complete:')));
      const completeModel = completeStatic && !analysis.contributions?.some((c) => c.coverage?.status === 'partial') && analysis.semanticReview?.status === 'complete' && !analysis.semanticReview.coverage.contextItemsOmitted;
      const values: HistoricalFinding[] = findings.map((f) => {
        const prior = old.get(f.id);
        return { ...f, lifecycle: !prior ? 'new' : previous?.headRef === analysis.graph.headRef ? prior.lifecycle : prior.lifecycle === 'resolved' ? 'reopened' : 'continuing', firstSeen: prior?.firstSeen ?? analysis.graph.headRef,
          lastSeen: analysis.graph.headRef, disposition: prior?.disposition ?? { state: 'open', reviewer: '', reason: '' } };
      });
      for (const f of old.values()) if (!current.has(f.id)) {
        const covered = f.kind === 'static' ? completeStatic && analysis.contributions?.some((c) => f.rule.startsWith(c.plugin + ':') && c.coverage?.status !== 'partial') : completeModel;
        values.push({ ...f, lifecycle: f.lifecycle === 'resolved' ? 'resolved' : covered ? 'resolved' : 'unverified' });
      }
      return { version: 1, repositoryId, scope, baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, generation: (previous?.generation ?? 0) + 1,
        findings: values.sort((a, b) => a.id.localeCompare(b.id)), note: 'Resolved means no longer reported by the configured checks in a completed represented scope. It is not proof that a production defect was fixed. Dispositions are reviewer decisions, not correctness evidence.' };
    });
  }
  async disposition(repositoryId: string, scope: string, id: string, state: FindingDisposition, reason: string, reviewer: string): Promise<ReviewHistory> {
    if (!['open', 'acknowledged', 'dismissed'].includes(state) || !reviewer.trim() || reviewer.length > 200 || reason.length > 2000 || state === 'dismissed' && !reason.trim()) throw new Error('Supply a valid disposition, reviewer and a reason when dismissing a finding.');
    if (!this.store.update) throw new Error('History requires atomic update support.');
    return this.store.update<ReviewHistory>('history', this.key(repositoryId, scope), (history) => {
      if (!history || !history.findings.some((f) => f.id === id)) throw new Error('Finding not found in this review scope.');
      return { ...history, generation: history.generation + 1, findings: history.findings.map((f) => f.id === id ? { ...f, disposition: { state, reason: reason.trim(), reviewer: reviewer.trim() } } : f) };
    });
  }
  async migrate(from:string,to:string,scope:string,expectedSource:number,apply=false) {
    if(from===to)throw new Error('Source and destination identities must differ.');
    const [source,target]=await Promise.all([this.get(from,scope),this.get(to,scope)]);
    if(!source||source.generation!==expectedSource||target)throw new Error('Missing/changed source or an occupied destination; inspect histories without overwriting decisions.');
    if(!apply)return{source,applied:false as const};
    if(!this.store.update)throw new Error('Atomic storage required.');
    if((await this.get(from,scope))?.generation!==expectedSource)throw new Error('Source finding history changed during migration.');
    const copied=await this.store.update<ReviewHistory>('history',this.key(to,scope),previous=>{
      if(previous)throw new Error('Destination finding history advanced.');
      return{...source,repositoryId:to,note:source.note+' Explicit identity migration copied legacy history; the original remains protected.'};
    });
    return{source:copied,applied:true as const};
  }
}
