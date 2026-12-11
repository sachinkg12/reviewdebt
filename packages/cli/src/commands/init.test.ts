import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInit, type InitDeps } from './init.js';

interface Recorder {
  stdoutChunks: string[];
  stderrChunks: string[];
  exitCode: number | null;
  deps: InitDeps;
}

function recorder(cwd: string): Recorder {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  let exitCode: number | null = null;
  const deps: InitDeps = {
    cwd: () => cwd,
    exit: ((code: number) => {
      exitCode = code;
      throw new Error(`__EXIT_${code}__`);
    }) as InitDeps['exit'],
    stderr: (msg: string) => void stderrChunks.push(msg),
    stdout: (msg: string) => void stdoutChunks.push(msg),
  };
  return {
    stdoutChunks,
    stderrChunks,
    get exitCode() { return exitCode; },
    deps,
  };
}

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-init-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('runInit', () => {
  it('writes a default .reviewdebt.yml when no file exists', async () => {
    const r = recorder(dir);
    await runInit({}, r.deps);
    const written = await fs.readFile(join(dir, '.reviewdebt.yml'), 'utf8');
    expect(written).toContain('reviewdebt init');
    expect(r.stdoutChunks.join('')).toContain('Wrote');
    expect(r.exitCode).toBeNull(); // success doesn't call exit
  });

  it('refuses to overwrite an existing .reviewdebt.yml without --force', async () => {
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'existing: 1\n');
    const r = recorder(dir);
    await expect(runInit({}, r.deps)).rejects.toThrow('__EXIT_1__');
    expect(r.stderrChunks.join('')).toContain('already exists');
    expect(r.exitCode).toBe(1);
    const still = await fs.readFile(join(dir, '.reviewdebt.yml'), 'utf8');
    expect(still).toBe('existing: 1\n'); // unchanged
  });

  it('overwrites with --force', async () => {
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'stale: 1\n');
    const r = recorder(dir);
    await runInit({ force: true }, r.deps);
    const fresh = await fs.readFile(join(dir, '.reviewdebt.yml'), 'utf8');
    expect(fresh).toContain('reviewdebt init');
    expect(fresh).not.toContain('stale');
  });

  it('writes content that round-trips through the core config parser without errors', async () => {
    const r = recorder(dir);
    await runInit({}, r.deps);
    const written = await fs.readFile(join(dir, '.reviewdebt.yml'), 'utf8');
    const { parseConfig } = await import('@reviewdebt/core');
    const result = parseConfig(written);
    // No warnings because all real config is commented out.
    expect(result.warnings).toEqual([]);
    expect(result.config.advisoryOnly).toBe(true);
  });
});
