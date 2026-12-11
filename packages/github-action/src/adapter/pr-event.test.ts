import { describe, expect, it, vi } from 'vitest';
import type { Octokit } from '@octokit/rest';
import { resolvePullRequest, headIsCurrent } from './pr-event.js';
import { boundedComment } from './comment-body.js';
import { REVIEWDEBT_MARKER } from '@reviewdebt/reporters';
const pull = { number: 4, base: { ref: 'main', sha: 'base' }, head: { ref: 'feature', sha: 'head', repo: { full_name: 'fork/r' } } };
describe('PR event boundary', () => {
  it('resolves a maintainer request using API metadata, and rejects unsupported events and malformed PR numbers', async () => {
    const get = vi.fn(async () => ({ data: pull })), octokit = { pulls: { get } } as unknown as Octokit;
    expect(await resolvePullRequest(octokit, 'o', 'r', { name: 'workflow_dispatch', payload: {}, requestedNumber: 4 })).toEqual(pull);
    expect(get).toHaveBeenCalledWith({ owner: 'o', repo: 'r', pull_number: 4 });
    await expect(resolvePullRequest(octokit, 'o', 'r', { name: 'workflow_dispatch', payload: {}, requestedNumber: NaN })).rejects.toThrow('pr-number');
    await expect(resolvePullRequest(octokit, 'o', 'r', { name: 'pull_request_target', payload: { pull_request: pull } })).rejects.toThrow('requires');
  });
  it('suppresses stale or unverifiable head writes', async () => {
    const get = vi.fn(async () => ({ data: pull })), octokit = { pulls: { get } } as unknown as Octokit;
    expect(await headIsCurrent(octokit, 'o', 'r', 4, 'head')).toBe(true);
    expect(await headIsCurrent(octokit, 'o', 'r', 4, 'older')).toBe(false);
    get.mockRejectedValueOnce(new Error('unavailable'));
    expect(await headIsCurrent(octokit, 'o', 'r', 4, 'head')).toBe(false);
  });
  it('does not replace reopened state with a delayed closure event at the same head',async()=>{
    const get=vi.fn(async()=>({data:{...pull,state:'open',merged:false}})),octokit={pulls:{get}}as unknown as Octokit;
    expect(await headIsCurrent(octokit,'o','r',4,'head','closed')).toBe(false);expect(await headIsCurrent(octokit,'o','r',4,'head','open')).toBe(true);
  });
  it('bounds Unicode comments in UTF-8 bytes without splitting a character', () => {
    const result = boundedComment(`${REVIEWDEBT_MARKER}\n${'日本語😀\n'.repeat(20000)}`);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(60000); expect(result).not.toContain('\ufffd');
  });
  it('bounds only the comment while closing the truncated details and source fence', () => {
    const original = `${REVIEWDEBT_MARKER}\n<details>\n<summary>Source</summary>\n\n\x60\x60\x60ts\n${'code\n'.repeat(20000)}\x60\x60\x60\n</details>\n${REVIEWDEBT_MARKER}`;
    const result = boundedComment(original);
    expect(result.length).toBeLessThanOrEqual(60000);
    expect(result.startsWith(REVIEWDEBT_MARKER)).toBe(true); expect(result.trimEnd().endsWith(REVIEWDEBT_MARKER)).toBe(true);
    expect(result).toContain('Download the complete'); expect(result.match(/^```/gm)?.length).toBe(2);
    expect(result.match(/<\/details>/g)?.length).toBe(1); expect(original.length).toBeGreaterThan(60000);
  });
});
