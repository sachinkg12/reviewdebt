import { describe, it, expect, vi } from 'vitest';
import { applyLabels } from './labels.js';

vi.mock('@actions/core', () => ({
  warning: vi.fn(),
}));

function makeOctokit(opts: { error?: { status?: number } } = {}) {
  const addLabelsMock = vi.fn(async () => {
    if (opts.error) {
      const e: Error & { status?: number } = new Error('denied');
      e.status = opts.error.status ?? 403;
      throw e;
    }
    return { data: [] };
  });
  return {
    octokit: { issues: { addLabels: addLabelsMock } },
    addLabelsMock,
  };
}

describe('applyLabels', () => {
  it('is a no-op when labels is empty (no API call)', async () => {
    const { octokit, addLabelsMock } = makeOctokit();
    const r = await applyLabels({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      labels: [],
    });
    expect(r.applied).toBe(false);
    expect(r.permissionDenied).toBe(false);
    expect(addLabelsMock).not.toHaveBeenCalled();
  });

  it('calls addLabels and reports applied=true on success', async () => {
    const { octokit, addLabelsMock } = makeOctokit();
    const r = await applyLabels({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      labels: ['review-debt'],
    });
    expect(r.applied).toBe(true);
    expect(r.permissionDenied).toBe(false);
    expect(addLabelsMock).toHaveBeenCalledTimes(1);
  });

  it('reports permissionDenied=true on 403 (and never throws)', async () => {
    const { octokit } = makeOctokit({ error: { status: 403 } });
    const r = await applyLabels({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      labels: ['review-debt'],
    });
    expect(r.applied).toBe(false);
    expect(r.permissionDenied).toBe(true);
  });

  it('reports applied=false but permissionDenied=false on a generic error', async () => {
    const { octokit } = makeOctokit({ error: { status: 500 } });
    const r = await applyLabels({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      labels: ['review-debt'],
    });
    expect(r.applied).toBe(false);
    expect(r.permissionDenied).toBe(false);
  });
});
