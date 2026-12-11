import { describe, it, expect } from 'vitest';
import { runExplain, type ExplainDeps } from './explain.js';
import { builtinChecks } from '@reviewdebt/core';

interface Recorder {
  stdout: string[];
  stderr: string[];
  exitCode: number | null;
  deps: ExplainDeps;
}

function recorder(): Recorder {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode: number | null = null;
  const deps: ExplainDeps = {
    exit: ((code: number) => {
      exitCode = code;
      throw new Error(`__EXIT_${code}__`);
    }) as ExplainDeps['exit'],
    stderr: (msg: string) => void stderr.push(msg),
    stdout: (msg: string) => void stdout.push(msg),
  };
  return {
    stdout,
    stderr,
    get exitCode() { return exitCode; },
    deps,
  };
}

describe('runExplain', () => {
  it('lists all built-in checks when no id is given', async () => {
    const r = recorder();
    await expect(runExplain(undefined, r.deps)).rejects.toThrow('__EXIT_0__');
    const out = r.stdout.join('');
    expect(out).toContain('Built-in checks:');
    for (const c of builtinChecks) {
      expect(out).toContain(c.id);
      expect(out).toContain(c.title);
    }
    expect(r.exitCode).toBe(0);
  });

  it('prints info for a known check id', async () => {
    const r = recorder();
    await expect(runExplain('missing-tests', r.deps)).rejects.toThrow('__EXIT_0__');
    expect(r.stdout.join('')).toContain('missing-tests');
    expect(r.stdout.join('')).toContain('Missing test evidence');
    expect(r.exitCode).toBe(0);
  });

  it('exits 1 with an error message for an unknown check id', async () => {
    const r = recorder();
    await expect(runExplain('bogus-check', r.deps)).rejects.toThrow('__EXIT_1__');
    expect(r.stderr.join('')).toContain('Unknown check: bogus-check');
    expect(r.exitCode).toBe(1);
  });

  it('lists exactly the 10 built-in checks (lock against accidental additions)', async () => {
    const r = recorder();
    await expect(runExplain(undefined, r.deps)).rejects.toThrow('__EXIT_0__');
    const lines = r.stdout.join('').split('\n').filter((l) => l.trim() && !l.startsWith('Built-in'));
    expect(lines.length).toBe(10);
  });
});
