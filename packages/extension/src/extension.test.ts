import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { NativeClient, ReviewDebtExtension, githubPr } from './background.js';
const id = 'a'.repeat(32), url = 'https://github.com/example/app/pull/42/files';
function event() { const listeners: ((...args: any[]) => any)[] = []; return { addListener: (fn: (...args: any[]) => any) => listeners.push(fn), emit: (...args: any[]) => listeners.forEach((fn) => fn(...args)), listeners }; }
function browser() {
  let tab = { id: 7, url };
  const port = { onMessage: event(), onDisconnect: event(), postMessage: vi.fn(), disconnect: vi.fn() };
  const api = { runtime: { id, getURL: (path: string) => `chrome-extension://${id}/${path}`, connectNative: vi.fn(() => port), sendMessage: vi.fn(async () => ({})), onMessage: event(), onInstalled: event(), lastError: undefined },
    tabs: { query: vi.fn(async () => [tab]) }, sidePanel: { open: vi.fn(async () => {}) }, scripting: { executeScript: vi.fn(async () => []) }, action: { onClicked: event() }, contextMenus: { create: vi.fn(), onClicked: event() } };
  return { api, port, setTab: (next: typeof tab) => { tab = next; } };
}
const sender = { id, url: `chrome-extension://${id}/panel.html` };
describe('least-privilege extension and isolated native connection', () => {
  it('opens and stages context without contacting a model/service, and requires explicit PR-read consent', async () => {
    const { api } = browser(), native = { request: vi.fn(async () => ({ analysis: { id: 'analysis' }, reportStatus: 'none' })), disconnect: vi.fn() }, extension = new ReviewDebtExtension(api, native);
    extension.register(); expect(native.request).not.toHaveBeenCalled(); expect(api.runtime.connectNative).not.toHaveBeenCalled();
    api.action.onClicked.emit({ id: 7, url }); const view = await extension.handle({ operation: 'view' }, sender); expect(view.url).toBe('https://github.com/example/app/pull/42'); expect(native.request).not.toHaveBeenCalled();
    await expect(extension.handle({ operation: 'load-pr', readConsent: false }, sender)).rejects.toThrow('Confirm'); expect(native.request).not.toHaveBeenCalled();
    await extension.handle({ operation: 'load-pr', readConsent: true }, sender); expect(native.request).toHaveBeenCalledTimes(1); expect(native.request.mock.calls[0]![0]).toBe('load-pr');
    await expect(extension.handle({ operation: 'chat', data: { operation: 'source', analysisId: 'another' } }, sender)).rejects.toThrow('Load this PR');
  });
  it('rejects a page-script sender, another tab/PR and arbitrary destinations while preserving no global site access', async () => {
    const { api, setTab } = browser(), native = { request: vi.fn(), disconnect: vi.fn() }, extension = new ReviewDebtExtension(api, native); extension.choose({ id: 7, url });
    await expect(extension.handle({ operation: 'view' }, { id, url: 'https://github.com/example/app/pull/42' })).rejects.toThrow('packaged side panel');
    setTab({ id: 7, url: 'https://github.com/example/app/pull/43' }); await expect(extension.handle({ operation: 'view' }, sender)).rejects.toThrow('changed');
    setTab({ id: 8, url }); await expect(extension.handle({ operation: 'view' }, sender)).rejects.toThrow('changed'); expect(native.request).not.toHaveBeenCalled();
    for (const value of ['https://github.com.evil.test/example/app/pull/42', 'https://github.com/example/app/issues/42', 'https://secret@github.com/example/app/pull/42', 'file:///private/source']) expect(() => githubPr(value)).toThrow();
  });
  it('reassembles bounded native chunks, handles explicit disconnect and refuses malformed result ordering', async () => {
    const { api, port } = browser(), client = new NativeClient(api);
    const pending = client.request('status', {}), requestId = port.postMessage.mock.calls[0]![0].id, value = JSON.stringify({ type: 'result', id: requestId, ok: true, result: { text: '世界🌎' } });
    port.onMessage.emit({ type: 'chunk', id: requestId, index: 0, total: 2, chunk: value.slice(0, 10) }); port.onMessage.emit({ type: 'chunk', id: requestId, index: 1, total: 2, chunk: value.slice(10) }); port.onMessage.emit({ type: 'end', id: requestId }); expect(await pending).toEqual({ text: '世界🌎' });
    const bad = client.request('status', {}), badId = port.postMessage.mock.calls.at(-1)![0].id; port.onMessage.emit({ type: 'chunk', id: badId, index: 1, total: 2, chunk: 'bad' }); await expect(bad).rejects.toThrow('invalid');
    const cancelled = client.request('status', {}); client.disconnect(); await expect(cancelled).rejects.toThrow('disconnected by the user'); expect(client.pending.size).toBe(0);
  });
  it.each(['before', 'after'])('captures a known GitHub %s diff cell only after explicit selection, retaining columns for source verification', async (side) => {
    const dom = new JSDOM(`<div data-path="src/pay.ts"><table><tr><td class="blob-num" data-line-number="10"></td><td class="blob-code ${side === 'before' ? 'blob-code-deletion' : 'blob-code-addition'}"><span class="blob-code-inner">const value = 1;</span></td></tr></table></div>`, { url, runScripts: 'outside-only' });
    try { const w = dom.window, text = w.document.querySelector('.blob-code-inner')!.firstChild!, range = w.document.createRange(); range.setStart(text, 6); range.setEnd(text, 11); w.getSelection()!.addRange(range);
      const result = w.eval(await readFile(new URL('./selection.js', import.meta.url), 'utf8')); expect(result.attachment).toEqual({ kind: 'selection', path: 'src/pay.ts', side, startLine: 10, endLine: 10, startColumn: 7, endColumn: 12, expectedText: 'value' });
    } finally { dom.window.close(); }
  });
  it('keeps unknown diff layouts as supplied text without inventing repository locations', async () => {
    const dom = new JSDOM('<p>unknown layout source</p>', { url, runScripts: 'outside-only' }); try { const w = dom.window, text = w.document.querySelector('p')!.firstChild!, range = w.document.createRange(); range.selectNodeContents(text); w.getSelection()!.addRange(range); const result = w.eval(await readFile(new URL('./selection.js', import.meta.url), 'utf8')); expect(result.attachment.kind).toBe('text'); expect(result.attachment.path).toBeUndefined(); } finally { dom.window.close(); }
  });
  it('rejects an oversized GitHub selection visibly rather than silently truncating it', async () => {
    const dom = new JSDOM('<p>' + 'x'.repeat(64001) + '</p>', { url, runScripts: 'outside-only' });
    try { const w = dom.window, range = w.document.createRange(); range.selectNodeContents(w.document.querySelector('p')!); w.getSelection()!.addRange(range); const value = w.eval(await readFile(new URL('./selection.js', import.meta.url), 'utf8')); expect(value.attachment).toBeUndefined(); expect(value.error).toContain('nothing was attached'); }
    finally { dom.window.close(); }
  });
  it('extracts consecutive multiline code without including GitHub line-number cells', async () => {
    const dom = new JSDOM('<div data-path="src/pay.ts"><table>' + [10, 11].map((line) => `<tr><td class="blob-num" data-line-number="${line}">${line}</td><td class="blob-code blob-code-addition"><span class="blob-code-inner">${line === 10 ? 'const first = 1;' : 'const second = 2;'}</span></td></tr>`).join('') + '</table></div>', { url, runScripts: 'outside-only' });
    try { const w = dom.window, cells = w.document.querySelectorAll('.blob-code-inner'), range = w.document.createRange(); range.setStart(cells[0]!.firstChild!, 6); range.setEnd(cells[1]!.firstChild!, 12); w.getSelection()!.addRange(range); const value = w.eval(await readFile(new URL('./selection.js', import.meta.url), 'utf8')); expect(value.attachment.expectedText).toBe('first = 1;\nconst second'); expect(value.attachment.startLine).toBe(10); expect(value.attachment.endLine).toBe(11); }
    finally { dom.window.close(); }
  });
  it('ships no persistent content scripts, host/storage/cookie/history grants or network-capable panel CSP', async () => {
    const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8')); expect(manifest.permissions).toEqual(['activeTab', 'sidePanel', 'scripting', 'contextMenus', 'nativeMessaging']);
    expect(manifest.host_permissions).toBeUndefined(); expect(manifest.content_scripts).toBeUndefined(); expect(manifest.externally_connectable).toBeUndefined(); expect(manifest.incognito).toBe('not_allowed'); expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
  });
});
