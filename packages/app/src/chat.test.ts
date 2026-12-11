import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { demoAnalysis } from './demo.js';
import { ConversationController } from './conversations.js';
import { ConversationRepository } from '@reviewdebt/analysis';
import type { ConversationRequest } from '@reviewdebt/analysis';

async function setup() {
  let analysis = demoAnalysis(), calls = 0; const requests: ConversationRequest[] = [];
  const controller = new ConversationController('/fixture', (id) => id === analysis.id ? analysis : undefined, () => 'fixture:PR1', { environment: {}, conversationRepository: new ConversationRepository(), conversationProviders: () => [{ id: 'scripted', label: 'Scripted test (not a live model)', destination: 'offline fixture', detail: 'No network request', ready: true }], conversationProvider: () => ({ id: 'scripted/model', destination: 'offline fixture', answer: async (request) => { calls++; requests.push(request); return { answer: 'The interface now requires a user. <img src=x onerror=alert(1)>', citations: request.sources.filter((s) => s.origin === 'repository').slice(0, 1).map((s) => ({ sourceId: s.id, startLine: s.startLine, endLine: s.startLine })), unknowns: ['This is a scripted interaction test.'] }; } }) });
  const dom = new JSDOM(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'), { url: 'http://127.0.0.1:4317', runScripts: 'outside-only' }), w = dom.window;
  (w as unknown as { structuredClone: typeof structuredClone }).structuredClone = structuredClone;
  w.HTMLElement.prototype.scrollIntoView = () => {}; w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); }; w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  (w as unknown as { TextDecoder: typeof TextDecoder }).TextDecoder = TextDecoder;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => { const data = init?.body ? JSON.parse(String(init.body)) : {};
    try { const value = url.startsWith('/api/chat/') ? await controller.dispatch(url.slice('/api/chat/'.length), data) : url === '/api/config' ? { repository: 'fixture', providers: [] } : analysis;
      return { ok: true, json: async () => value }; } catch (error) { return { ok: false, json: async () => ({ error: (error as Error).message }) }; }
  });
  w.fetch = fetch as never; w.eval(await readFile(new URL('../web/chat.js', import.meta.url), 'utf8')); w.eval(await readFile(new URL('../web/app.js', import.meta.url), 'utf8')); await vi.waitFor(() => expect(fetch).toHaveBeenCalled()); (w.document.getElementById('demo') as HTMLButtonElement).click();
  const $ = (id: string) => w.document.getElementById(id) as HTMLInputElement;
  await vi.waitFor(() => expect($('change-title').textContent).toBe(analysis.title)); $('open-chat').click();
  await vi.waitFor(() => expect(($('chat-new') as unknown as HTMLButtonElement).disabled).toBe(false));
  return { dom, w, $, fetch, requests, calls: () => calls, controller, setAnalysis: (next: typeof analysis) => { analysis = next; } };
}
describe('interactive PR chat with real context planning and scripted transport', () => {
  it('prepares exact file/range context without model calls, sends after consent and answers a follow-up with citations', async () => {
    const test = await setup(), { dom, w, $ } = test;
    try {
      expect(test.calls()).toBe(0); expect($('chat-remember').disabled).toBe(true); $('chat-new').click();
      await vi.waitFor(() => expect($('chat-prepare').disabled).toBe(false));
      // Source is already rendered through a factual caller citation.
      (w.document.querySelector('#static-review [data-plugin-ref]') as HTMLButtonElement).click();
      const after = w.document.querySelector('[data-source="after"]') as HTMLButtonElement; after.click();
      $('ask-start-line').value = '1'; $('ask-end-line').value = '2'; $('ask-line-range').click();
      expect($('chat-attachments').textContent).toContain('lines 1–2'); expect(test.calls()).toBe(0);
      $('chat-question').value = 'Why is this caller affected?'; $('chat-form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
      await vi.waitFor(() => expect($('chat-preview').hidden).toBe(false)); expect(test.calls()).toBe(0); expect($('chat-send').disabled).toBe(true);
      $('chat-consent').checked = true; $('chat-consent').dispatchEvent(new w.Event('change')); $('chat-send').click();
      await vi.waitFor(() => expect(test.calls()).toBe(1)); await vi.waitFor(() => expect($('chat-transcript').textContent).toContain('The interface now requires a user.'));
      expect($('chat-transcript').querySelector('img')).toBeNull(); expect(test.requests[0]!.sources.every((s) => s.path === 'src/checkout/submit.ts')).toBe(true);
      (w.document.querySelector('[data-chat-citation]') as HTMLButtonElement).click(); expect($('source-dialog').hasAttribute('open')).toBe(true); expect(w.document.querySelector('.source-highlight')).not.toBeNull();
      (w.document.querySelector('#source-dialog .close') as HTMLButtonElement).click();
      (w.document.querySelector('[data-chat-further]') as HTMLButtonElement).click(); $('chat-form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
      await vi.waitFor(() => expect($('chat-preview').hidden).toBe(false)); $('chat-consent').checked = true; $('chat-consent').dispatchEvent(new w.Event('change')); $('chat-send').click();
      await vi.waitFor(() => expect(test.calls()).toBe(2)); await vi.waitFor(() => expect(w.document.querySelectorAll('.chat-turn')).toHaveLength(2)); expect(test.requests[1]!.messages.some((m) => m.role === 'assistant')).toBe(true);
    } finally { dom.window.close(); }
  });
  it('attaches selected source columns, pasted text and dropped files as explicit inspectable context', async () => {
    const test = await setup(), { dom, w, $ } = test;
    try {
      (w.document.querySelector('#static-review [data-plugin-ref]') as HTMLButtonElement).click(); (w.document.querySelector('[data-source="after"]') as HTMLButtonElement).click();
      const code = w.document.querySelector('.source-code-line')!, range = w.document.createRange(); range.setStart(code.firstChild!, 0); range.setEnd(code.firstChild!, 6); const selection = w.getSelection()!; selection.removeAllRanges(); selection.addRange(range); $('ask-selection').click();
      expect($('chat-attachments').textContent).toContain('lines 1–1');
      $('chat-text').value = 'const supplied = "世界🌎";'; $('chat-add-text').click();
      const event = new w.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: { files: [{ name: 'more.py', size: 9, arrayBuffer: async () => new TextEncoder().encode('value = 1').buffer }] } }); $('chat-drop').dispatchEvent(event);
      await vi.waitFor(() => expect($('chat-attachments').textContent).toContain('more.py')); expect(test.calls()).toBe(0);
      (w.document.querySelector('[data-remove-context="0"]') as HTMLButtonElement).click(); expect($('chat-attachments').textContent).not.toContain('lines 1–1');
      $('chat-new').click(); await vi.waitFor(() => expect($('chat-prepare').disabled).toBe(false)); $('chat-question').value = 'Explain these examples'; $('chat-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect($('chat-preview').hidden).toBe(false)); expect($('chat-preview').textContent).toContain('not verified repository source'); expect(test.calls()).toBe(0);
    } finally { dom.window.close(); }
  });
});
