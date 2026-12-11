import type { ExplanationProvider } from '../../explain.js';
import { REVIEW_INSTRUCTIONS } from '../../domain/prompt.js';
import { validateExplanation } from '../../validation/explanation.js';
import type { ProviderConfig } from './registry.js';
import { boundedProviderJson } from './http-response.js';
import { assertReviewRequestSharing } from '../../domain/source-policy.js';
export class ProviderRequestError extends Error {
  constructor(message: string, readonly retryable = false, readonly retryAfterMs = 0) { super(message); this.name = 'ProviderRequestError'; }
}
export interface JsonTransport {
  endpoint(config: ProviderConfig): string;
  headers(config: ProviderConfig): Record<string, string>;
  body(config: ProviderConfig, payload: string, instructions: string, outputTokens: number): object;
  read(data: unknown): { text: string; usage?: { inputTokens: number; outputTokens: number } };
}
export function createHttpProvider(config: ProviderConfig, transport: JsonTransport, request: typeof fetch = fetch): ExplanationProvider {
  const endpoint = new URL(transport.endpoint(config));
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.protocol === 'http:' && !['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('Model endpoints require HTTPS; HTTP is allowed only for loopback models, without embedded credentials, a query, or a fragment.');
  const publicId = config.id === 'local' ? `${config.id}/${config.endpoint ?? 'http://127.0.0.1:11434/v1'}/${config.model}` : `${config.id}/${config.model}`;
  return { id: publicId, async explain(unit, invocation = {}) {
    assertReviewRequestSharing(unit,config.sourceSharingPolicy);
    const timeout = AbortSignal.timeout(invocation.timeoutMs ?? config.timeoutMs ?? 90000);
    const signal = invocation.signal ? AbortSignal.any([invocation.signal, timeout]) : timeout;
    let response: Response;
    try { response = await request(endpoint.toString(), { method: 'POST', redirect: 'error', signal, headers: transport.headers(config),
      body: JSON.stringify(transport.body(config, unit.payload, REVIEW_INSTRUCTIONS, invocation.maxOutputTokens ?? config.maxOutputTokens ?? 2000)) }); }
    catch (error) {
      if (invocation.signal?.aborted) throw new ProviderRequestError('Model request cancelled.');
      throw new ProviderRequestError(error instanceof Error && error.name === 'TimeoutError' ? 'Model request timed out.' : 'Model connection failed.', true);
    }
    if (!response.ok) {
      const retry = Number(response.headers.get('retry-after')); await response.body?.cancel().catch(()=>{});
      throw new ProviderRequestError(`${config.id} returned HTTP ${response.status}. No result was accepted.`, response.status === 429 || response.status >= 500, Number.isFinite(retry) ? Math.min(5000, Math.max(0, retry * 1000)) : 0);
    }
    const output = transport.read(await boundedProviderJson(response)); if (!output.text) throw new ProviderRequestError('Provider returned no explanation text.');
    const explanation = validateExplanation(output.text, unit, config.id, config.model);
    return { ...explanation, ...(output.usage ? { usage: output.usage } : {}) };
  } };
}
