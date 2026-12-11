import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
describe('tracking CLI on committed Git source', () => {
  it('records across processes, rejects rollback and excludes closed scopes from current totals', async () => {
    const root = await mkdtemp(join(tmpdir(), 'reviewdebt-tracking-cli-'));
    const cli = resolve('packages/app/dist/index.js');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' }).trim();
    const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      await writeFile(join(root, 'a.ts'), 'export const a=0;\n'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      await writeFile(join(root, 'a.ts'), 'export const a=1;\n'); git('add', 'a.ts'); git('commit', '-qm', 'one'); const first = git('rev-parse', 'HEAD');
      await writeFile(join(root, 'a.ts'), 'export const a=2;\nexport const b=3;\n'); git('add', 'a.ts'); git('commit', '-qm', 'two'); const second = git('rev-parse', 'HEAD');
      const args = ['--repo', root, '--base', base, '--scope', 'PR:1', '--no-cache', '--record', '--out', join(root, 'debt.md')];
      run('debt', ...args, '--head', first, '--template', join(root, 'bindings.json'));
      run('debt', ...args, '--head', second);
      run('debt-history', '--repo', root, '--out', join(root, 'history.json'));
      let history = JSON.parse(await readFile(join(root, 'history.json'), 'utf8'));
      expect(history.scopes[0].entries).toHaveLength(2); expect(history.aggregate.addedSourceLines).toBe(2); expect(history.incompleteOpenScopes).toBe(1);
      const saved = await readFile(join(root, 'history.json'), 'utf8'); expect(saved).not.toContain('export const'); expect(saved).not.toContain('DA:');
      expect(() => run('debt', ...args, '--head', first)).toThrow('older/diverged');
      run('debt', ...args, '--head', second, '--status', 'merged');
      history = JSON.parse(await readFile(join(root, 'debt.md.history.json'), 'utf8')); expect(history.openScopes).toBe(0); expect(history.aggregate.addedSourceLines).toBe(0);
      const bindings = JSON.parse(await readFile(join(root, 'bindings.json'), 'utf8')); expect(bindings.artifacts).toEqual([]); expect(bindings.sourceBindings[0].sourceSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(await readFile(join(root, 'debt.md'), 'utf8')).toContain('incomplete');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
