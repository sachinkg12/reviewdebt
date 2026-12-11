import { makeConfiguredProvider, defaultProviderRegistry } from '@reviewdebt/analysis';
import type { ExplanationProvider } from '@reviewdebt/analysis';
import type { ActionInputs } from '../inputs.js';

export interface ModelNotice { status: 'disabled' | 'skipped' | 'unavailable'; reason: string }
export function prepareModelReview(inputs: ActionInputs, event: {
  name: string; repository: string; headRepository?: string; verifiedDispatch?: boolean;
}): { provider?: ExplanationProvider; notice?: ModelNotice } {
  if (inputs.llmProvider === 'off') return { notice: { status: 'disabled', reason: 'Model review is off. Configure llm-provider, llm-model, and a provider secret to enable a semantic explanation.' } };
  const trustedDispatch = event.name === 'workflow_dispatch' && event.verifiedDispatch === true;
  if (!trustedDispatch && (event.name !== 'pull_request' || event.headRepository !== event.repository)) return { notice: { status: 'skipped', reason: 'Model review is skipped for fork PRs, unverifiable head repositories, and events other than pull_request or an explicitly requested maintainer dispatch. No model request was made.' } };
  try { return { provider: makeConfiguredProvider({ ...defaultProviderRegistry.list().find((f) => f.id === inputs.llmProvider)?.fromEnvironment(process.env), id: inputs.llmProvider, model: inputs.llmModel, apiKey: inputs.llmApiKey,
    endpoint: inputs.llmEndpoint || undefined, maxOutputTokens: inputs.llmMaxOutputTokens }) }; }
  catch { return { notice: { status: 'unavailable', reason: 'The selected provider configuration is missing or invalid. Structural analysis remains available; no model request was made.' } }; }
}
