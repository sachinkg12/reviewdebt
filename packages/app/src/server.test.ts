import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import { createApp } from './server.js';
import { demoAnalysis } from './demo.js';
import { ReviewWorkspace } from './workspace.js';
import { MemoryStateStore } from '@reviewdebt/analysis';
import { analyzeGraph, planReview } from '@reviewdebt/graph';
import type { ChangeAnalysis, ExplanationProvider } from '@reviewdebt/analysis';
const files = ['src/a/a.ts', 'src/b/b.ts'];
function change(): ChangeAnalysis {
  const before = { ref: 'base', files: files.map((path) => ({ path, content: 'export const value=0;' })) }, after = { ref: 'head', files: files.map((path) => ({ path, content: 'export const value=1;' })) };
  const graph = analyzeGraph(before, after), sources = files.map((path) => ({ path, before: 'export const value=0;', after: 'export const value=1;', patch: '-export const value=0;\n+export const value=1;' }));
  return { id: 'fixture', repositoryId: 'fixture', repository: 'fixture', title: 'Fixture', demo: false, graph, files: sources, plan: planReview(graph, sources), warnings: [], contributions: [] };
}
async function request(server: Server, url: string, data?: unknown, origin = 'http://127.0.0.1:4317') {
  const req = Readable.from(data === undefined ? [] : [JSON.stringify(data)]) as IncomingMessage;
  req.method = data === undefined ? 'GET' : 'POST'; req.url = url; req.headers = { host: '127.0.0.1:4317', origin, 'content-type': 'application/json' };
  let status = 200, output = '';
  const res = Object.assign(new EventEmitter(), { writableEnded: false, setHeader: () => {}, writeHead: (code: number) => { status = code; }, end: (body?: string) => { output = body ?? ''; res.writableEnded = true; } });
  await (server.listeners('request')[0] as (req: IncomingMessage, res: ServerResponse) => Promise<void>)(req, res as unknown as ServerResponse);
  return { status, body: JSON.parse(output) };
}
describe('local review API without network or paid providers', () => {
  it('opens repository modes without a PR while retaining read, origin and model-consent controls',async()=>{
    let calls=0;const repo=resolve(import.meta.dirname,'../../..'),server=createApp(repo,{environment:{},conversationProvider:()=>({id:'scripted/model',destination:'offline fixture',answer:async()=>{calls++;return{answer:'This is a current-source fixture answer.',citations:[],unknowns:['No independent semantic judgment.']};}})});
    try{
      expect((await request(server,'/api/repository/inspect',{ref:'HEAD'})).status).toBe(400);expect((await request(server,'/api/repository/inspect',{ref:'HEAD',readConsent:true},'https://untrusted.example')).status).toBe(403);
      const loaded=await request(server,'/api/repository/inspect',{ref:'HEAD',readConsent:true});expect(loaded.status).toBe(200);expect(loaded.body.target.kind).toBe('snapshot');const analysisId=loaded.body.id;
      expect((await request(server,'/api/review',{analysisId,provider:'scripted',consent:true})).body.error).toContain('repository target');expect(calls).toBe(0);
      const source=loaded.body.files.find((file:{path:string})=>file.path.endsWith('.ts')).path;
      const thread=(await request(server,'/api/chat/create',{analysisId,provider:'scripted'})).body;
      expect(thread.binding.targetKind).toBe('snapshot');const preview=(await request(server,'/api/chat/prepare',{analysisId,conversationId:thread.id,question:'Explain this current source',mode:'selected',attachments:[{kind:'file',path:source,side:'after'}]})).body;expect(calls).toBe(0);
      expect((await request(server,'/api/chat/send',{analysisId,previewId:preview.id})).status).toBe(400);expect((await request(server,'/api/chat/send',{analysisId,previewId:preview.id,consent:true})).body.turns[0].status).toBe('complete');expect(calls).toBe(1);
      const history=await request(server,'/api/repository/history',{to:'HEAD',maxCommits:2,readConsent:true});expect(history.status).toBe(200);expect(history.body.target.kind).toBe('history');expect(history.body.id).not.toBe(analysisId);
      const view=await request(server,'/api/view/tracking',{analysisId:history.body.id});expect(view.body.snapshot.population).toBe('current');expect(view.body.activity.activity.observedCommits).toBeGreaterThan(0);
    }finally{server.emit('close');}
  },20000);
  it('accepts bounded explicit tracking imports without weakening origin or persistence controls', async () => {
    const a=demoAnalysis(),model=vi.fn(),server=createApp('/fixture',{environment:{},analyze:async()=>a,provider:model});
    try{
      await request(server,'/api/analyze',{base:'base',head:'head',scope:'PR:tracking'});
      const data={analysisId:a.id,evidence:{version:1,repositoryId:a.repositoryId,headRef:a.graph.headRef,artifacts:[],note:'x'.repeat(20000)}};
      expect((await request(server,'/api/view/tracking',data,'https://untrusted.example')).status).toBe(403);
      const viewed=await request(server,'/api/view/tracking',data);expect(viewed.status).toBe(200);expect(viewed.body.history.openScopes).toBe(0);expect(viewed.body.snapshot.score.value).toBeNull();
      const recorded=await request(server,'/api/view/tracking',{analysisId:a.id,record:true});expect(recorded.status).toBe(200);expect(recorded.body.history.openScopes).toBe(1);
      expect((await request(server,'/api/view/tracking',{analysisId:a.id,record:true,offset:-1})).status).toBe(400);
      expect(model).not.toHaveBeenCalled();
    }finally{server.emit('close');}
  });
  it('enforces the loopback origin and explicit model consent for chat and PR acquisition', async () => {
    let modelCalls = 0; const githubRequest = vi.fn(async () => new Response('{}', { status: 403 })), a = demoAnalysis(), server = createApp('/fixture', { environment: {}, githubRequest, analyze: async () => a, conversationProvider: () => ({ id: 'scripted/model', destination: 'offline fixture', answer: async () => { modelCalls++; return { answer: 'Scripted answer', citations: [], unknowns: [] }; } }) });
    try {
      expect((await request(server, '/api/chat/config', {}, 'https://github.com')).status).toBe(403);
      expect((await request(server, '/api/github/load', { url: 'https://github.com/example/app/pull/1' })).status).toBe(400); expect(githubRequest).not.toHaveBeenCalled();
      await request(server, '/api/analyze', { base: 'base', head: 'head', scope: 'PR:1' });
      const thread = (await request(server, '/api/chat/create', { analysisId: a.id, provider: 'scripted' })).body;
      const preview = (await request(server, '/api/chat/prepare', { analysisId: a.id, conversationId: thread.id, question: 'What changed?', mode: 'selected', attachments: [{ kind: 'text', name: 'example.ts', text: 'export const value=1;' }] })).body; expect(preview.sources[0].origin).toBe('supplied'); expect(modelCalls).toBe(0);
      expect((await request(server, '/api/chat/send', { analysisId: a.id, previewId: preview.id })).status).toBe(400); expect(modelCalls).toBe(0);
      expect((await request(server, '/api/chat/send', { analysisId: a.id, previewId: preview.id, consent: true })).body.turns[0].status).toBe('complete'); expect(modelCalls).toBe(1);
      expect((await request(server, '/api/chat/delete', { analysisId: a.id, conversationId: thread.id })).body.deleted).toBe(true);
      expect((await request(server, '/api/chat/get', { analysisId: a.id, conversationId: thread.id })).status).toBe(400);
    } finally { server.emit('close'); }
  });
  it('keeps viewer analysis ephemeral by default and refuses plaintext persistence without a key', () => {
    expect(new ReviewWorkspace('/fixture', { environment: {} }).store).toBeInstanceOf(MemoryStateStore);
    expect(() => new ReviewWorkspace('/fixture', { environment: { REVIEWDEBT_PERSIST_ANALYSIS: 'true' } })).toThrow('encryption');
    expect(() => new ReviewWorkspace('/fixture', { store: new MemoryStateStore(), environment: { REVIEWDEBT_PERSIST_ANALYSIS: 'true' } })).toThrow('encryption');
    expect(() => createApp('/fixture', { environment: { REVIEWDEBT_CHAT_STATE_KEY: 'invalid' } })).toThrow('32-byte');
  });
  it('requires same-origin consent, accepts cancellation, persists work and resumes the same scope', async () => {
    let calls = 0, secondStarted!: () => void;
    const second = new Promise<void>((done) => { secondStarted = done; });
    const provider: ExplanationProvider = { id: 'scripted-api', explain: async (unit, invocation) => {
      calls++;
      if (calls === 2) { secondStarted(); await new Promise<void>((_, reject) => invocation!.signal!.addEventListener('abort', () => reject(new Error('Cancelled fixture request.')), { once: true })); }
      return { provider: 'scripted-api', summary: 'Scripted source interpretation.', intent: { statement: 'Fixture', basis: 'author-stated', evidenceIds: ['pr:title'] }, changes: [{ statement: 'Fixture source changed.', evidenceIds: [unit.evidenceIds.find((id) => !id.startsWith('pr:'))!] }], effects: [], questions: [], unknowns: [] };
    } };
    const factory = vi.fn(() => provider), server = createApp('/fixture', { store: new MemoryStateStore(), analyze: async () => change(), provider: factory, isAncestor: async () => true });
    const analyzed = await request(server, '/api/analyze', { base: 'base', head: 'head', scope: 'PR:9' }); expect(analyzed.status).toBe(200);
    const input = { analysisId: 'fixture', provider: 'scripted', consent: true };
    expect((await request(server, '/api/review', { ...input, consent: false })).status).toBe(400);
    expect((await request(server, '/api/review', input, 'https://untrusted.example')).status).toBe(403); expect(factory).not.toHaveBeenCalled();
    const running = request(server, '/api/review', input); await second;
    expect((await request(server, '/api/cancel', { analysisId: 'fixture' })).body.cancelled).toBe(true);
    const partial = await running; expect(partial.body.status).toBe('partial'); expect(partial.body.coverage.completed).toBe(1);
    const complete = await request(server, '/api/review', input); expect(complete.body.status).toBe('complete'); expect(complete.body.coverage.cachedResults).toBeGreaterThan(0);
    expect((await request(server, '/api/progress?analysisId=fixture')).body.status).toBe('complete');
    const saved = await request(server, '/api/analysis?analysisId=fixture'); expect(saved.body.history.scope).toBe('PR:9');
    const finding = saved.body.history.findings.find((f: { lifecycle: string }) => f.lifecycle !== 'resolved');
    const decision = await request(server, '/api/disposition', { analysisId: 'fixture', findingId: finding.id, state: 'dismissed', reviewer: 'reviewer', reason: 'Checked the fixture.' });
    expect(decision.status).toBe(200); expect(decision.body.findings.find((f: { id: string }) => f.id === finding.id).disposition.state).toBe('dismissed');
    expect((await request(server, '/api/disposition', { analysisId: 'fixture', findingId: finding.id, state: 'dismissed', reviewer: 'reviewer' })).status).toBe(400);

  });
});
