import { endianness } from 'node:os';
import type { Readable, Writable } from 'node:stream';
import { ReviewWorkspace } from './workspace.js';
import { ConversationController } from './conversations.js';
import { ReviewViewController } from './review-views.js';
import type { AppDependencies } from './server.js';

export class NativeMessageDecoder {
  private buffer = Buffer.alloc(0);
  constructor(private readonly receive: (value: unknown) => void, private readonly maxBytes = 5000000) {}
  push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const size = endianness() === 'LE' ? this.buffer.readUInt32LE(0) : this.buffer.readUInt32BE(0);
      if (size < 1 || size > this.maxBytes) throw new Error('Invalid or oversized native message.');
      if (this.buffer.length < size + 4) break;
      const bytes = this.buffer.subarray(4, size + 4); this.buffer = this.buffer.subarray(size + 4); this.receive(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    }
    if (this.buffer.length > this.maxBytes + 4) throw new Error('Native message buffer exceeded its limit.');
  }
  finish(): void { if (this.buffer.length) throw new Error('Incomplete native message.'); }
}
export function encodeNativeMessage(value: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(value)); if (bytes.length > 1000000) throw new Error('Native output frame exceeds its bound.');
  const header = Buffer.alloc(4); if (endianness() === 'LE') header.writeUInt32LE(bytes.length); else header.writeUInt32BE(bytes.length); return Buffer.concat([header, bytes]);
}
export function nativeResultFrames(id: string, result: unknown): Buffer[] {
  const value = { type: 'result', id, ok: true, result }, serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) <= 900000) return [encodeNativeMessage(value)];
  if (Buffer.byteLength(serialized) > 16000000) throw new Error('Native result exceeds the bounded client payload.');
  const chunks = Math.ceil(serialized.length / 64000), frames: Buffer[] = [];
  for (let index = 0; index < chunks; index++) frames.push(encodeNativeMessage({ type: 'chunk', id, index, total: chunks, chunk: serialized.slice(index * 64000, (index + 1) * 64000) }));
  frames.push(encodeNativeMessage({ type: 'end', id, ok: true })); return frames;
}
export function assertNativeOrigin(origin: string, extensionId: string): void {
  if (!/^[a-p]{32}$/.test(extensionId) || ![ `chrome-extension://${extensionId}`, `chrome-extension://${extensionId}/` ].includes(origin)) throw new Error('Native host rejected the extension origin.');
}
export class NativeReviewEndpoint {
  readonly workspace: ReviewWorkspace;
  readonly conversations: ConversationController;
  readonly views: ReviewViewController;
  constructor(repo: string, dependencies: AppDependencies = {}) {
    this.workspace = new ReviewWorkspace(repo, dependencies);
    this.views = new ReviewViewController(this.workspace);
    this.conversations = new ConversationController(repo, (id) => this.workspace.analyses.get(id), (a) => this.workspace.scopes.get(a.id) ?? 'local', { ...dependencies, conversationReader: dependencies.conversationReader ?? this.workspace.reader, assertCurrentRevision: dependencies.assertCurrentRevision ?? ((a) => this.workspace.current(a)) });
  }
  async dispatch(value: unknown): Promise<{ id: string; result: unknown }> {
    const message = value as { id?: string; operation?: string; data?: Record<string, unknown> };
    if (!message || typeof message.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(message.id) || !message.data || typeof message.data !== 'object' || Array.isArray(message.data)) throw new Error('Invalid native request.');
    const operations = new Map<string, () => Promise<unknown>>([
      ['status', () => this.conversations.dispatch('config', {})],
      ['load-pr', async () => { if (message.data!.readConsent !== true) throw new Error('Confirm loading the PR into this local companion.'); if (typeof message.data!.url !== 'string') throw new Error('Provide a PR URL.'); const loaded = await this.workspace.loadPullRequest(message.data!.url, message.data!.report); return { analysis: this.workspace.publicAnalysis(loaded.analysis), reportStatus: loaded.reportStatus }; }],
      ['review-view', () => { const data = message.data!; return this.views.dispatch(String(data.section), data); }],
      ['chat', () => { const data = message.data!; if (typeof data.operation !== 'string') throw new Error('Provide a conversation operation.'); return this.conversations.dispatch(data.operation, data); }],
    ]);
    const handler = operations.get(String(message.operation)); if (!handler) throw new Error('Unsupported native operation.'); return { id: message.id, result: await handler() };
  }
  close(): void { this.workspace.close(); this.conversations.service.cancelAll(); }
}
export async function runNativeHost(endpoint: NativeReviewEndpoint, input: Readable, output: Writable): Promise<void> {
  let pending = 0, stopped = false;
  const write = (frame: Buffer) => { if (!stopped) output.write(frame); };
  const decoder = new NativeMessageDecoder((value) => {
    if (pending >= 16) { const id = typeof (value as { id?: unknown })?.id === 'string' ? (value as { id: string }).id.slice(0, 80) : 'invalid'; write(encodeNativeMessage({ type: 'result', id, ok: false, error: 'Too many pending requests.' })); return; }
    pending++;
    void endpoint.dispatch(value).then(({ id, result }) => { for (const frame of nativeResultFrames(id, result)) write(frame); }).catch((error) => {
      const id = typeof (value as { id?: unknown })?.id === 'string' ? (value as { id: string }).id.slice(0, 80) : 'invalid'; write(encodeNativeMessage({ type: 'result', id, ok: false, error: error instanceof Error ? error.message.slice(0, 350) : 'Native operation failed.' }));
    }).finally(() => { pending--; });
  });
  await new Promise<void>((resolve, reject) => {
    input.on('data', (chunk: Buffer) => { try { decoder.push(Buffer.from(chunk)); } catch { stopped = true; endpoint.close(); reject(new Error('Invalid native framing. Source and credentials were not logged.')); } });
    input.once('end', () => { stopped = true; endpoint.close(); try { decoder.finish(); resolve(); } catch (error) { reject(error); } });
    input.once('error', (error) => { stopped = true; endpoint.close(); reject(error); }); output.once('error', () => { stopped = true; endpoint.close(); resolve(); });
  });
}
