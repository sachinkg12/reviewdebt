import type { ProviderFactory } from './registry.js';
import { createHttpProvider } from './http.js';
export const compatibleProvider: ProviderFactory = {
  id: 'local', label: 'Local model (OpenAI-compatible)',
  fromEnvironment: (env) => ({ id: 'local', model: env.LOCAL_MODEL ?? '', endpoint: env.LOCAL_MODEL_BASE_URL }),
  status: (c) => ({ id: 'local', label: 'Local model (OpenAI-compatible)', ready: !!c.model, detail: c.model ? `Model: ${c.model}` : 'Set LOCAL_MODEL. Supports a user-managed OpenAI-compatible server.' }),
  create: (config, request) => createHttpProvider(config, {
    endpoint: (c) => `${(c.endpoint ?? 'http://127.0.0.1:11434/v1').replace(/\/$/, '')}/chat/completions`, headers: () => ({ 'Content-Type': 'application/json' }),
    body: (c, input, system, output) => ({ model: c.model, messages: [{ role: 'system', content: system }, { role: 'user', content: input }], max_tokens: output, temperature: 0 }),
    read(value) {
      const data = value as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
      return { text: data.choices?.[0]?.message?.content ?? '', ...(data.usage ? { usage: { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens } } : {}) };
    },
  }, request),
};
