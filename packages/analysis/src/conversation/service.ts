import { randomUUID } from 'node:crypto';
import { ModelBudget } from '../domain/budget.js';
import { defaultTokenCounters } from '../adapters/providers/tokenizers.js';
import type { ChangeAnalysis } from '../types.js';
import { ConversationRepository } from './storage.js';
import { conversationBinding, bindingKey, defaultConversationPolicy, assertText, assertNoKnownCredentials } from './policy.js';
import { acquireConversationSources, conversationHistory, sourceRequests, conversationRequest, requestText, includedSourceReader } from './context.js';
import { defaultConversationLimits } from './types.js';
import { defaultContextRetriever, type ConversationContextRetriever } from './retrieval.js';
import type { ConversationPolicy, ConversationProvider, ConversationSourceReader, ReviewConversation, ConversationPreview, PrepareConversationInput, ConversationLimits, ConversationRequest, ConversationAnswer, ConversationSource, ConversationProgress } from './types.js';

interface Prepared { preview: ConversationPreview; requests: ConversationRequest[]; provider: ConversationProvider; attachments: NonNullable<PrepareConversationInput['attachments']>; fanout: number }
export function validateConversationAnswer(value: unknown, sources: ConversationSource[]): ConversationAnswer {
  const a = value as ConversationAnswer;
  if (!a || typeof a.answer !== 'string' || !a.answer.trim() || !Array.isArray(a.citations) || a.citations.length > 40 || !Array.isArray(a.unknowns) || a.unknowns.length > 30 || a.unknowns.some((u) => typeof u !== 'string' || u.length > 1000) || Buffer.byteLength(JSON.stringify({ answer: a.answer, citations: a.citations, unknowns: a.unknowns })) > 6000) throw new Error('The model answer did not match the bounded conversation format.');
  for (const citation of a.citations) {
    const source = sources.find((s) => s.id === citation?.sourceId);
    if (!source || !Number.isSafeInteger(citation.startLine) || !Number.isSafeInteger(citation.endLine) || citation.startLine < source.startLine || citation.endLine < citation.startLine || citation.endLine > source.endLine) throw new Error('The model cited unavailable source or an invalid line range. No answer was accepted.');
  }
  return { answer: a.answer, citations: a.citations.map(({ sourceId, startLine, endLine }) => ({ sourceId, startLine, endLine })), unknowns: [...a.unknowns], ...(a.usage ? { usage: a.usage } : {}) };
}
function limits(input: Partial<ConversationLimits> = {}): ConversationLimits {
  const value = { ...defaultConversationLimits, ...input };
  for (const [name, min, max] of [['inputBytes', 16000, 128000], ['maxRequests', 1, 200], ['outputTokens', 16, 8000], ['durationMs', 1000, 600000]] as const) if (!Number.isSafeInteger(value[name]) || value[name] < min || value[name] > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  // ModelBudget validates optional prices, token and dollar limits before any call.
  new ModelBudget({ ...value, maxOutputTokens: value.outputTokens, tokenCounter: defaultTokenCounters.create(value.tokenCounter ?? 'bytes') }); return value;
}
export class ConversationService {
  private readonly prepared = new Map<string, Prepared>();
  private readonly running = new Map<string, AbortController>();
  private readonly progress = new Map<string, ConversationProgress>();
  readonly policy: ConversationPolicy;
  constructor(readonly repository: ConversationRepository, private readonly provider: (id: string) => ConversationProvider, private readonly reader: ConversationSourceReader = includedSourceReader,
    policy: Partial<ConversationPolicy> = {}, private readonly now = () => Date.now(), private readonly retriever: ConversationContextRetriever = defaultContextRetriever) { this.policy = { ...defaultConversationPolicy, ...policy }; }
  async create(analysis: ChangeAnalysis, scope: string, providerId: string, options: { remember?: boolean; retentionDays?: number } = {}): Promise<ReviewConversation> {
    if (this.policy.allowedProviders && !this.policy.allowedProviders.includes(providerId)) throw new Error('This provider is excluded by trusted policy.');
    const provider = this.provider(providerId), days = options.retentionDays ?? 7;
    if (!Number.isSafeInteger(days) || days < 1 || days > 30) throw new Error('Conversation retention must be between 1 and 30 days.');
    if (options.remember && (!this.policy.allowRemember || !this.repository.canRemember)) throw new Error('Remembering conversations requires enabled encrypted persistence.');
    const thread: ReviewConversation = { version: 1, id: randomUUID(), revision: 0, binding: conversationBinding(analysis, scope), provider: provider.id, destination: provider.destination,
      title: analysis.title, turns: [], createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + (options.remember ? days * 86400000 : 12 * 3600000)).toISOString(), retention: options.remember ? 'remember' : 'session' };
    await this.repository.create(thread); return thread;
  }
  private checkBinding(thread: ReviewConversation, analysis: ChangeAnalysis, scope: string): void { if (bindingKey(thread.binding) !== bindingKey(conversationBinding(analysis, scope))) throw new Error('This conversation belongs to an earlier or different revision. Open a new conversation for the selected PR head.'); }
  async prepare(analysis: ChangeAnalysis, scope: string, conversationId: string, input: PrepareConversationInput): Promise<ConversationPreview> {
    const thread = await this.repository.get(conversationBinding(analysis, scope), conversationId); this.checkBinding(thread, analysis, scope);
    if (thread.pending && Date.parse(thread.pending.expiresAt) > this.now()) throw new Error('A question is already running in this conversation.');
    if (thread.turns.length >= this.policy.maxTurns || thread.turns.reduce((n, t) => n + t.accounting.requests, 0) >= 400) throw new Error('Conversation turn/request limit reached. Export or start a new thread.');
    if (this.policy.allowedProviders && !this.policy.allowedProviders.includes(thread.provider.split('/')[0]!)) throw new Error('The conversation provider is no longer allowed by trusted policy.');
    const provider = this.provider(thread.provider.split('/')[0]!);
    if (provider.id !== thread.provider || provider.destination !== thread.destination) throw new Error('The provider/model destination changed. Open a new conversation and review its destination.');
    assertText(input.question, 6000); if (!input.question.trim()) throw new Error('Write a question.');
    const prior = thread.turns.at(-1), attachments = structuredClone(input.attachments ?? prior?.attachments ?? []), mode = input.mode ?? prior?.mode ?? (attachments.length ? 'selected' : 'pr');
    if (!['selected', 'related', 'pr'].includes(mode)) throw new Error('Choose selected, related or PR context.');
    const budget = limits(input.limits), acquired = await acquireConversationSources(analysis, thread, attachments, mode, input.question, this.reader, this.policy, this.retriever), history = conversationHistory(thread, acquired.sources, mode, this.policy);
    if (Buffer.byteLength(JSON.stringify(thread)) + Buffer.byteLength(JSON.stringify({ attachments, sources: acquired.sources })) > 8000000) throw new Error('Conversation storage limit reached. Export or start a new thread.');
    const requests = sourceRequests(input.question, acquired.sources, history.messages, budget.inputBytes);
    for (const request of requests) assertNoKnownCredentials(requestText(request));
    const catalog = acquired.sources.map((s) => ({ ...s, text: '' }));
    const overhead = Buffer.byteLength(requestText(conversationRequest(input.question, catalog, history.messages, 'synthesis', []))) + 1500;
    const fanout = Math.min(20, Math.floor((budget.inputBytes - overhead) / 6500));
    if (requests.length > 1 && fanout < 2) throw new Error('Combining this file requires a larger input bound or a shorter question/history. No model request was made.');
    let maximumRequests = requests.length, count = requests.length;
    while (count > 1) { const full = Math.floor(count / fanout), rest = count % fanout; maximumRequests += full + (rest > 1 ? 1 : 0); count = full + (rest ? 1 : 0); }
    if (maximumRequests > budget.maxRequests) throw new Error(`The admitted whole-file/context request needs up to ${maximumRequests} calls; the limit is ${budget.maxRequests}. Increase it explicitly or select less source. No model request was made.`);
    if (thread.turns.reduce((n, t) => n + t.accounting.requests, 0) + maximumRequests > 400) throw new Error('This question would exceed the conversation request limit. Export or start a new thread.');
    const validator = new ModelBudget({ ...budget, maxOutputTokens: budget.outputTokens, tokenCounter: defaultTokenCounters.create(budget.tokenCounter ?? 'bytes') });
    for (const request of requests) if (!validator.reserve(requestText(request))) throw new Error(validator.usage.stopReason);
    const preview: ConversationPreview = { id: randomUUID(), conversationId, revision: thread.revision, binding: thread.binding, provider: provider.id, destination: provider.destination,
      question: input.question, mode, sources: acquired.sources, history: history.messages, instructions: requests[0]!.instructions,
      warnings: [...acquired.warnings, ...history.warnings, ...(requests.length > 1 ? ['All admitted source chunks must succeed before a consolidated whole-file answer is accepted. Synthesis also sends their model interpretations to the same destination.'] : []), 'Valid source references do not establish claim correctness. No project tests or application code are executed.'],
      sourceRequests: requests.length, maximumRequests, inputBytes: Math.max(...requests.map((r) => Buffer.byteLength(requestText(r)))), limits: budget, expiresAt: new Date(this.now() + 120000).toISOString(), sourcePayloads: requests.map((r) => r.messages.at(-1)!.content) };
    for (const [id, p] of this.prepared) if (Date.parse(p.preview.expiresAt) <= this.now() || p.preview.conversationId === conversationId) this.prepared.delete(id);
    if (this.prepared.size >= 10) throw new Error('Too many pending previews. Wait for their expiry or finish a question.');
    this.prepared.set(preview.id, { preview, requests, provider, attachments, fanout });
    const expiry = setTimeout(() => this.prepared.delete(preview.id), 120000); expiry.unref(); return structuredClone(preview);
  }
  getProgress(id: string): ConversationProgress { return this.progress.get(id) ?? { stage: 'done', completed: 0, total: 0, status: 'idle' }; }
  cancel(id: string): boolean { const controller = this.running.get(id); controller?.abort(); return !!controller; }
  cancelAll(): void { for (const controller of this.running.values()) controller.abort(); this.prepared.clear(); }
  async send(analysis: ChangeAnalysis, scope: string, previewId: string, consent: boolean, signal?: AbortSignal): Promise<ReviewConversation> {
    if (consent !== true) throw new Error('Confirm sending this exact prepared context to the displayed model destination.');
    const prepared = this.prepared.get(previewId); if (!prepared || Date.parse(prepared.preview.expiresAt) <= this.now()) throw new Error('Context preview expired. Prepare and inspect it again.');
    const { preview, requests, provider } = prepared, thread = await this.repository.get(conversationBinding(analysis, scope), preview.conversationId); this.checkBinding(thread, analysis, scope);
    if (this.running.has(thread.id) || thread.pending && Date.parse(thread.pending.expiresAt) > this.now()) throw new Error('A question is already running.');
    const current = this.provider(thread.provider.split('/')[0]!); if (current.id !== provider.id || current.destination !== provider.destination) throw new Error('Destination changed; prepare a new preview.');
    if (this.policy.allowedProviders && !this.policy.allowedProviders.includes(thread.provider.split('/')[0]!)) throw new Error('Provider is excluded by trusted policy.');
    if (thread.revision !== preview.revision) throw new Error('Conversation changed; prepare the question again.');
    const controller = new AbortController(), requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(preview.limits.durationMs), ...(signal ? [signal] : [])]);
    requestSignal.throwIfAborted();
    const pendingId = randomUUID(), active = await this.repository.update(thread.binding, thread.id, thread.revision, (value) => ({ ...value, pending: { id: pendingId, expiresAt: new Date(this.now() + preview.limits.durationMs + 5000).toISOString() } }));
    this.prepared.delete(previewId); this.running.set(thread.id, controller);
    const budget = new ModelBudget({ ...preview.limits, maxOutputTokens: preview.limits.outputTokens, tokenCounter: defaultTokenCounters.create(preview.limits.tokenCounter ?? 'bytes') });
    let completed = 0, final: ConversationAnswer | undefined, failure: string | undefined;
    const invoke = async (request: ConversationRequest) => {
      requestSignal.throwIfAborted(); const serialized = requestText(request);
      if (Buffer.byteLength(serialized) > preview.limits.inputBytes) throw new Error('A generated synthesis would exceed the admitted request bound.');
      if (!budget.reserve(serialized)) throw new Error(budget.usage.stopReason);
      this.progress.set(thread.id, { stage: request.phase, completed, total: preview.maximumRequests, status: 'running' });
      const answer = validateConversationAnswer(await provider.answer(request, { signal: requestSignal, maxOutputTokens: preview.limits.outputTokens, timeoutMs: Math.min(preview.limits.durationMs, 90000) }), request.sources);
      requestSignal.throwIfAborted(); budget.record(answer.usage); completed++; return answer;
    };
    try {
      let results: ConversationAnswer[] = []; for (const request of requests) results.push(await invoke(request));
      while (results.length > 1) {
        const merged: ConversationAnswer[] = [];
        for (let offset = 0; offset < results.length; offset += prepared.fanout) {
          const batch = results.slice(offset, offset + prepared.fanout);
          merged.push(batch.length === 1 ? batch[0]! : await invoke(conversationRequest(preview.question, preview.sources.map((s) => ({ ...s, text: '' })), preview.history, 'synthesis', batch)));
        } results = merged;
      } final = results[0];
    } catch { failure = requestSignal.aborted ? 'Question cancelled or timed out. Accepted earlier calls may have been billed; retrying can repeat them.' : budget.usage.stopReason ?? 'The model request failed or returned an invalid/unavailable answer. No final answer was accepted. Check provider setup, context bounds and citation validity.'; }
    finally { this.running.delete(thread.id); }
    const warnings = [...preview.warnings]; if (final && preview.sources.length && !final.citations.length) warnings.push('The answer supplied no citations; its source claims are unverified.');
    const updated = await this.repository.update(thread.binding, thread.id, active.revision, (value) => {
      if (value.pending?.id !== pendingId) throw new Error('The pending question changed; its result was not attached.');
      const { pending: _pending, ...rest } = value;
      return { ...rest, turns: [...value.turns, { id: pendingId, question: preview.question, mode: preview.mode, attachments: prepared.attachments, status: final ? 'complete' : requestSignal.aborted ? 'cancelled' : 'failed', answer: final, sources: preview.sources, warnings, accounting: budget.usage, failure, createdAt: new Date(this.now()).toISOString() }] };
    });
    this.progress.set(thread.id, { stage: 'done', completed, total: preview.maximumRequests, status: final ? 'complete' : requestSignal.aborted ? 'cancelled' : 'failed' }); return updated;
  }
  async delete(analysis: ChangeAnalysis, scope: string, id: string): Promise<void> { this.cancel(id); for (const [key, value] of this.prepared) if (value.preview.conversationId === id) this.prepared.delete(key); this.progress.delete(id); await this.repository.delete(conversationBinding(analysis, scope), id); }
}
