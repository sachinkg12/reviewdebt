import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { renderStandaloneDocument } from '@reviewdebt/graph';
import { analyzeChange, GitRepository, collectFindings, reviewAttention, attachReviewHistory, defaultTokenCounters, sourceSharingFromEnvironment } from '@reviewdebt/analysis';
import { ConversationController } from './conversations.js';
import type { ConversationDependencies } from './conversations.js';
import { ReviewWorkspace } from './workspace.js';
import { ReviewViewController } from './review-views.js';
import type { WorkspaceOptions } from './workspace.js';
import { demoAnalysis } from './demo.js';
import { prDemo } from './pr-demo.js';
import { executeReview, localBrief, makeProvider, promptFor, providerStatus } from './explain.js';
import type { Explanation } from './types.js';
import type { StateStore, ExplanationProvider, ProviderStatus, SemanticReviewOptions, ChangeAnalysis } from '@reviewdebt/analysis';
import { runSemanticReview } from '@reviewdebt/analysis';

const WEB = new URL('../web/', import.meta.url);
export async function asset(name: string): Promise<string> { return readFile(new URL(name, WEB), 'utf8'); }
export async function renderStandalone(analysis: ChangeAnalysis): Promise<string> {
  const [html, css, application, chat, workspace, workspaceCss] = await Promise.all([asset('index.html'), asset('style.css'), asset('app.js'), asset('chat.js'), asset('review-workspace.js'), asset('review-workspace.css')]);
  const js = chat + '\n' + workspace + '\n' + application;
  return renderStandaloneDocument(analysis, { html: html.replace('<link rel="stylesheet" href="/assets/review-workspace.css">', ''), css: css + '\n' + workspaceCss, js });
}
function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}
async function body(req: IncomingMessage, maxBytes = 16000): Promise<Record<string, unknown>> {
  let data = ''; req.setEncoding('utf8');
  for await (const chunk of req) {
    data += chunk.toString();
    if (Buffer.byteLength(data) > maxBytes) throw new Error('Request body is too large.');
  }
  const result = JSON.parse(data || '{}');
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Expected a JSON object.');
  return result;
}
export interface AppDependencies extends ConversationDependencies, WorkspaceOptions {
  store?: StateStore; analyze?: typeof analyzeChange; provider?: (id: string) => ExplanationProvider;
  providers?: () => ProviderStatus[]; review?: typeof runSemanticReview;
  isAncestor?: (previous: string, current: string) => Promise<boolean>;
}
export function createApp(repo: string, dependencies: AppDependencies = {}) {
  const workspace = new ReviewWorkspace(repo, dependencies), analyses = workspace.analyses;
  const views = new ReviewViewController(workspace);
  const cache = new Map<string, Explanation>();
  const store = workspace.store, scopes = workspace.scopes, controllers = new Map<string, AbortController>();
  const conversations = new ConversationController(repo, (id) => analyses.get(id), (a) => scopes.get(a.id) ?? 'local', { ...dependencies, conversationReader: dependencies.conversationReader ?? workspace.reader, assertCurrentRevision: dependencies.assertCurrentRevision ?? ((a) => workspace.current(a)) });
  const providerFactory = dependencies.provider ?? makeProvider, getProviders = dependencies.providers ?? providerStatus;
  const sharing = sourceSharingFromEnvironment(dependencies.environment ?? process.env);
  const getProvider = (id: string): ExplanationProvider => { const provider = providerFactory(id); return { id: provider.id, sourceSharingPolicy: { deniedPaths: [...new Set([...(sharing.deniedPaths ?? []), ...(provider.sourceSharingPolicy?.deniedPaths ?? [])])] }, explain: (unit, invocation) => provider.explain(unit, invocation) }; };
  const review = dependencies.review ?? runSemanticReview;
  const isAncestor = dependencies.isAncestor ?? (async (previous: string, current: string) => new GitRepository(repo).mergeBase(previous, current).then((base) => base === previous).catch(() => false));
  async function history(analysis: ChangeAnalysis) {
    analysis.findingReview = collectFindings(analysis, analysis.semanticReview); analysis.attention = reviewAttention(analysis);
    try { await attachReviewHistory(analysis, store, scopes.get(analysis.id) ?? 'local', analysis.demo ? async () => true : isAncestor); }
    catch (error) { analysis.warnings.push(`History was not updated: ${error instanceof Error ? error.message : 'storage error'}`); }
  }
  const progress = new Map<string, { unitId: string; stage: string; status: string; completed: number; planned: number }>();
  let analyzing = false, reviewing = false;
  const remember = (a: ChangeAnalysis) => workspace.remember(a);
  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? '';
      if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(host)) return send(res, 403, { error: 'Local connections only.' });
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: 'Cross-origin requests are not allowed.' });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
      const path = new URL(req.url ?? '/', `http://${host}`).pathname;
      if (req.method === 'GET' && (path === '/' || path === '/pr-demo')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(await asset(path === '/pr-demo' ? 'pr-demo.html' : 'index.html')); return;
      }
      if (req.method === 'GET' && ['/assets/style.css', '/assets/review-workspace.css', '/assets/app.js', '/assets/pr-demo.css', '/assets/pr-demo.js'].includes(path)) {
        res.writeHead(200, { 'Content-Type': path.endsWith('.css') ? 'text/css' : 'text/javascript' }); res.end(path === '/assets/app.js' ? await asset('chat.js') + '\n' + await asset('review-workspace.js') + '\n' + await asset('app.js') : await asset(path.split('/').at(-1)!)); return;
      }
      if (req.method === 'GET' && path === '/api/config') return send(res, 200, { repository: repo, providers: getProviders() });
      if (req.method === 'GET' && path === '/api/analysis') { const a = analyses.get(new URL(req.url!, `http://${host}`).searchParams.get('analysisId') ?? ''); return a ? send(res, 200, a) : send(res, 404, { error: 'Analysis expired.' }); }
      if (req.method === 'GET' && path === '/api/progress') return send(res, 200, progress.get(new URL(req.url!, `http://${host}`).searchParams.get('analysisId') ?? '') ?? { status: 'idle' });
      if (req.method === 'GET' && path === '/api/demo') {
        const revision = new URL(req.url!, `http://${host}`).searchParams.get('revision');
        return send(res, 200, remember(demoAnalysis(revision === 'followup' ? 'followup' : 'initial')));
      }
      if (req.method === 'GET' && path === '/api/pr-demo') {
        const revision = new URL(req.url!, `http://${host}`).searchParams.get('revision');
        return send(res, 200, prDemo(revision === 'followup' ? 'followup' : 'initial'));
      }
      if (req.method !== 'POST' || !['/api/repository/inspect', '/api/repository/history', '/api/analyze', '/api/github/load', '/api/brief', '/api/prompt', '/api/explain', '/api/review', '/api/cancel', '/api/disposition'].includes(path) && !path.startsWith('/api/chat/') && !path.startsWith('/api/view/')) return send(res, 404, { error: 'Not found.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Use application/json.' });
      const data = await body(req, path.startsWith('/api/chat/') || path === '/api/github/load' || path === '/api/view/tracking' ? 5000000 : 16000);
      if (path === '/api/github/load') { if (data.readConsent !== true) throw new Error('Confirm loading this PR source into the local service.'); if (typeof data.url !== 'string') throw new Error('Provide a GitHub PR URL.'); const result = await workspace.loadPullRequest(data.url, data.report); return send(res, 200, result.analysis); }
      if (path.startsWith('/api/view/')) return send(res, 200, await views.dispatch(path.slice('/api/view/'.length), data));
      if (path.startsWith('/api/chat/')) {
        const controller = new AbortController(), disconnected = () => { if (!res.writableEnded) controller.abort(); }; res.once('close', disconnected);
        try { return send(res, 200, await conversations.dispatch(path.slice('/api/chat/'.length), data, controller.signal)); }
        finally { res.off('close', disconnected); }
      }
      if (path === '/api/repository/inspect' || path === '/api/repository/history') {
        if (analyzing) return send(res,409,{error:'An analysis is already running.'});
        if (data.readConsent !== true) throw new Error('Confirm loading committed repository source into the local service.');
        analyzing=true;
        try { const value = path.endsWith('/inspect') ? await workspace.inspect(typeof data.ref==='string'?data.ref:'HEAD') : await workspace.inspectHistory({from:typeof data.from==='string'&&data.from?data.from:undefined,to:typeof data.to==='string'&&data.to?data.to:'HEAD',maxCommits:data.maxCommits===undefined?200:Number(data.maxCommits)}); return send(res,200,value); }
        finally {analyzing=false;}
      }
      if (path === '/api/analyze') {
        if (analyzing) return send(res, 409, { error: 'An analysis is already running. Try again when it finishes.' });
        if (typeof data.base !== 'string' || typeof data.head !== 'string' || (data.title !== undefined && typeof data.title !== 'string')) throw new Error('Provide base and head revisions.');
        analyzing = true;
        try { const a = await workspace.local(data.base, data.head, (data.title as string | undefined)?.slice(0, 500), typeof data.description === 'string' ? data.description.slice(0, 8000) : '', typeof data.scope === 'string' && data.scope.trim() ? data.scope : `local:${data.base}`); await history(a); return send(res, 200, a); }
        finally { analyzing = false; }
      }
      const analysis = analyses.get(String(data.analysisId));
      if (!analysis) return send(res, 404, { error: 'Analysis expired. Analyze the revisions again.' });
      if (path === '/api/cancel') { controllers.get(analysis.id)?.abort(); return send(res, 200, { cancelled: controllers.has(analysis.id) }); }
      if (path === '/api/disposition') return send(res, 200, await workspace.decision(analysis, data));
      if(analysis.repositorySnapshot&&['/api/prompt','/api/explain','/api/review'].includes(path))throw new Error('This is a repository target, not a change review. Use repository chat with selected source and an explicit context preview.');
      if(analysis.repositorySnapshot&&path==='/api/brief')return send(res,200,{provider:'local',summary:`Pinned repository inventory: ${analysis.repositorySnapshot.summary.files} files and ${analysis.repositorySnapshot.summary.components} components.`,changes:[],questions:['Which current component, dependency or evidence gap should be inspected?'],unknowns:analysis.warnings});
      if (path === '/api/brief') return send(res, 200, localBrief(analysis));
      if (path === '/api/prompt') {
        const unit = analysis.plan.units.find((u) => u.id === data.unitId) ?? analysis.plan.units[0];
        if (!unit) throw new Error('No reviewable text is available.');
        return send(res, 200, { prompt: promptFor(unit) });
      }
      if (data.consent !== true) return send(res, 400, { error: 'Confirm transmission of the selected evidence to the provider.' });
      if (reviewing) return send(res, 409, { error: 'A review is already running.' });
      if (path === '/api/review') {
        await workspace.current(analysis);
        const maxRequests = Number(data.maxRequests ?? 12);
        if (!Number.isSafeInteger(maxRequests) || maxRequests < 2 || maxRequests > 1000) throw new Error('Choose between 2 and 1000 total model requests, including synthesis.');
        const provider = getProvider(String(data.provider));
        const controller = new AbortController();
        const disconnected = () => { if (!res.writableEnded) controller.abort(); }; res.once('close', disconnected);
        const number = (name: string, fallback: number) => data[name] === undefined ? fallback : Number(data[name]);
        const options: SemanticReviewOptions = { maxRequests, budgetBytes: number('inputBytes', 32000), maxDurationMs: number('durationSeconds', 1200) * 1000,
          budget: { tokenCounter: defaultTokenCounters.create(String(data.tokenCounter ?? 'bytes')), maxOutputTokens: number('outputTokens', 2000), maxCostUsd: data.maxCostUsd === undefined || data.maxCostUsd === '' ? undefined : Number(data.maxCostUsd), prices: data.inputPrice === undefined || data.inputPrice === '' ? undefined : { inputPerMillion: Number(data.inputPrice), outputPerMillion: Number(data.outputPrice) } }, cache, store, signal: controller.signal, onProgress: (event) => progress.set(analysis.id, event) };
        if ((data.inputPrice === undefined || data.inputPrice === '') !== (data.outputPrice === undefined || data.outputPrice === '')) throw new Error('Supply both input and output prices.');
        controllers.set(analysis.id, controller); reviewing = true;
        try { analysis.semanticReview = await review(analysis, provider, options); await history(analysis); progress.set(analysis.id, { unitId: '', stage: 'review', status: analysis.semanticReview.status, completed: analysis.semanticReview.coverage.completed, planned: analysis.semanticReview.coverage.planned }); return send(res, 200, analysis.semanticReview); }
        finally { res.off('close', disconnected); controllers.delete(analysis.id); reviewing = false; }
      }
      const maxUnits = Number(data.maxUnits ?? 1);
      if (!Number.isSafeInteger(maxUnits) || maxUnits < 1 || maxUnits > 10) throw new Error('Choose between 1 and 10 provider requests.');
      const provider = getProvider(String(data.provider));
      const selected = analysis.plan.units.find((u) => u.id === data.unitId);
      const ordered = selected ? { ...analysis, plan: { ...analysis.plan, units: [selected, ...analysis.plan.units.filter((u) => u.id !== selected.id)] } } : analysis;
      reviewing = true;
      try { return send(res, 200, await executeReview(ordered, provider, maxUnits, cache)); }
      finally { reviewing = false; }
    } catch (e) {
      // Raw process/provider errors may contain paths or request data; keep the response concise.
      const message = e instanceof Error ? e.message : 'Request failed.';
      send(res, 400, { error: message.startsWith('Command failed:') ? 'Git could not analyze those revisions. Check the repository and revision names.' : message.slice(0, 400) });
    }
  });
  server.on('close', () => { workspace.close(); conversations.service.cancelAll(); for (const controller of controllers.values()) controller.abort(); });
  return server;
}
