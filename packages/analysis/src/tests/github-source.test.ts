import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { GitHubPullRequests } from '../adapters/github/pull-request.js';

const base = 'a'.repeat(40), head = 'b'.repeat(40), url = 'https://github.com/example/large/pull/1';
function fixture(count: number, rateLimited = false) {
  const paths = Array.from({ length: count }, (_, i) => `src/f${String(i).padStart(4, '0')}.ts`), contents = new Map<string, string>();
  const trees = new Map([base, head].map((ref) => [ref, paths.map((path, index) => {
    const text = `export const value${index} = ${ref === head ? index + 1 : index};\n`, sha = createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex'); contents.set(sha, text);
    return { path, sha, size: Buffer.byteLength(text), type: 'blob', mode: '100644' };
  })]));
  let blobs = 0, active = 0, maximumActive = 0; const pages: number[] = [];
  const request = async (value: string | URL | Request) => {
    const parsed = new URL(String(value)), path = parsed.pathname; let result: unknown;
    if (path.endsWith('/pulls/1')) result = { title: 'Large fixture', body: '', changed_files: count, base: { sha: base, repo: { full_name: 'example/large' } }, head: { sha: head, repo: { full_name: 'example/large' } } };
    else if (path.endsWith('/pulls/1/files')) { const page = Number(parsed.searchParams.get('page')); pages.push(page); result = paths.slice((page - 1) * 100, page * 100).map((filename) => ({ filename, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' })); }
    else if (path.includes('/git/trees/')) result = { tree: trees.get(path.split('/').at(-1)!), truncated: false };
    else if (path.includes('/git/blobs/')) {
      blobs++; active++; maximumActive = Math.max(maximumActive, active); await new Promise((resolve) => setTimeout(resolve, 0)); active--;
      if (rateLimited) return new Response('{}', { status: 429 });
      const sha = path.split('/').at(-1)!, text = contents.get(sha)!; result = { sha, size: Buffer.byteLength(text), encoding: 'base64', content: Buffer.from(text).toString('base64') };
    } else return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(result));
  };
  return { request, paths, pages, blobs: () => blobs, maximumActive: () => maximumActive };
}
describe('bounded remote source acquisition', () => {
  it('loads both 2,001-file snapshots with bounded concurrency and every changed-file page', async () => {
    const f = fixture(2001), api = new GitHubPullRequests({ allowedRepositories: ['example/large'] }, f.request), info = await api.info(url), source = await api.source(info);
    expect(await source.changes(base, head)).toHaveLength(2001); expect(f.pages).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    const snapshots = await Promise.all([source.snapshot(base, new Set(f.paths)), source.snapshot(head, new Set(f.paths))]);
    for (const snapshot of snapshots) { expect(snapshot.coverage.loaded).toBe(2001); expect(snapshot.coverage.omitted).toEqual([]); expect(snapshot.snapshot.files).toHaveLength(2001); }
    expect(f.blobs()).toBe(4002); expect(f.maximumActive()).toBeGreaterThan(1); expect(f.maximumActive()).toBeLessThanOrEqual(8);
  }, 15000);
  it('stops new network reads after rate limiting and reports all omissions', async () => {
    const f = fixture(40, true), api = new GitHubPullRequests({ allowedRepositories: ['example/large'] }, f.request), source = await api.source(await api.info(url));
    const result = await source.snapshot(head, new Set()); expect(result.coverage.loaded).toBe(0); expect(result.coverage.omitted).toHaveLength(40); expect(f.blobs()).toBeLessThanOrEqual(4);
    await expect(source.read(head, f.paths[0]!)).rejects.toThrow('rate limit'); expect(f.blobs()).toBeLessThanOrEqual(4);
  });
  it('enforces acquisition call/byte limits while allowing an explicitly requested pinned file later', async () => {
    const f = fixture(40), api = new GitHubPullRequests({ allowedRepositories: ['example/large'], maxSourceRequests: 3 }, f.request), source = await api.source(await api.info(url));
    const result = await source.snapshot(head, new Set()); expect(result.coverage.loaded).toBe(3); expect(result.coverage.omitted).toHaveLength(37); expect(f.blobs()).toBe(3);
    expect(await source.read(head, f.paths[39]!)).toContain('value39'); expect(f.blobs()).toBe(4);
    const bounded = await source.snapshot(base, new Set(), { limits: { maxTotalBytes: 100 } }); expect(bounded.coverage.bytes).toBeLessThanOrEqual(100); expect(bounded.coverage.omitted.length).toBeGreaterThan(0);
    expect(() => new GitHubPullRequests({ allowedRepositories: [], maxSourceRequests: -1 })).toThrow('limits');
    const tooLarge = { ...await api.info(url), changedFiles: 3001 }; await expect(api.source(tooLarge)).rejects.toThrow('3,000');
  });
});
