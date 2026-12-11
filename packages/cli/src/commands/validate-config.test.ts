import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runValidateConfig, type ValidateDeps } from './validate-config.js';

interface Recorder {
  stdout: string[];
  stderr: string[];
  exitCode: number | null;
  deps: ValidateDeps;
}

function recorder(cwd: string): Recorder {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode: number | null = null;
  const deps: ValidateDeps = {
    cwd: () => cwd,
    exit: ((code: number) => {
      exitCode = code;
      throw new Error(`__EXIT_${code}__`);
    }) as ValidateDeps['exit'],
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

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-validate-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('runValidateConfig', () => {
  it('exits 0 with "Config OK." when no config file exists (defaults used)', async () => {
    const r = recorder(dir);
    await expect(runValidateConfig({}, r.deps)).rejects.toThrow('__EXIT_0__');
    expect(r.stdout.join('')).toContain('Config OK.');
    expect(r.exitCode).toBe(0);
  });

  it('exits 0 with warning summary when config has unknown keys', async () => {
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'made_up_key: 1\n');
    const r = recorder(dir);
    await expect(runValidateConfig({}, r.deps)).rejects.toThrow('__EXIT_0__');
    const out = r.stdout.join('');
    expect(out).toContain('Config OK with 1 warning');
    expect(out).toContain('unknown-key');
    expect(out).toContain('made_up_key');
    expect(r.exitCode).toBe(0);
  });

  it('exits 1 on a structural validation error (e.g., negative scoreCap)', async () => {
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'checks:\n  risk-paths:\n    scoreCap: -1\n');
    const r = recorder(dir);
    await expect(runValidateConfig({}, r.deps)).rejects.toThrow('__EXIT_1__');
    expect(r.stderr.join('')).toContain('Config invalid');
    expect(r.exitCode).toBe(1);
  });

  it('exits 1 when an explicit --config path is missing', async () => {
    const r = recorder(dir);
    await expect(
      runValidateConfig({ config: join(dir, 'nope.yml') }, r.deps),
    ).rejects.toThrow('__EXIT_1__');
    expect(r.stderr.join('')).toContain('Config invalid');
    expect(r.exitCode).toBe(1);
  });
});
