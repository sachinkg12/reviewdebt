import { describe, expect, it, vi } from 'vitest';
import { ProviderRegistry } from '../adapters/providers/registry.js';
import { makeConfiguredProvider } from '../adapters/providers/index.js';
import { analysis, answer } from './helpers.js';
const a = analysis({ 'src/x.ts': 'export const x=0;' }, { 'src/x.ts': 'export const x=1;' });
const unit = { ...a.plan.units[0]!, evidenceIds: [...a.plan.units[0]!.evidenceIds, 'pr:title'] };
describe('provider registry and HTTP transports', () => {
  it('registers a provider without changing the engine or built-in transport selection', async () => {
    const registry = new ProviderRegistry().register({ id: 'custom', label: 'Custom', fromEnvironment: () => ({ id: 'custom', model: 'example' }), status: () => ({ id: 'custom', label: 'Custom', ready: true, detail: 'Configured' }), create: () => ({ id: 'custom/example', explain: async (u) => answer(u) }) });
    expect((await registry.create({ id: 'custom', model: 'example' }).explain(unit)).summary).toContain('Excerpt');
    expect(() => registry.register(registry.list()[0]!)).toThrow('Duplicate');
  });
  it('keeps instructions separate, applies invocation limits, and reads provider usage', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ output: [{ content: [{ type: 'output_text', text: JSON.stringify(answer(unit)) }] }], usage: { input_tokens: 123, output_tokens: 45 } }), { status: 200 }));
    const provider = makeConfiguredProvider({ id: 'openai', model: 'explicit-model', apiKey: 'test-key' }, undefined, request as typeof fetch);
    const result = await provider.explain(unit, { maxOutputTokens: 700 });
    const init = request.mock.calls[0]![1] as RequestInit, body = JSON.parse(String(init.body));
    expect(body.max_output_tokens).toBe(700); expect(body.store).toBe(false); expect(body.input).toBe(unit.payload);
    expect(body.instructions).toContain('untrusted data'); expect(result.usage).toEqual({ inputTokens: 123, outputTokens: 45 });
  });
  it('classifies HTTP rate limits as retryable without exposing response bodies or keys', async () => {
    const provider = makeConfiguredProvider({ id: 'anthropic', model: 'explicit-model', apiKey: 'test-secret' }, undefined,
      (async () => new Response('private provider body', { status: 429, headers: { 'retry-after': '1' } })) as typeof fetch);
    await expect(provider.explain(unit)).rejects.toMatchObject({ retryable: true, retryAfterMs: 1000 });
    await expect(provider.explain(unit)).rejects.not.toThrow('test-secret');
  });
  it('rejects credentials embedded in compatible endpoints', () => {
    expect(() => makeConfiguredProvider({ id: 'local', model: 'example', endpoint: 'https://user:password@example.invalid/v1' })).toThrow('embedded credentials');
  });
});
