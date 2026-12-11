import { describe, it, expect, vi } from 'vitest';
import { upsertReviewDebtComment } from './comment-upsert.js';

vi.mock('@actions/core', () => ({
  warning: vi.fn(),
}));

const MARKER = '<!-- reviewdebt-report -->';

interface FakeOpts {
  existing?: Array<{ id: number; body: string | null; user?: { login: string } }>;
  listError?: { status?: number };
  createError?: { status?: number };
  updateError?: { status?: number };
}

function rejectWith(status: number): never {
  const e: Error & { status?: number } = new Error('denied');
  e.status = status;
  throw e;
}

function makeOctokit(opts: FakeOpts) {
  const createMock = vi.fn(async () => {
    if (opts.createError) rejectWith(opts.createError.status ?? 403);
    return { data: { id: 9999 } };
  });
  const updateMock = vi.fn(async () => {
    if (opts.updateError) rejectWith(opts.updateError.status ?? 403);
    return { data: { id: opts.existing?.[0]?.id ?? 0 } };
  });
  const paginateMock = vi.fn(async () => {
    if (opts.listError) rejectWith(opts.listError.status ?? 403);
    return (opts.existing ?? []).map((c) => ({ user: { login: 'github-actions[bot]' }, ...c }));
  });
  return {
    octokit: {
      paginate: paginateMock,
      issues: {
        listComments: 'list' as unknown,
        createComment: createMock,
        updateComment: updateMock,
      },
    },
    createMock,
    updateMock,
    paginateMock,
  };
}

const body = `${MARKER}\n**ReviewDebt: 30 / 100**\n${MARKER}\n`;

describe('upsertReviewDebtComment', () => {
  it('ignores a copied marker in another author’s comment', async () => {
    const { octokit, createMock, updateMock } = makeOctokit({ existing: [{ id: 7, body, user: { login: 'someone-else' } }] });
    await upsertReviewDebtComment({ octokit: octokit as never, owner: 'o', repo: 'r', prNumber: 1, body, mode: 'upsert' });
    expect(createMock).toHaveBeenCalledTimes(1); expect(updateMock).not.toHaveBeenCalled();
  });
  it('mode=off makes zero API calls', async () => {
    const { octokit, createMock, updateMock, paginateMock } = makeOctokit({});
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'off',
    });
    expect(r).toEqual({ posted: false, updatedExisting: false, permissionDenied: false });
    expect(createMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(paginateMock).not.toHaveBeenCalled();
  });

  it('mode=append always creates and never lists', async () => {
    const { octokit, createMock, updateMock, paginateMock } = makeOctokit({
      existing: [{ id: 7, body: `${MARKER}\nstale\n${MARKER}\n` }],
    });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'append',
    });
    expect(r.posted).toBe(true);
    expect(r.updatedExisting).toBe(false);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(updateMock).not.toHaveBeenCalled();
    expect(paginateMock).not.toHaveBeenCalled();
  });

  it('mode=upsert creates a new comment when no marker is found', async () => {
    const { octokit, createMock, updateMock } = makeOctokit({
      existing: [{ id: 1, body: 'unrelated' }, { id: 2, body: 'also unrelated' }],
    });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(updateMock).not.toHaveBeenCalled();
    expect(r.posted).toBe(true);
    expect(r.updatedExisting).toBe(false);
  });

  it('mode=upsert updates the existing comment when the marker is at the top', async () => {
    const { octokit, createMock, updateMock } = makeOctokit({
      existing: [{ id: 42, body: `${MARKER}\nstale ReviewDebt report\nold body\n${MARKER}\n` }],
    });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(createMock).not.toHaveBeenCalled();
    expect(r.updatedExisting).toBe(true);
    expect(r.posted).toBe(true);
  });

  it('mode=upsert updates when the marker is buried anywhere in the body', async () => {
    const { octokit, updateMock } = makeOctokit({
      existing: [{ id: 99, body: `Some context above\n${MARKER}\nthe report\ntrailing\n` }],
    });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(r.updatedExisting).toBe(true);
  });

  it('mode=upsert tolerates a null comment body in the list (no crash)', async () => {
    const { octokit, createMock } = makeOctokit({
      existing: [{ id: 1, body: null }, { id: 2, body: 'unrelated' }],
    });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(r.posted).toBe(true);
  });

  it('returns permissionDenied=true on 403 from issues.createComment in upsert mode', async () => {
    const { octokit } = makeOctokit({ existing: [], createError: { status: 403 } });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(r.posted).toBe(false);
    expect(r.permissionDenied).toBe(true);
  });

  it('returns permissionDenied=true on 403 from issues.updateComment when marker exists', async () => {
    const { octokit } = makeOctokit({
      existing: [{ id: 42, body: `${MARKER}\nstale\n` }],
      updateError: { status: 403 },
    });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(r.posted).toBe(false);
    expect(r.permissionDenied).toBe(true);
  });

  it('returns permissionDenied=true on 403 from issues.listComments', async () => {
    const { octokit } = makeOctokit({ listError: { status: 403 } });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'upsert',
    });
    expect(r.posted).toBe(false);
    expect(r.permissionDenied).toBe(true);
  });

  it('returns permissionDenied=true on 403 from issues.createComment in append mode', async () => {
    const { octokit } = makeOctokit({ createError: { status: 403 } });
    const r = await upsertReviewDebtComment({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      octokit: octokit as any,
      owner: 'o',
      repo: 'r',
      prNumber: 1,
      body,
      mode: 'append',
    });
    expect(r.posted).toBe(false);
    expect(r.permissionDenied).toBe(true);
  });
});
