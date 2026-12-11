import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { analyzeChange } from '../application/bootstrap.js';
import { GitRepository } from '../adapters/git/repository.js';
import { FileStateStore } from '../adapters/storage/files.js';
import { MemoryStateStore } from '../adapters/storage/memory.js';
async function repository() {
  const root = await mkdtemp(join(tmpdir(), 'reviewdebt-source-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  return { root, git };
}
describe('real Git repository adapter', () => {
  it('keeps unchanged caller context beyond the former 2000-file limit', async () => {
    const { root, git } = await repository();
    try {
      await mkdir(join(root, 'src/many'), { recursive: true }); await mkdir(join(root, 'src/api')); await mkdir(join(root, 'src/zzz'));
      for (let i = 0; i < 2050; i += 50) await Promise.all(Array.from({ length: Math.min(50, 2050 - i) }, (_, j) => writeFile(join(root, `src/many/f${i + j}.ts`), `export const value${i + j}=0;`)));
      await writeFile(join(root, 'src/api/a.ts'), 'export function a(id: string) { return id; }');
      await writeFile(join(root, 'src/zzz/caller.ts'), "import { a } from '../api/a'; export const caller=()=>a('x');");
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      for (let i = 0; i < 2000; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => writeFile(join(root, `src/many/f${i + j}.ts`), `export const value${i + j}=1;`)));
      await writeFile(join(root, 'src/api/a.ts'), 'export function a(id: string, user: string) { return user+id; }');
      git('add', '.'); git('commit', '-qm', 'head');
      const result = await analyzeChange(root, base, 'HEAD', 'Large committed change', '', { store: new MemoryStateStore() });
      expect(result.sourceCoverage!.after.loaded).toBe(2052); expect(result.sourceCoverage!.after.omitted).toEqual([]);
      expect(result.graph.review!.callChecks.some((c) => c.status === 'too-few' && c.statement.startsWith('caller'))).toBe(true);
      expect(result.files.find((f) => f.path === 'src/zzz/caller.ts')!.patch).toBe('');
      expect(result.graph.metrics.changedFiles).toBe(2001);
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60000);
  it('reads cached blobs in another instance and produces literal-path patches', async () => {
    const { root, git } = await repository();
    const state = await mkdtemp(join(tmpdir(), 'reviewdebt-blobs-'));
    try {
      await mkdir(join(root, 'src')); await writeFile(join(root, 'src/x[1].ts'), 'export const value=0;');
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      await writeFile(join(root, 'src/x[1].ts'), 'export const value=1;'); git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD');
      const first = await new GitRepository(root).snapshot(head, new Set(), { store: new FileStateStore(state) });
      const second = await new GitRepository(root).snapshot(head, new Set(), { store: new FileStateStore(state) });
      expect(first.coverage.cachedBlobs).toBe(0); expect(second.coverage.cachedBlobs).toBe(1);
      const source = new GitRepository(root), changes = await source.changes(base, head);
      expect((await source.patches(base, head, changes)).get('src/x[1].ts')).toContain('+export const value=1;');
      const limited = await source.snapshot(head, new Set(), { limits: { maxTotalBytes: 1 } });
      expect(limited.coverage.loaded).toBe(0); expect(limited.coverage.omitted[0]!.reason).toContain('byte');
    } finally { await rm(root, { recursive: true, force: true }); await rm(state, { recursive: true, force: true }); }
  });
  it('uses registered parsers for new extensions and continues if optional storage fails', async () => {
    const { root, git } = await repository();
    try {
      await writeFile(join(root, 'source.example'), 'zero'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      await writeFile(join(root, 'source.example'), 'one'); git('add', '.'); git('commit', '-qm', 'head');
      const result = await analyzeChange(root, base, 'HEAD', 'Custom parser', '', {
        additionalParsers: [{ id: 'example', version: '1', supports: (p) => p.endsWith('.example'), parse: (f) => ({ imports: [], declarations: [{ name: 'entry', kind: 'Example', line: 1, text: f.content }] }) }],
        store: { get: async () => { throw new Error('disk unavailable'); }, put: async () => { throw new Error('disk unavailable'); }, delete: async () => {} },
      });
      expect(result.graph.nodes.some((n) => n.kind === 'symbol' && n.label === 'entry')).toBe(true);
      expect(result.warnings.join(' ')).toContain('storage is unavailable');
      expect(result.pipelineVersions!['parser:example']).toBe('1');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
