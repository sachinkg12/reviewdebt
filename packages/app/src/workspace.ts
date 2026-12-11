import { inspectRepository, inspectRepositoryHistory, importTrackingReport, analyzeChange, createProject, GitRepository, GitHubPullRequests, MemoryStateStore, EncryptedConversationStore, collectFindings, reviewAttention, reviewEvidence, validateExplanation, attachReviewHistory, ReviewHistoryRepository, GitHubReviewReports, RevisionMismatchError } from '@reviewdebt/analysis';
import type { ChangeAnalysis, GitHubConnection, PullRequestInfo, RepositorySource, StateStore, ConversationSourceReader, SemanticReviewRun, GitHubReportPolicy } from '@reviewdebt/analysis';
import { encryptedState } from './conversations.js';

export interface WorkspaceOptions { store?: StateStore; environment?: NodeJS.ProcessEnv; github?: GitHubConnection; githubRequest?: typeof fetch; reportPolicy?: GitHubReportPolicy; analyze?: typeof analyzeChange }
export class ReviewWorkspace {
  readonly analyses = new Map<string, ChangeAnalysis>();
  readonly scopes = new Map<string, string>();
  readonly store: StateStore;
  private readonly sources = new Map<string, RepositorySource>();
  private readonly pullRequests = new Map<string, { info: PullRequestInfo; client: GitHubPullRequests }>();
  private loading = false;
  private readonly lifetime = new AbortController();
  readonly reader: ConversationSourceReader;
  constructor(readonly repo: string, private readonly options: WorkspaceOptions = {}) {
    const env = options.environment ?? process.env;
    const persisted = env.REVIEWDEBT_PERSIST_ANALYSIS === 'true' ? encryptedState(repo, env) : undefined;
    if (env.REVIEWDEBT_PERSIST_ANALYSIS === 'true' && !persisted) throw new Error('Analysis persistence requires an explicit encryption key; plaintext fallback is disabled.');
    this.store = options.store ? env.REVIEWDEBT_PERSIST_ANALYSIS === 'true' ? new EncryptedConversationStore(options.store, env.REVIEWDEBT_CHAT_STATE_KEY!) : options.store : persisted ?? new MemoryStateStore();
    this.reader = { read: async (a, path, side) => {
      if (a.repositorySnapshot && side === 'before') throw new Error('Repository snapshots have current source only; no before comparison was supplied.');
      if (a.demo) { const text = a.files.find((f) => (side === 'before' ? f.previousPath ?? f.path : f.path) === path)?.[side]; return text === undefined ? undefined : { text, complete: true }; }
      const source = this.sources.get(a.id) ?? new GitRepository(repo), ref = side === 'before' ? a.graph.baseRef : a.graph.headRef;
      if (!/^[a-f0-9]{40,64}$/.test(ref)) throw new Error('Only pinned commit source can be read.'); const text = await source.read(ref, path); return text === undefined ? undefined : { text, complete: true };
    } };
  }
  remember(a: ChangeAnalysis, scope?: string): ChangeAnalysis {
    a.findingReview = collectFindings(a, a.semanticReview); a.attention = reviewAttention(a); this.analyses.set(a.id, a); if (scope) this.scopes.set(a.id, scope);
    if (this.analyses.size > 5) { const id = this.analyses.keys().next().value!; this.analyses.delete(id); this.sources.delete(id); this.pullRequests.delete(id); this.scopes.delete(id); } return a;
  }
  async local(base: string, head: string, title = '', description = '', scope = `local:${base}`): Promise<ChangeAnalysis> { return this.remember(await (this.options.analyze ?? analyzeChange)(this.repo, base, head, title, description, { store: this.store }), scope); }
  async inspect(ref: string, evidence?: unknown) {
    const result = await inspectRepository(this.repo, {ref,evidence});
    return this.remember(result.view, `repository:snapshot:${ref}`);
  }
  async inspectHistory(options: {from?:string;to?:string;maxCommits?:number}) {
    const result = await inspectRepositoryHistory(this.repo,options);
    return this.remember(result.view, `repository:history:${options.from??'root'}:${options.to??'HEAD'}`);
  }
  private githubConnection(): GitHubConnection {
    if (this.options.github) return this.options.github; const env = this.options.environment ?? process.env;
    const allowedRepositories = JSON.parse(env.REVIEWDEBT_ALLOWED_GITHUB_REPOSITORIES ?? '[]');
    return { allowedRepositories, token: env.REVIEWDEBT_GITHUB_TOKEN, apiOrigin: env.REVIEWDEBT_GITHUB_API_ORIGIN, webOrigin: env.REVIEWDEBT_GITHUB_WEB_ORIGIN,
      maxFiles: env.REVIEWDEBT_GITHUB_MAX_FILES ? Number(env.REVIEWDEBT_GITHUB_MAX_FILES) : undefined, maxBytes: env.REVIEWDEBT_GITHUB_MAX_BYTES ? Number(env.REVIEWDEBT_GITHUB_MAX_BYTES) : undefined,
      maxSourceRequests: env.REVIEWDEBT_GITHUB_MAX_REQUESTS ? Number(env.REVIEWDEBT_GITHUB_MAX_REQUESTS) : undefined, acquisitionMs: env.REVIEWDEBT_GITHUB_ACQUISITION_MS ? Number(env.REVIEWDEBT_GITHUB_ACQUISITION_MS) : undefined };
  }
  async loadPullRequest(url: string, report?: unknown): Promise<{ analysis: ChangeAnalysis; reportStatus: string }> {
    if (this.loading) throw new Error('A PR is already loading. Wait for the current bounded acquisition.'); this.loading = true;
    try {
      const client = new GitHubPullRequests({ ...this.githubConnection(), signal: this.lifetime.signal }, this.options.githubRequest), info = await client.info(url), source = await client.source(info);
      const analysis = await createProject(this.repo, { source, store: this.store }).analyze(info.baseRef, info.headRef, info.title, info.body); analysis.repository = `${info.owner}/${info.repository}`;
      const verifyAcquisitionHead = async () => {
        try { const fresh = await client.info(info.url); if (fresh.headRef !== info.headRef || fresh.baseRef !== info.baseRef) throw new RevisionMismatchError('The PR changed while source was loading. Load the current revision again.'); analysis.revisionStatus = { state: 'current', message: 'The PR base/head matched at the last acquisition check.' }; }
        catch (error) { if (error instanceof RevisionMismatchError) throw error; analysis.revisionStatus = { state: 'unverified', message: 'Current PR identity could not be refreshed after bounded acquisition. This view contains pinned source; reload when access/API capacity returns before asking a model.' }; }
      };
      await verifyAcquisitionHead();
      // Bind imported tracking to the acquired PR, never an artifact-selected ledger scope.
      this.scopes.set(analysis.id, `github:${info.owner}/${info.repository}#${info.number}`);
      let reportStatus = 'No Action JSON supplied. Source analysis is fresh; a model explanation has not run.';
      if (report !== undefined) reportStatus = this.importReport(analysis, report);
      else {
        const env = this.options.environment ?? process.env, workflow = env.REVIEWDEBT_GITHUB_REPORT_WORKFLOW;
        const policy = this.options.reportPolicy ?? (workflow ? { workflow, artifact: env.REVIEWDEBT_GITHUB_REPORT_ARTIFACT ?? 'reviewdebt-report', filename: env.REVIEWDEBT_GITHUB_REPORT_FILE ?? 'reviewdebt-analysis.json' } : undefined);
        if (policy) {
          let acquired;
          try { acquired = await new GitHubReviewReports(client, policy).acquire(info); } catch { acquired = { status: 'unavailable', note: 'Automatic report policy is invalid; fresh source remains available.' }; }
          reportStatus = acquired.note;
          if (acquired.report !== undefined) { reportStatus += ' ' + this.importReport(analysis, acquired.report, 'Configured GitHub workflow artifact'); if (analysis.importedReview) { analysis.importedReview.note = acquired.note + ' ' + analysis.importedReview.note; analysis.importedReview.origin = { kind: 'github-workflow', ...acquired.origin }; } }
        } else reportStatus += ' Automatic report acquisition is not configured.';
      }
      analysis.validationEvidence = { status: 'unavailable', headRef: info.headRef, checks: [], warnings: ['GitHub check evidence was unavailable; no project-test claim is made.'] };
      try {
        const checks = await client.json(`/repos/${info.owner}/${info.repository}/commits/${info.headRef}/check-runs?per_page=100`) as { total_count: number; check_runs: { name: string; status: string; conclusion: string | null; head_sha: string; html_url?: string }[] };
        if (Array.isArray(checks.check_runs)) analysis.validationEvidence = { status: 'available', headRef: info.headRef, checks: checks.check_runs.filter((check) => check.head_sha === info.headRef && typeof check.name === 'string' && typeof check.status === 'string' && (check.conclusion === null || typeof check.conclusion === 'string')).slice(0, 100).map((check) => ({ name: check.name.slice(0, 200), status: check.status.slice(0, 40), conclusion: check.conclusion?.slice(0, 40) ?? null, url: check.html_url?.startsWith('https://github.com/') ? check.html_url : undefined })), warnings: [checks.total_count > 100 ? 'Only the first 100 check observations were acquired.' : 'Check observations are tied to this head; names/conclusions do not establish meaningful test coverage or PR safety.'] };
      } catch { /* Source and chat remain usable without the optional Checks read permission. */ }
      await verifyAcquisitionHead(); if (analysis.revisionStatus?.state === 'unverified') analysis.warnings.push(analysis.revisionStatus.message);

      analysis.warnings.push(reportStatus); this.remember(analysis, `github:${info.owner}/${info.repository}#${info.number}`); this.sources.set(analysis.id, source); this.pullRequests.set(analysis.id, { info, client });
      try { if (analysis.revisionStatus?.state === 'current') await this.attachHistory(analysis); } catch { analysis.warnings.push('Finding history is unavailable or belongs to an unrelated revision; it was not reset.'); }
      return { analysis, reportStatus };
    } finally { this.loading = false; }
  }
  importReport(analysis: ChangeAnalysis, report: unknown, sourceLabel = 'Manually supplied report'): string {
    try {
      if (Buffer.byteLength(JSON.stringify(report)) > 4000000) throw new Error();
      const value = report as ChangeAnalysis;
      if (value?.comparisonBaseRef !== analysis.comparisonBaseRef || value?.graph?.baseRef !== analysis.graph.baseRef || value.graph.headRef !== analysis.graph.headRef || JSON.stringify(value.pipelineVersions) !== JSON.stringify(analysis.pipelineVersions) || !value.sourceDigests || Object.entries(analysis.sourceDigests ?? {}).some(([path, digest]) => JSON.stringify(value.sourceDigests![path]) !== JSON.stringify(digest))) throw new Error();
      const notes: string[] = [];
      if (value.tracking) {
        try {
          analysis.tracking = importTrackingReport(analysis, value.tracking, this.scopes.get(analysis.id) ?? `local:${analysis.comparisonBaseRef ?? analysis.graph.baseRef}`);
          notes.push('Recomputed matching tracking evidence independently of model prose. Input provenance remains producer-supplied.');
        } catch { notes.push('Tracking evidence did not match current source, policy or recomputed totals; it was not reused.'); }
      }
      const original = value.semanticReview?.explanation;
      if (original) {
        try {
          if(value.title!==analysis.title||value.description!==analysis.description)throw new Error('Author context changed.');
          const evidence = reviewEvidence(analysis), unit = { id: 'imported-report', phase: 'synthesis', component: 'pr', part: 1, parts: 1, paths: [], evidenceIds: evidence.map((e) => e.id), payload: '', inputBytes: 0 } as Parameters<typeof validateExplanation>[1];
          const explanation = validateExplanation(JSON.stringify(original), unit, String(original.provider).slice(0, 100), original.model?.slice(0, 100));
          analysis.importedReview = { explanation, origin: { kind: 'manual' }, note: sourceLabel + ': comparison/base/head revisions, available digests, pipeline versions, author context and references matched. Workflow execution policy and semantic correctness are not independently established.' };
          notes.push('Reused the supplied matching explanation as a labeled prior interpretation; source checks were recomputed.');
        } catch { notes.push('The model explanation had invalid structure or references; it was not reused.'); }
      } else notes.push('The matching Action JSON has no model explanation. Fresh source findings remain available.');
      return notes.join(' ');
    } catch { return 'The supplied Action JSON is stale, malformed or does not match current source/pipeline references. It was not reused.'; }
  }
  async current(analysis: ChangeAnalysis): Promise<void> {
    const remote = this.pullRequests.get(analysis.id); if (!remote) return;
    try {
      const current = await remote.client.info(remote.info.url); if (current.headRef !== remote.info.headRef || current.baseRef !== remote.info.baseRef) { analysis.revisionStatus = { state: 'outdated', message: 'The PR base/head changed after this pinned analysis.' }; throw new RevisionMismatchError(); }
      analysis.revisionStatus = { state: 'current', message: 'The PR base/head matched at the last check.' };
      remote.info.state=current.state;remote.info.merged=current.merged;
    } catch (error) { if (!(error instanceof RevisionMismatchError)) analysis.revisionStatus = { state: 'unverified', message: 'The current PR could not be checked. Source remains pinned; reload before sending more questions.' }; throw error; }
  }
  isRemote(analysis: ChangeAnalysis): boolean { return this.pullRequests.has(analysis.id); }
  trackingState(analysis:ChangeAnalysis):'open'|'closed'|'merged'|undefined {
    const info=this.pullRequests.get(analysis.id)?.info;
    return info?.state==='closed'?(info.merged?'merged':'closed'):info?.state==='open'&&!info.merged?'open':undefined;
  }
  async isAncestor(previous:string,current:string):Promise<boolean> {
    if(!/^[a-f0-9]{40,64}$/.test(previous)||!/^[a-f0-9]{40,64}$/.test(current))return false;
    return new GitRepository(this.repo).mergeBase(previous,current).then(base=>base===previous).catch(()=>false);
  }
  async attachHistory(analysis: ChangeAnalysis): Promise<void> {
    const remote = this.pullRequests.get(analysis.id);
    await attachReviewHistory(analysis, this.store, this.scopes.get(analysis.id) ?? 'local', async (previous, current) => {
      if (previous === current) return true;
      if (!/^[a-f0-9]{40,64}$/.test(previous) || !/^[a-f0-9]{40,64}$/.test(current)) return false;
      if (!remote) return new GitRepository(this.repo).mergeBase(previous, current).then((base) => base === previous).catch(() => false);
      const comparison = await remote.client.json(`/repos/${remote.info.owner}/${remote.info.repository}/compare/${previous}...${current}`) as { status?: string };
      return ['ahead', 'identical'].includes(comparison.status ?? '');
    });
  }
  async decision(analysis: ChangeAnalysis, data: Record<string, unknown>) {
    await this.current(analysis); if (!analysis.history) await this.attachHistory(analysis);
    const repository = new ReviewHistoryRepository(this.store), scope = this.scopes.get(analysis.id) ?? 'local';
    const latest = await repository.get(analysis.repositoryId ?? analysis.repository, scope);
    if (latest?.headRef !== analysis.graph.headRef) throw new Error('Finding history has a different head. Reload before recording a decision.');
    analysis.history = await repository.disposition(analysis.repositoryId ?? analysis.repository, scope, String(data.findingId), data.state as 'open' | 'acknowledged' | 'dismissed', String(data.reason ?? ''), String(data.reviewer ?? ''));
    return analysis.history;
  }
  close(): void { this.lifetime.abort(); }
  publicAnalysis(analysis: ChangeAnalysis): Record<string, unknown> {
    const snapshot = analysis.repositorySnapshot;
    return { id: analysis.id, repository: analysis.repository, title: analysis.title, demo: analysis.demo, target: analysis.target, repositorySnapshot: snapshot ? { ...snapshot, meter: { ...snapshot.meter, input: undefined, files: [] } } : undefined, repositoryHistory: analysis.repositoryHistory ? { ...analysis.repositoryHistory, commits: analysis.repositoryHistory.commits.slice(-50).map(({changes, ...commit}) => ({...commit, changedFiles: changes.length})) } : undefined, comparisonBaseRef: analysis.comparisonBaseRef, revisionStatus: analysis.revisionStatus,
      graph: { baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, metrics: analysis.graph.metrics, nodes: analysis.graph.nodes.filter((n) => n.kind === 'component').slice(0, 24).map(({ id, label, change }) => ({ id, label, change })) },
      filePage: { displayed: Math.min(1000, analysis.files.length), total: analysis.files.length }, files: analysis.files.slice(0, 1000).map((f) => ({ path: f.path, previousPath: f.previousPath, before: f.before !== undefined, after: f.after !== undefined })), sourceCoverage: analysis.sourceCoverage, attention: analysis.attention,
      findings: analysis.contributions?.flatMap((c) => c.findings).slice(0, 12).map(({ statement, severity, paths, validation }) => ({ statement, severity, paths, validation })),
      explanation: analysis.semanticReview?.explanation ?? analysis.importedReview?.explanation, warnings: [...analysis.warnings, ...(analysis.files.length > 1000 ? ['The source dropdown lists the first 1,000 represented files; map paging/search and an explicit source path can inspect the rest.'] : [])], modelProcessing: (analysis.semanticReview as SemanticReviewRun | undefined)?.status ?? (analysis.importedReview ? 'imported interpretation' : 'not run') };
  }
}
