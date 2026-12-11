import { repositoryTrackingView } from './repository-view.js';
import { projectReviewGraph, reviewWorkspaceOverview, reviewFindingPage, reviewOntology, reviewFilePage, trackReviewDebt, TrackingHistoryRepository } from '@reviewdebt/analysis';
import type { ReviewViewQuery } from '@reviewdebt/analysis';
import type { ReviewWorkspace } from './workspace.js';
/** Shared named operations for native and HTTP clients; no arbitrary source/URL access. */
export class ReviewViewController {
  private readonly operations = new Map<string, (data: Record<string, unknown>) => unknown | Promise<unknown>>();
  constructor(workspace: ReviewWorkspace) {
    const analysis = (data: Record<string, unknown>) => { const value = workspace.analyses.get(String(data.analysisId)); if (!value) throw new Error('Analysis expired. Load the pinned PR again.'); return value; };
    const query = (data: Record<string, unknown>): ReviewViewQuery => ({ nearby: data.nearby === true, focus: typeof data.focus === 'string' ? data.focus : undefined, layer: typeof data.layer === 'string' ? data.layer : undefined, component: typeof data.component === 'string' ? data.component : undefined, search: typeof data.search === 'string' ? data.search : undefined, offset: data.offset === undefined ? 0 : Number(data.offset), limit: data.limit === undefined ? 50 : Number(data.limit), changedOnly: data.changedOnly === true });
    this.operations.set('overview', (data) => reviewWorkspaceOverview(analysis(data)));
    this.operations.set('files', (data) => reviewFilePage(analysis(data), query(data)));
    this.operations.set('graph', (data) => projectReviewGraph(analysis(data), query(data)));
    this.operations.set('findings', (data) => reviewFindingPage(analysis(data), query(data)));
    this.operations.set('ontology', (data) => reviewOntology(analysis(data)));
    this.operations.set('decision', (data) => workspace.decision(analysis(data), data));
    this.operations.set('tracking', async (data) => {
      const offset = data.offset === undefined ? 0 : Number(data.offset), limit = data.limit === undefined ? 40 : Number(data.limit);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid tracking page.');
      const value = analysis(data);
      if (value.repositorySnapshot) return repositoryTrackingView(workspace,value,data,offset,limit);
      const repository = new TrackingHistoryRepository(workspace.store);
      const previous = await repository.get(value.repositoryId ?? value.repository);
      // Imported evidence and persisted observations require a current PR. Browsing
      // already pinned source does not silently record or send anything.
      if (data.evidence !== undefined || data.record === true) await workspace.current(value);
      let candidate = data.evidence !== undefined || !value.tracking
        ? trackReviewDebt(value, { scope: workspace.scopes.get(value.id) ?? `local:${value.comparisonBaseRef}`, evidence: data.evidence })
        : value.tracking;
      if (data.record === true) {
        if(workspace.isRemote(value)){
          const state=workspace.trackingState(value);if(!state)throw new Error('Current PR lifecycle state is unavailable; it was not recorded as open or closed.');
          if(candidate.state!==state){if(!candidate.input)throw new Error('Refresh bounded evidence before recording a lifecycle change.');candidate=trackReviewDebt(value,{scope:candidate.scope,state,evidence:candidate.input,policy:candidate.score.policy});}
        }
        const scope = previous.scopes.find(item => item.scope === candidate.scope), latest = scope?.entries.find(item => item.id === scope.latestId);
        if (latest && latest.headRef !== candidate.headRef && !workspace.isRemote(value)) {
          if(!await workspace.isAncestor(latest.headRef,candidate.headRef))throw new Error('Local scope has an older or diverged head. Inspect history and use the CLI explicit divergence option after a force push/rebase.');
        }
        await repository.record({ ...candidate, observedAt: new Date().toISOString() }, previous.generation);
      }
      value.tracking = candidate;
      const files = candidate.files.slice(offset, offset + limit), summary = await repository.summary(candidate.repositoryId);
      const scope = summary.scopes.find(item => item.scope === candidate.scope);
      const { input: _input, ...displaySnapshot } = candidate;
      return { snapshot: { ...displaySnapshot, files: files.map(file => ({ ...file, ranges: file.ranges.slice(0, 20), omittedRanges: file.omittedRanges + Math.max(0, file.ranges.length - 20) })) },
        page: { offset, displayed: files.length, total: candidate.files.length, next: offset + limit < candidate.files.length ? offset + limit : null },
        history: { repositoryId: summary.repositoryId, generation: summary.generation, openScopes: summary.openScopes, aggregate: summary.aggregate, incompleteOpenScopes: summary.incompleteOpenScopes,
          scopes: scope ? [{ ...scope, entries: scope.entries.slice(-30), hiddenEntries: Math.max(0, scope.entries.length - 30) }] : [] },
        template: { version: 1, repositoryId: candidate.repositoryId, headRef: candidate.headRef, artifacts: [], sourceBindings: files.filter(file => file.sourceSha256).map(file => ({ path: file.path, sourceSha256: file.sourceSha256, complete: false })), note: 'Bindings for this displayed page only; no evidence is asserted.' },
        note: 'Imports stay in this local analysis. Recording is explicit and uses the configured workspace store (memory by default; encrypted persistence is opt in). Files/ranges and history are paged; use the CLI for full exports. No model call, GitHub write or test execution occurs.' };

    });
  }
  async dispatch(operation: string, data: Record<string, unknown>) { const handler = this.operations.get(operation); if (!handler) throw new Error('Unsupported review-view operation.'); return handler(data); }
}
