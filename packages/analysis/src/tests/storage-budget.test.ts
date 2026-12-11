import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStateStore } from '../adapters/storage/files.js';
import { ModelBudget } from '../domain/budget.js';
import { digest } from '../domain/hash.js';

describe('durable state and budgets', () => {
  it('survives a fresh store instance, treats damaged JSON as a miss, and rejects traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-state-')), key = digest('item');
    try {
      await new FileStateStore(root).put('explanations', key, { statement: 'Stored interpretation.' });
      expect(await new FileStateStore(root).get('explanations', key)).toEqual({ statement: 'Stored interpretation.' });
      await writeFile(join(root, 'explanations', `${key}.json`), '{broken');
      expect(await new FileStateStore(root).get('explanations', key)).toBeUndefined();
      await expect(new FileStateStore(root).put('../escape', key, {})).rejects.toThrow('safe namespace');
      expect(await readFile(join(root, 'explanations', `${key}.json`), 'utf8')).toBe('{broken');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('rejects a state root symlink instead of writing through it', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'reviewdebt-symlink-')), key = digest('symlink');
    try {
      await symlink(parent, join(parent, 'alias'));
      await expect(new FileStateStore(join(parent, 'alias')).put('runs', key, {})).rejects.toThrow('real directories');
    } finally { await rm(parent, { recursive: true, force: true }); }
  });
  it('rejects malformed token limits and incomplete price pairs', () => {
    const config = { maxRequests: 2, inputBytes: 32000, maxOutputTokens: 100 };
    for (const maxInputTokens of [0, -1, NaN, 1.5]) expect(() => new ModelBudget({ ...config, maxInputTokens })).toThrow('positive');
    expect(() => new ModelBudget({ ...config, prices: { inputPerMillion: 1 } as never })).toThrow('prices');
  });
  it('reserves full prompt and output cost before a request and distinguishes reported usage', () => {
    const budget = new ModelBudget({ maxRequests: 4, inputBytes: 32000, maxOutputTokens: 20, maxCostUsd: 0.00005,
      prices: { inputPerMillion: 1, outputPerMillion: 2 }, tokenCounter: { id: 'test-counter', exact: true, count: () => 10 } });
    expect(budget.reserve('prompt')).toBe(true); expect(budget.reserve('another')).toBe(false);
    budget.record({ inputTokens: 8, outputTokens: 4 });
    expect(budget.usage.requests).toBe(1); expect(budget.usage.requestsWithUsage).toBe(1);
    expect(budget.usage.reportedCostUsd).toBeCloseTo(0.000016);
    expect(budget.usage.stopReason).toContain('dollar');
  });
  it('rejects a dollar cap without explicit prices and prevents oversized token input', () => {
    expect(() => new ModelBudget({ maxRequests: 2, inputBytes: 32000, maxOutputTokens: 100, maxCostUsd: 1 })).toThrow('explicit');
    const budget = new ModelBudget({ maxRequests: 2, inputBytes: 32000, maxOutputTokens: 100, maxInputTokens: 2 });
    expect(budget.reserve('too long')).toBe(false); expect(budget.usage.requests).toBe(0);
  });
});
