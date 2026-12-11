import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStateStore } from '../adapters/storage/files.js';
import { MemoryStateStore } from '../adapters/storage/memory.js';
import { runSemanticReview } from '../semantic-review.js';
import { ProviderRequestError } from '../adapters/providers/http.js';
import type { ReviewUnit } from '@reviewdebt/graph';
import { analysis, answer } from './helpers.js';
const base = { 'src/a/a.ts': 'export function a() { return 0; }', 'src/b/b.ts': 'export function b() { return 0; }' };
const first = { 'src/a/a.ts': 'export function a() { return 1; }', 'src/b/b.ts': 'export function b() { return 1; }' };
describe('persistent contextual review', () => {
  it('reuses an independent component after another component changes across a new store instance', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-resume-'));
    const explain = vi.fn(async (u: ReviewUnit) => answer(u)), provider = { id: 'scripted', explain };
    try {
      const initial = await runSemanticReview(analysis(base, first), provider, { store: new FileStateStore(root) });
      expect(initial.status).toBe('complete');
      const aCalls = () => explain.mock.calls.filter(([u]) => u.phase !== 'synthesis' && u.paths.includes('src/a/a.ts')).length;
      expect(aCalls()).toBe(1);
      const second = await runSemanticReview(analysis(base, { ...first, 'src/b/b.ts': 'export function b() { return 2; }' }, 'head-two'), provider, { store: new FileStateStore(root) });
      expect(second.status).toBe('complete'); expect(aCalls()).toBe(1);
      expect(second.coverage.cachedResults).toBeGreaterThan(0);
      expect(explain.mock.calls.filter(([u]) => u.phase !== 'synthesis' && u.paths.includes('src/b/b.ts'))).toHaveLength(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('invalidates an unchanged caller when its transitive dependency changes', async () => {
    const old = { ...base, 'src/a/a.ts': "import { value } from '../lib/value'; export function a() { return value(); }", 'src/lib/value.ts': 'export function value() { return 0; }' };
    const head = { ...old, 'src/a/a.ts': "import { value } from '../lib/value'; export function a() { return value()+1; }" };
    const explain = vi.fn(async (u: ReviewUnit) => answer(u)), provider = { id: 'scripted', explain }, store = new MemoryStateStore();
    await runSemanticReview(analysis(old, head), provider, { store, maxRequests: 20 });
    const count = explain.mock.calls.filter(([u]) => u.phase !== 'synthesis' && u.paths.includes('src/a/a.ts')).length;
    await runSemanticReview(analysis(old, { ...head, 'src/lib/value.ts': 'export function value() { return 2; }' }, 'head-two'), provider, { store, maxRequests: 20 });
    expect(explain.mock.calls.filter(([u]) => u.phase !== 'synthesis' && u.paths.includes('src/a/a.ts')).length).toBeGreaterThan(count);
  });
  it('retains accepted work on cancellation and resumes without repeating that source request', async () => {
    const controller = new AbortController(), store = new MemoryStateStore();
    const explain = vi.fn(async (u: ReviewUnit) => { if (u.phase !== 'synthesis' && explain.mock.calls.length === 1) controller.abort(); return answer(u); });
    const provider = { id: 'scripted', explain };
    const partial = await runSemanticReview(analysis(base, first), provider, { store, signal: controller.signal });
    expect(partial.status).toBe('partial'); expect(partial.coverage.completed).toBe(1);
    const resumed = await runSemanticReview(analysis(base, first), provider, { store });
    expect(resumed.status).toBe('complete'); expect(resumed.coverage.cachedResults).toBeGreaterThan(0);
    const firstPath = partial.units.find((u) => u.phase !== 'synthesis' && u.status === 'accepted')!.paths[0];
    expect(explain.mock.calls.filter(([u]) => u.phase !== 'synthesis' && u.paths.includes(firstPath!))).toHaveLength(1);
  });
  it('counts transient retries against the request budget and does not hide failures', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u)); explain.mockRejectedValueOnce(new ProviderRequestError('Rate limited', true));
    const result = await runSemanticReview(analysis(base, first), { id: 'scripted', explain }, { maxRequests: 4, retries: 1 });
    expect(explain.mock.calls.length).toBeLessThanOrEqual(4);
    expect(result.accounting!.requests).toBe(explain.mock.calls.length);
    expect(result.coverage.sourceRequests + result.coverage.synthesisRequests).toBe(explain.mock.calls.length);
    expect(result.status).toBe('complete');
  });
  it('processes 2001 changed files through bounded source requests and synthesis using an explicitly scripted transport', async () => {
    const before: Record<string, string> = {}, after: Record<string, string> = {};
    for (let i = 0; i < 2001; i++) {
      const path = `src/component${i % 5}/file${i}.ts`;
      before[path] = `export const value${i} = 0;`; after[path] = `export const value${i} = 1;`;
    }
    const change = analysis(before, after), explain = vi.fn(async (u: ReviewUnit) => answer(u));
    const result = await runSemanticReview(change, { id: 'scripted-scale-control-flow', explain }, { maxRequests: 1000, budgetBytes: 12000 });
    expect(result.coverage.completed).toBe(result.coverage.planned);
    expect(result.coverage.pending).toBe(0); expect(result.status).toBe('complete');
    expect(result.explanation).toBeDefined(); expect(result.coverage.synthesisRequests).toBeGreaterThan(1);
    expect(explain.mock.calls.length).toBeLessThanOrEqual(1000);
    expect(explain.mock.calls.every(([u]) => Buffer.byteLength(u.payload) <= 12000)).toBe(true);
    expect(new Set(result.units.filter((u) => u.phase !== 'synthesis' && u.status === 'accepted').flatMap((u) => u.paths)).size).toBe(2001);
  }, 30000);
  it('allows custom scheduling and rejecting validators without changing the execution loop', async () => {
    const explain = vi.fn(async (u: ReviewUnit) => answer(u));
    const result = await runSemanticReview(analysis(base, first), { id: 'scripted', explain }, {
      scheduler: { id: 'reverse', order: (units) => [...units].reverse() },
      validators: [{ id: 'organization-rule', validate: () => [{ validator: 'organization-rule', severity: 'error', statement: 'Rejected by test policy.' }] }],
    });
    expect(explain.mock.calls[0]![0].paths).toContain('src/b/b.ts');
    expect(result.status).toBe('unavailable'); expect(result.coverage.completed).toBe(0);
    expect(result.validation!.every((v) => v.validator === 'organization-rule')).toBe(true);
  });
});
