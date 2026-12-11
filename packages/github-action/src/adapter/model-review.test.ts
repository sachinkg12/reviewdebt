import { describe, expect, it } from 'vitest';
import type { ActionInputs } from '../inputs.js';
import { prepareModelReview } from './model-review.js';
const inputs = (provider: ActionInputs['llmProvider'] = 'openai') => ({ llmProvider: provider, llmModel: 'explicit-model', llmApiKey: 'test-secret', llmEndpoint: '' } as ActionInputs);
describe('Action model configuration', () => {
  it('requires an explicit provider and does not use incidental environment credentials', () => {
    expect(prepareModelReview(inputs('off'), { name: 'pull_request', repository: 'o/r', headRepository: 'o/r' }).notice!.status).toBe('disabled');
    expect(prepareModelReview({ ...inputs(), llmApiKey: '' }, { name: 'pull_request', repository: 'o/r', headRepository: 'o/r' }).notice!.status).toBe('unavailable');
  });
  it('skips forks, unknown head repositories, and pull_request_target before constructing a provider', () => {
    for (const event of [{ name: 'pull_request', repository: 'o/r', headRepository: 'fork/r' }, { name: 'pull_request', repository: 'o/r' }, { name: 'pull_request_target', repository: 'o/r', headRepository: 'o/r' }]) {
      const result = prepareModelReview(inputs(), event);
      expect(result.provider).toBeUndefined(); expect(result.notice!.status).toBe('skipped');
    }
  });
  it('allows an explicitly verified maintainer dispatch for a fork without making a request', () => {
    expect(prepareModelReview(inputs(), { name: 'workflow_dispatch', repository: 'o/r', headRepository: 'fork/r', verifiedDispatch: true }).provider!.id).toBe('openai/explicit-model');
    expect(prepareModelReview(inputs(), { name: 'workflow_dispatch', repository: 'o/r', headRepository: 'fork/r' }).notice!.status).toBe('skipped');
  });
  it('constructs the selected transport for a same-repository PR without making a request', () => {
    expect(prepareModelReview(inputs(), { name: 'pull_request', repository: 'o/r', headRepository: 'o/r' }).provider!.id).toBe('openai/explicit-model');
    expect(prepareModelReview(inputs('anthropic'), { name: 'pull_request', repository: 'o/r', headRepository: 'o/r' }).provider!.id).toBe('anthropic/explicit-model');
  });
});
