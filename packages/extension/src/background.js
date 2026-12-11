export function githubPr(value) {
  const url = new URL(value), match = url.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)(?:\/files)?\/?$/);
  if (url.origin !== 'https://github.com' || url.username || url.password || !match) throw new Error('Open a GitHub.com pull request and invoke ReviewDebt there.');
  return `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`;
}
export class NativeClient {
  constructor(api) { this.api = api; this.pending = new Map(); }
  connect() {
    if (this.port) return;
    const port = this.api.runtime.connectNative('org.reviewdebt.companion'); this.port = port;
    port.onMessage.addListener((message) => {
      const pending = this.pending.get(message?.id); if (!pending || pending.port !== port) return;
      try {
        if (message.type === 'chunk') {
          if (!Number.isSafeInteger(message.total) || message.total < 1 || message.total > 400 || message.index !== pending.chunks.length || typeof message.chunk !== 'string' || message.chunk.length > 64000 || pending.total && pending.total !== message.total) throw new Error('Invalid native result chunks.');
          pending.total = message.total; pending.chunks.push(message.chunk); pending.bytes += message.chunk.length; if (pending.bytes > 16000000) throw new Error('Native result exceeded its limit.'); return;
        }
        if (message.type === 'end') { if (pending.total !== pending.chunks.length) throw new Error('Incomplete native result.'); message = JSON.parse(pending.chunks.join('')); }
        if (message.type !== 'result' || message.id !== pending.id || typeof message.ok !== 'boolean') throw new Error('Invalid native result.');
        clearTimeout(pending.timer); this.pending.delete(message.id); if (message.ok) pending.resolve(message.result); else pending.reject(new Error(String(message.error || 'Companion operation failed.')));
      } catch { clearTimeout(pending.timer); this.pending.delete(pending.id); pending.reject(new Error('The companion returned an invalid or oversized result.')); }
    });
    port.onDisconnect.addListener(() => { void this.api.runtime.lastError; if (this.port === port) this.port = undefined; for (const [id, value] of this.pending) if (value.port === port) { clearTimeout(value.timer); value.reject(new Error('Local companion disconnected. Inspect the reviewed installation and reconnect.')); this.pending.delete(id); } });
  }
  request(operation, data) {
    this.connect(); const id = crypto.randomUUID();
    if (this.pending.size >= 16) return Promise.reject(new Error('Too many pending companion requests.'));
    return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Companion request timed out. Refresh its status before retrying; a model call might already have been sent.')); }, 610000);
      this.pending.set(id, { id, resolve, reject, timer, chunks: [], bytes: 0, port: this.port }); try { this.port.postMessage({ id, operation, data }); } catch { clearTimeout(timer); this.pending.delete(id); reject(new Error('Could not communicate with the local companion.')); }
    });
  }
  disconnect() { const port = this.port; this.port = undefined; for (const value of this.pending.values()) { clearTimeout(value.timer); value.reject(new Error('Companion disconnected by the user.')); } this.pending.clear(); port?.disconnect(); }
}
export class ReviewDebtExtension {
  constructor(api, native = new NativeClient(api)) { this.api = api; this.native = native; this.context = undefined; }
  async validateContext() {
    const context = this.context; if (!context) throw new Error('Invoke ReviewDebt on the selected GitHub PR first.');
    const active = (await this.api.tabs.query({ active: true, currentWindow: true }))[0];
    if (!active || active.id !== context.tabId || !active.url || githubPr(active.url) !== context.url) throw new Error('The active tab or PR changed. Invoke ReviewDebt on that PR again; earlier context was not reused.');
    return context;
  }
  choose(tab, attachment) {
    if (!tab?.id || !tab.url) throw new Error('No usable selected tab.'); const url = githubPr(tab.url), previous = this.context;
    if (previous?.activeThread && previous.analysisId) void this.native.request('chat', { operation: 'cancel', analysisId: previous.analysisId, conversationId: previous.activeThread }).catch(() => {});
    this.context = { tabId: tab.id, url, attachment };
    void this.api.sidePanel.open({ tabId: tab.id });
    void this.api.runtime.sendMessage({ event: 'reviewdebt-context-changed' }).catch(() => {});
  }
  async handle(message, sender) {
    if (sender?.id !== this.api.runtime.id || sender.url !== this.api.runtime.getURL('panel.html')) throw new Error('Only the packaged side panel can request companion operations.');
    if (message?.operation === 'disconnect') { this.native.disconnect(); if (this.context) { this.context.analysisId = undefined; this.context.activeThread = undefined; this.context.attachment = undefined; this.context.selectionError = undefined; } return { disconnected: true }; }
    const context = await this.validateContext();
    if (message?.operation === 'view') return { url: context.url, attachment: context.attachment, analysisId: context.analysisId, selectionError: context.selectionError };
    if (message?.operation === 'load-pr') {
      if (message.readConsent !== true) throw new Error('Confirm loading this PR into the local companion.');
      const result = await this.native.request('load-pr', { url: context.url, readConsent: true, report: message.report });
      if (context !== this.context) throw new Error('The selected PR changed while loading.'); await this.validateContext(); context.analysisId = result.analysis.id; context.attachment = undefined; context.selectionError = undefined; return result;
    }
    if (message?.operation === 'review-view') {
      if (!context.analysisId || message.data?.analysisId !== context.analysisId) throw new Error('Load this PR before inspecting its review.');
      if (!['overview', 'graph', 'files', 'findings', 'ontology', 'decision', 'tracking'].includes(message.data?.section)) throw new Error('Unsupported review-view operation.');
      const result = await this.native.request('review-view', message.data);
      if (context !== this.context) throw new Error('The selected PR changed.'); await this.validateContext(); return result;
    }
    if (message?.operation === 'chat') {
      if (!context.analysisId || message.data?.analysisId !== context.analysisId) throw new Error('Load this PR before using its conversation.');
      const allowed = new Set(['config', 'list', 'create', 'get', 'source', 'prepare', 'send', 'progress', 'cancel', 'delete']);
      if (!allowed.has(message.data?.operation)) throw new Error('Unsupported conversation operation.');
      const result = await this.native.request('chat', message.data); if (context !== this.context) throw new Error('The selected PR changed; the earlier result was not attached here.');
      await this.validateContext(); if (message.data.operation === 'prepare') context.activeThread = result.conversationId; return result;
    }
    throw new Error('Unsupported extension operation.');
  }
  register() {
    this.api.runtime.onInstalled.addListener(() => { this.api.contextMenus.create({ id: 'reviewdebt-selection', title: 'Ask ReviewDebt about selected code', contexts: ['selection'], documentUrlPatterns: ['https://github.com/*/*/pull/*'] }); });
    this.api.action.onClicked.addListener((tab) => { try { this.choose(tab); } catch { /* Unsupported pages are never captured. */ } });
    this.api.contextMenus.onClicked.addListener((info, tab) => {
      if (info.menuItemId !== 'reviewdebt-selection') return;
      try {
        this.choose(tab); const context = this.context;
        void this.api.scripting.executeScript({ target: { tabId: tab.id }, files: ['selection.js'] }).then((results) => {
          if (context !== this.context) return; const captured = results[0]?.result;
          if (captured?.url && githubPr(captured.url) === context.url && captured.attachment && JSON.stringify(captured.attachment).length <= 100000) context.attachment = captured.attachment;
          else if (typeof captured?.error === 'string') context.selectionError = captured.error.slice(0, 350);
          else if (typeof info.selectionText === 'string' && info.selectionText.length <= 64000) context.attachment = { kind: 'text', name: 'github-selection.txt', text: info.selectionText };
          void this.api.runtime.sendMessage({ event: 'reviewdebt-context-changed' }).catch(() => {});
        }).catch(() => {});
      } catch { /* No script runs outside an explicitly invoked supported PR. */ }
    });
    this.api.runtime.onMessage.addListener((message, sender, respond) => {
      if (message?.event) return false;
      void this.handle(message, sender).then((result) => respond({ ok: true, result })).catch((error) => respond({ ok: false, error: String(error.message).slice(0, 400) })); return true;
    });
  }
}
if (typeof chrome !== 'undefined') new ReviewDebtExtension(chrome).register();
