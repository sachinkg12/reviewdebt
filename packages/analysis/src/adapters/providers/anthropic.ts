import type { ProviderFactory } from './registry.js';
import { createHttpProvider } from './http.js';
export const anthropicProvider: ProviderFactory = {
  id: 'anthropic', label: 'Claude',
  fromEnvironment: (env) => ({ id: 'anthropic', model: env.ANTHROPIC_MODEL ?? '', apiKey: env.ANTHROPIC_API_KEY }),
  status: (c) => ({ id: 'anthropic', label: 'Claude', ready: !!(c.model && c.apiKey), detail: c.model ? `Model: ${c.model}${c.apiKey ? '' : '; set ANTHROPIC_API_KEY.'}` : 'Set ANTHROPIC_API_KEY and ANTHROPIC_MODEL.' }),
  create: (config, request) => createHttpProvider(config, {
    endpoint: () => 'https://api.anthropic.com/v1/messages', headers: (c) => ({ 'Content-Type': 'application/json', 'x-api-key': c.apiKey!, 'anthropic-version': '2023-06-01' }),
    body: (c, input, system, output) => ({ model: c.model, system, messages: [{ role: 'user', content: input }], max_tokens: output }),
    read(value) {
      const data = value as { content?: { type: string; text?: string }[]; usage?: { input_tokens: number; output_tokens: number } };
      return { text: data.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n') ?? '',
        ...(data.usage ? { usage: { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } } : {}) };
    },
  }, request),
};
