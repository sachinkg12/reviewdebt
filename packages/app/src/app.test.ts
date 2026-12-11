import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { demoAnalysis } from './demo.js';
import { analyzeRepository, parseChanges, resolveCommit } from './git.js';
import { executeReview, localBrief, makeProvider, providerStatus, validateExplanation } from './explain.js';
import { renderStandalone } from './server.js';

describe('Git adapter', () => {
  it('parses renames and filenames with whitespace using NUL delimiters', () => {
    expect(parseChanges('R100\0old name.ts\0new\tname.ts\0', '2\t1\t\0old name.ts\0new\tname.ts\0')[0]).toMatchObject({ path: 'new\tname.ts', previousPath: 'old name.ts', status: 'renamed', addedLines: 2, deletedLines: 1 });
  });
  it('analyzes pinned commits without reading uncommitted content or executing repository code', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'reviewdebt-app-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); mkdirSync(join(repo, 'src'));
      writeFileSync(join(repo, 'src/a.ts'), 'export const value=1;'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'src/a.ts'), 'export const value=2;'); git('add', '.'); git('commit', '-qm', 'head');
      writeFileSync(join(repo, 'src/a.ts'), 'UNCOMMITTED_CONTENT');
      const result = await analyzeRepository(repo, base, 'HEAD');
      expect(result.files[0]?.after).toBe('export const value=2;'); expect(result.graph.baseRef).toBe(base); expect(result.plan.omittedPaths).toEqual([]);
      await expect(resolveCommit(repo, '--help')).rejects.toThrow('valid Git revision');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
  it('checks unchanged callers from real committed snapshots, without fixture-specific advice', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'reviewdebt-caller-'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      mkdirSync(join(repo, 'src/api'), { recursive: true }); mkdirSync(join(repo, 'src/jobs'), { recursive: true });
      writeFileSync(join(repo, 'src/api/read.ts'), 'export function read(id: string) { return id; }');
      writeFileSync(join(repo, 'src/jobs/run.ts'), "import { read as get } from '../api/read'; export const job = () => get('x');");
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'src/api/read.ts'), 'export function read(id: string, region: string) { return region + id; }');
      git('add', '.'); git('commit', '-qm', 'head');
      const result = await analyzeRepository(repo, base, 'HEAD');
      expect(result.graph.review!.callChecks[0]).toMatchObject({ status: 'too-few', statement: 'job supplies 1 argument; read now requires 2.' });
      expect(result.files.find((f) => f.path === 'src/jobs/run.ts')!.patch).toBe('');
      expect(localBrief(result).changes.some((c) => c.statement.includes('job supplies 1 argument'))).toBe(true);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});
describe('provider boundaries', () => {
  const analysis = demoAnalysis(), unit = analysis.plan.units[0]!;
  const valid = () => JSON.stringify({ summary: 'Observed change.', changes: [{ statement: 'The file changes.', evidenceIds: [unit.evidenceIds[0]] }], questions: [], unknowns: ['Runtime callers unknown.'] });
  it('rejects invented source references and disables providers without explicit configuration', () => {
    expect(() => validateExplanation(valid().replace(unit.evidenceIds[0]!, 'fabricated'), unit, 'test')).toThrow('valid source');
    expect(providerStatus({}).every((p) => !p.ready)).toBe(true);
    expect(() => makeProvider('openai', {})).toThrow('Set OPENAI');
  });
  it('resumes cached results, limits requests, and reports incomplete coverage', async () => {
    const explain = vi.fn(async (u) => ({ provider: 'mock', summary: 'Observed change', changes: [{ statement: u.id, evidenceIds: u.evidenceIds.slice(0, 1) }], questions: [], unknowns: [] }));
    const provider = { id: 'mock/model-a', explain }, cache = new Map();
    const a = await executeReview(analysis, provider, 1, cache), b = await executeReview(analysis, provider, 1, cache);
    expect(explain).toHaveBeenCalledTimes(2); expect(a.completedUnitIds).toHaveLength(1); expect(b.completedUnitIds).toHaveLength(2); expect(b.complete).toBe(false);
  });
  it('supports a local model without a cloud API key and validates its result', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: valid() } }] }), { status: 200 }));
    const provider = makeProvider('local', { LOCAL_MODEL: 'example-model' }, request as typeof fetch);
    const output = await provider.explain(unit); expect(output.provider).toBe('local');
    expect(String(request.mock.calls[0]?.[0])).toBe('http://127.0.0.1:11434/v1/chat/completions');
  });
  it('records failed requests without describing them as reviewed', async () => {
    const result = await executeReview(analysis, { id: 'failure', explain: async () => { throw new Error('Offline'); } }, 1);
    expect(result.completedUnitIds).toEqual([]); expect(result.failures).toHaveLength(1); expect(result.complete).toBe(false);
  });
  it('escapes embedded HTML boundaries in standalone reports', async () => {
    const html = await renderStandalone({ ...analysis, title: '</script><img src=x onerror=alert(1)>' });
    expect(html).not.toContain('"title":"</script>'); expect(html).toContain('\\u003c/script>'); expect(html).not.toContain('src="/assets/app.js"');
    expect(html.indexOf('window.__REVIEWDEBT__=')).toBeGreaterThan(html.indexOf('<main'));
  });
});
