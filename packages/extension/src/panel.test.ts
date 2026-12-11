import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ReviewDebtExtension, NativeClient } from './background.js';
import { NativeReviewEndpoint, NativeMessageDecoder, nativeResultFrames } from '../../app/src/native.js';
import type { ConversationRequest } from '@reviewdebt/analysis';
const extensionId = 'a'.repeat(32), url = 'https://github.com/example/app/pull/42', base = 'a'.repeat(40), merge = 'c'.repeat(40);
function event() { const listeners: ((...args: any[]) => any)[] = []; return { addListener: (fn: (...args: any[]) => any) => listeners.push(fn), emit: (...args: any[]) => listeners.forEach((fn) => fn(...args)) }; }
async function setup() {
  let head = 'b'.repeat(40), block = false, githubCalls = 0; const modelRequests: ConversationRequest[] = [];
  const before = 'export function pay(id: string) { return id; }\n', after = 'export function pay(id: string, user: string) { return id + user; }\n';
  const hash = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
  const githubRequest = vi.fn(async (value: string | URL | Request) => {
    githubCalls++; const path = new URL(String(value)).pathname; let data: unknown;
    if (path.endsWith('/pulls/42')) data = { title: 'Require a user at payment boundary', changed_files: 1, base: { sha: base, repo: { full_name: 'example/app' } }, head: { sha: head, repo: { full_name: 'example/app' } } };
    else if (path.includes('/compare/')) data = { merge_base_commit: { sha: merge } };
    else if (path.endsWith('/files')) data = [{ filename: 'src/pay.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-' + before + '+' + after }];
    else if (path.includes('/git/trees/')) { const text = path.includes(head) ? after : before; data = { tree: [{ path: 'src/pay.ts', sha: hash(text), size: Buffer.byteLength(text), mode: '100644', type: 'blob' }], truncated: false }; }
    else { const sha = path.split('/').at(-1), text = sha === hash(after) ? after : before; data = { sha, size: Buffer.byteLength(text), encoding: 'base64', content: Buffer.from(text).toString('base64') }; }
    return new Response(JSON.stringify(data));
  });
  const provider = { id: 'scripted/model', destination: 'offline scripted test', answer: async (request: ConversationRequest, options: { signal?: AbortSignal }) => {
    modelRequests.push(request); if (block) await new Promise((_, reject) => options.signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    return { answer: 'The payment interface now requires a user. <script>bad()</script>', citations: request.sources.slice(0, 1).map((s) => ({ sourceId: s.id, startLine: s.startLine, endLine: s.startLine })), unknowns: ['Scripted mechanism test; no live model was called.'] };
  } };
  const dependencies = { environment: {}, github: { allowedRepositories: ['example/app'] }, githubRequest, conversationProvider: () => provider, conversationProviders: () => [{ id: 'scripted', label: 'Scripted test provider', ready: true, detail: 'No network model', destination: provider.destination }] };
  let endpoint = new NativeReviewEndpoint('/fixture', dependencies), connected = false; const ports: any[] = [], onMessage = event();
  const api: any = { runtime: { id: extensionId, getURL: (path: string) => `chrome-extension://${extensionId}/${path}`, onMessage, lastError: undefined, sendMessage: vi.fn(async () => ({})), connectNative: () => {
    if (!connected) { connected = true; endpoint = new NativeReviewEndpoint('/fixture', dependencies); }
    const port: any = { onMessage: event(), onDisconnect: event(), postMessage: (message: unknown) => { void endpoint.dispatch(message).then(({ id, result }) => { const decoder = new NativeMessageDecoder((value) => port.onMessage.emit(value)); for (const frame of nativeResultFrames(id, result)) decoder.push(frame); }).catch((error) => port.onMessage.emit({ type: 'result', id: (message as any).id, ok: false, error: error.message })); }, disconnect: () => { endpoint.close(); connected = false; port.onDisconnect.emit(); } }; ports.push(port); return port;
  } }, tabs: { query: async () => [{ id: 7, url }] }, sidePanel: { open: async () => {} } };
  const worker = new ReviewDebtExtension(api, new NativeClient(api)); worker.choose({ id: 7, url });
  const dom = new JSDOM(await readFile(new URL('./panel.html', import.meta.url), 'utf8'), { url: api.runtime.getURL('panel.html'), runScripts: 'outside-only' }), w = dom.window;
  const sender = { id: extensionId, url: api.runtime.getURL('panel.html') };
  api.runtime.sendMessage = vi.fn(async (message) => { if (message.event) { onMessage.emit(message, { id: extensionId }); return {}; } try { return { ok: true, result: await worker.handle(message, sender) }; } catch (error) { return { ok: false, error: (error as Error).message }; } });
  Object.assign(w, { chrome: api, structuredClone, TextDecoder }); w.HTMLElement.prototype.scrollIntoView = () => {}; w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); }; w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  w.eval(await readFile(new URL('../../app/web/chat.js', import.meta.url), 'utf8')); w.eval(await readFile(new URL('../../app/web/review-workspace.js', import.meta.url), 'utf8')); w.eval(await readFile(new URL('./panel.js', import.meta.url), 'utf8'));
  const $ = (id: string) => w.document.getElementById(id) as HTMLInputElement;
  await vi.waitFor(() => expect($('selected-pr').textContent).toBe(url));
  const load = async () => { $('read-consent').checked = true; $('load-pr').click(); await vi.waitFor(() => expect($('chat-new')).not.toBeNull()); await vi.waitFor(() => expect($('chat-new').disabled).toBe(false)); };
  const question = async (text: string) => { $('chat-question').value = text; $('chat-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await vi.waitFor(() => expect($('chat-preview').hidden).toBe(false)); };
  const send = () => { $('chat-consent').checked = true; $('chat-consent').dispatchEvent(new w.Event('change')); $('chat-send').click(); };
  return { w, $, dom, load, question, send, modelRequests, api, githubCalls: () => githubCalls, block: (value: boolean) => { block = value; }, newHead: () => { head = 'd'.repeat(40); }, close: () => { worker.native.disconnect(); endpoint.close(); dom.window.close(); } };
}
describe('extension pane through the worker, native framing and conversation engine', () => {
  it('exposes the actual component graph, source drill-down and ontology in the GitHub pane', async () => {
    const t=await setup(),{$,w}=t;try{
      await t.load();await vi.waitFor(()=>expect(w.document.querySelector('#extension-review-workspace [data-review-node]')).not.toBeNull());
      await vi.waitFor(()=>expect(w.document.querySelector('[data-review-code]')!.textContent).not.toContain('Loading'));
      expect(w.document.querySelector('[data-review-files]')!.textContent).toContain('Changed files');
      (w.document.querySelector('[data-review-open-file]')as HTMLButtonElement).click();await vi.waitFor(()=>expect($('source-text').textContent.length).toBeGreaterThan(0));
      expect(w.document.querySelectorAll('svg [data-review-node]').length).toBe(1);expect(w.document.querySelectorAll('svg [data-review-arrow]').length).toBe(0);
      (w.document.querySelector('[data-review-tab="ontology"]')as HTMLButtonElement).click();await vi.waitFor(()=>expect(w.document.querySelector('[data-review-content]')!.textContent).toContain('Represented source vocabulary'));expect(t.modelRequests).toHaveLength(0);
    }finally{t.close();}
  });
  it('a source response delayed past disconnect cannot restore source or override the cleared pane',async()=>{
    const t=await setup(),{$}=t;try{await t.load();const original=t.api.runtime.sendMessage.getMockImplementation();let release!:(value:unknown)=>void;const waiting=new Promise((done)=>{release=done;});t.api.runtime.sendMessage.mockImplementation((message:any)=>message.operation==='chat'&&message.data.operation==='source'?waiting:original(message));
      $('view-after').click();$('disconnect').click();await vi.waitFor(()=>expect($('connection-status').textContent).toContain('Disconnected'));release({ok:true,result:{path:'src/pay.ts',side:'after',ref:'b'.repeat(40),text:'PRIVATE_LATE_SOURCE'}});await Promise.resolve();await Promise.resolve();expect($('source-text').textContent).toBe('');expect($('connection-status').textContent).toContain('Disconnected');expect(t.modelRequests).toHaveLength(0);
    }finally{t.close();}
  });

  it('loads by consent, asks follow-ups, attaches files/selections/quotes/text, opens citations and deletes the local conversation', async () => {
    const t = await setup(), { $, w } = t;
    try {
      expect(t.githubCalls()).toBe(0); expect(t.modelRequests).toHaveLength(0); $('load-pr').click(); expect(t.githubCalls()).toBe(0);
      await t.load(); expect(t.modelRequests).toHaveLength(0); expect($('initial-review').textContent).toContain('No prior model explanation');
      $('chat-new').click(); await vi.waitFor(() => expect($('chat-prepare').disabled).toBe(false)); $('attach-after').click();
      await t.question('Explain this entire file'); expect(t.modelRequests).toHaveLength(0); expect($('chat-preview').textContent).toContain('offline scripted test'); t.send();
      await vi.waitFor(() => expect(w.document.querySelectorAll('.chat-turn')).toHaveLength(1)); expect(t.modelRequests[0]!.sources[0]!.text).toContain('id + user'); expect(w.document.querySelector('#chat-transcript script')).toBeNull();
      (w.document.querySelector('[data-chat-citation]') as HTMLButtonElement).click(); await vi.waitFor(() => expect($('citation-dialog').hasAttribute('open')).toBe(true)); $('citation-close').click();
      for (let i = 0; i < 2; i++) { (w.document.querySelector('[data-chat-further]') as HTMLButtonElement).click(); await t.question('Explain further ' + i); t.send(); await vi.waitFor(() => expect(w.document.querySelectorAll('.chat-turn')).toHaveLength(i + 2)); }
      expect(t.modelRequests[2]!.messages.some((m) => m.role === 'assistant')).toBe(true);
      $('view-after').click(); await vi.waitFor(() => expect($('source-text').textContent).toContain('id + user')); const code = w.document.querySelector('.source-code-line')!, range = w.document.createRange(); range.setStart(code.firstChild!, 0); range.setEnd(code.firstChild!, 6); w.getSelection()!.removeAllRanges(); w.getSelection()!.addRange(range); $('attach-selection').click(); expect($('chat-attachments').textContent).toContain('lines 1–1');
      const answer = w.document.querySelector('.chat-answer')!, quote = w.document.createRange(); quote.setStart(answer.firstChild!, 0); quote.setEnd(answer.firstChild!, 12); w.getSelection()!.removeAllRanges(); w.getSelection()!.addRange(quote); (w.document.querySelector('[data-chat-quote]') as HTMLButtonElement).click(); expect($('chat-attachments').textContent).toContain('Quoted answer');
      $('chat-text').value = 'const extra = 1;'; $('chat-add-text').click(); const drop = new w.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(drop, 'dataTransfer', { value: { files: [{ name: 'more.py', size: 4, arrayBuffer: async () => new TextEncoder().encode('x=1\n').buffer }] } }); $('chat-drop').dispatchEvent(drop); await vi.waitFor(() => expect($('chat-attachments').textContent).toContain('more.py'));
      await t.question('Explain these explicit attachments'); expect($('chat-preview').textContent).toContain('not verified repository source'); expect(t.modelRequests).toHaveLength(3); t.send(); await vi.waitFor(() => expect(w.document.querySelectorAll('.chat-turn')).toHaveLength(4));
      $('chat-delete').click(); await vi.waitFor(() => expect($('chat-transcript').textContent).toContain('Start a conversation')); expect($('chat-threads').options).toHaveLength(1);
    } finally { t.close(); }
  });
  it('cancels/retries, refuses a new PR head and reconnects without reviving session-only conversations', async () => {
    const t = await setup(), { $, w } = t;
    try {
      await t.load(); $('chat-new').click(); await vi.waitFor(() => expect($('chat-prepare').disabled).toBe(false)); $('attach-after').click(); t.block(true); await t.question('Wait for cancellation'); t.send(); await vi.waitFor(() => expect(t.modelRequests).toHaveLength(1)); $('chat-cancel').click(); await vi.waitFor(() => expect($('chat-transcript').textContent).toContain('cancelled'));
      t.block(false); await t.question('Retry with the selected file'); t.send(); await vi.waitFor(() => expect(w.document.querySelectorAll('.chat-turn')).toHaveLength(2)); expect($('chat-transcript').textContent).toContain('The payment interface');
      t.newHead(); $('chat-question').value = 'Question after a new commit'; $('chat-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await vi.waitFor(() => expect($('chat-notice').textContent).toContain('new head/base')); expect(t.modelRequests).toHaveLength(2);
      $('disconnect').click(); await vi.waitFor(() => expect($('connection-status').textContent).toContain('Disconnected')); expect($('source-text').textContent).toBe(''); await t.load(); expect($('chat-threads').options).toHaveLength(1); expect($('chat-revision').textContent).toContain('dddddddddddd'); expect(t.modelRequests).toHaveLength(2);
    } finally { t.close(); }
  });
});
