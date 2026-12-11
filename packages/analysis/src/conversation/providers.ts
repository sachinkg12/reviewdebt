import { boundedProviderJson } from '../adapters/providers/http-response.js';
import type { ProviderConfig, ProviderFactory } from '../adapters/providers/registry.js';
import { openAiProvider } from '../adapters/providers/openai.js';
import { anthropicProvider } from '../adapters/providers/anthropic.js';
import { compatibleProvider } from '../adapters/providers/compatible.js';
import type { ConversationProvider, ConversationProviderStatus, ConversationRequest } from './types.js';

export interface ConversationTransport {
  endpoint(config: ProviderConfig): string;
  headers(config: ProviderConfig): Record<string, string>;
  body(config: ProviderConfig, request: ConversationRequest, outputTokens: number): object;
  read(value: unknown): { text: string; usage?: { inputTokens: number; outputTokens: number } };
}
export interface ConversationProviderFactory {
  id: string; configuration: ProviderFactory; transport: ConversationTransport;
}
function endpointFor(factory: ConversationProviderFactory, config: ProviderConfig): URL {
  const endpoint = new URL(factory.transport.endpoint(config));
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) throw new Error('Model destinations require HTTPS; HTTP is allowed only for an explicitly configured loopback model.');
  return endpoint;
}
export class ConversationProviders {
  private readonly factories = new Map<string, ConversationProviderFactory>();
  constructor(factories: ConversationProviderFactory[] = []) { for (const factory of factories) this.register(factory); }
  register(factory: ConversationProviderFactory): this { if (!factory.id || this.factories.has(factory.id)) throw new Error('Duplicate or empty conversation provider.'); this.factories.set(factory.id, factory); return this; }
  statuses(env: NodeJS.ProcessEnv = process.env): ConversationProviderStatus[] {
    return [...this.factories.values()].map((factory) => { const config = factory.configuration.fromEnvironment(env), status = factory.configuration.status(config); let destination = '';
      try { destination = endpointFor(factory, config).toString(); } catch { return { ...status, ready: false, detail: 'The configured destination is not allowed.', destination: '' }; }
      return { ...status, destination: `${destination} · ${config.model || '(model not configured)'}` };
    });
  }
  create(id: string, env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): ConversationProvider {
    const factory = this.factories.get(id); if (!factory) throw new Error('This provider does not implement conversational answers.');
    // Reuse configuration/readiness semantics without coupling chat to report output.
    const config = factory.configuration.fromEnvironment(env), status = factory.configuration.status(config); if (!status.ready) throw new Error(status.detail);
    const endpoint = endpointFor(factory, config), destination = `${endpoint.toString()} · ${config.model}`;
    return { id: `${id}/${config.model}`, destination, async answer(input, invocation) {
      const signal = AbortSignal.any([invocation.signal, AbortSignal.timeout(invocation.timeoutMs)]);
      const response = await request(endpoint.toString(), { method: 'POST', headers: factory.transport.headers(config), body: JSON.stringify(factory.transport.body(config, input, invocation.maxOutputTokens)), signal, redirect: 'error' });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`Conversation provider returned HTTP ${response.status}.`); }
      const output = factory.transport.read(await boundedProviderJson(response));
      let text = output.text.trim(); if (text.startsWith('```') && text.endsWith('```')) text = text.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
      let answer: Record<string, unknown>; try { answer = JSON.parse(text) as Record<string, unknown>; } catch { throw new Error('Provider returned a malformed conversation answer; no response text was included in the error.'); }
      // Token accounting comes from the envelope, never model-written JSON.
      return { answer: answer.answer as string, citations: answer.citations as never, unknowns: answer.unknowns as never, ...(output.usage ? { usage: output.usage } : {}) };
    } };
  }
}
const openaiTransport: ConversationTransport = {
  endpoint: () => 'https://api.openai.com/v1/responses', headers: (c) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${c.apiKey}` }),
  body: (c, r, output) => ({ model: c.model, instructions: r.instructions, input: r.messages, max_output_tokens: output, store: false }),
  read(value) { const data = value as { output?: { content?: { type: string; text?: string }[] }[]; usage?: { input_tokens: number; output_tokens: number } };
    return { text: data.output?.flatMap((v) => v.content ?? []).filter((v) => v.type === 'output_text').map((v) => v.text ?? '').join('\n') ?? '', ...(data.usage ? { usage: { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } } : {}) }; },
};
const anthropicTransport: ConversationTransport = {
  endpoint: () => 'https://api.anthropic.com/v1/messages', headers: (c) => ({ 'Content-Type': 'application/json', 'x-api-key': c.apiKey!, 'anthropic-version': '2023-06-01' }),
  body: (c, r, output) => ({ model: c.model, system: r.instructions, messages: r.messages, max_tokens: output }),
  read(value) { const data = value as { content?: { type: string; text?: string }[]; usage?: { input_tokens: number; output_tokens: number } };
    return { text: data.content?.filter((v) => v.type === 'text').map((v) => v.text ?? '').join('\n') ?? '', ...(data.usage ? { usage: { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } } : {}) }; },
};
const compatibleTransport: ConversationTransport = {
  endpoint: (c) => `${(c.endpoint ?? 'http://127.0.0.1:11434/v1').replace(/\/$/, '')}/chat/completions`, headers: () => ({ 'Content-Type': 'application/json' }),
  body: (c, r, output) => ({ model: c.model, messages: [{ role: 'system', content: r.instructions }, ...r.messages], max_tokens: output }),
  read(value) { const data = value as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
    return { text: data.choices?.[0]?.message?.content ?? '', ...(data.usage ? { usage: { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens } } : {}) }; },
};
export const defaultConversationProviders = new ConversationProviders([
  { id: 'openai', configuration: openAiProvider, transport: openaiTransport },
  { id: 'anthropic', configuration: anthropicProvider, transport: anthropicTransport },
  { id: 'local', configuration: compatibleProvider, transport: compatibleTransport },
]);
