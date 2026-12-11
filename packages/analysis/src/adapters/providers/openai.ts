import type { ProviderFactory } from './registry.js';
import { createHttpProvider } from './http.js';
export const openAiProvider: ProviderFactory = {
  id: 'openai', label: 'OpenAI',
  fromEnvironment: (env) => ({ id: 'openai', model: env.OPENAI_MODEL ?? '', apiKey: env.OPENAI_API_KEY }),
  status: (c) => ({ id: 'openai', label: 'OpenAI', ready: !!(c.model && c.apiKey), detail: c.model ? `Model: ${c.model}${c.apiKey ? '' : '; set OPENAI_API_KEY.'}` : 'Set OPENAI_API_KEY and OPENAI_MODEL.' }),
  create: (config, request) => createHttpProvider(config, {
    endpoint: () => 'https://api.openai.com/v1/responses', headers: (c) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${c.apiKey}` }),
    body: (c, input, instructions, output) => ({ model: c.model, instructions, input, max_output_tokens: output, store: false }),
    read(value) {
      const data = value as { output?: { content?: { type: string; text?: string }[] }[]; usage?: { input_tokens: number; output_tokens: number } };
      return { text: data.output?.flatMap((o) => o.content ?? []).filter((c) => c.type === 'output_text').map((c) => c.text ?? '').join('\n') ?? '',
        ...(data.usage ? { usage: { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } } : {}) };
    },
  }, request),
};
