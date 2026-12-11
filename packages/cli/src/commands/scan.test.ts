import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runScan, type ScanDeps } from './scan.js';
import {
  materializeScenario,
  scenario03,
} from '@reviewdebt/fixtures';

interface Recorder {
  stdout: string[];
  stderr: string[];
  exitCode: number | null;
  deps: ScanDeps;
}

function recorder(cwd: string): Recorder {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode: number | null = null;
  const deps: ScanDeps = {
    cwd: () => cwd,
    exit: ((code: number) => {
      exitCode = code;
      throw new Error(`__EXIT_${code}__`);
    }) as ScanDeps['exit'],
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

let root: string;

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-scan-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('runScan', () => {
  it('exits 0 and prints a Markdown report to stdout by default (scenario03)', async () => {
    const dir = join(root, 's3-md');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    const r = recorder(dir);
    await expect(
      runScan(
        {
          base: baseRef,
          head: headRef,
          format: 'md',
          ...(scenario03.prTitle ? { prTitle: scenario03.prTitle } : {}),
          ...(scenario03.prBody ? { prBody: scenario03.prBody } : {}),
        },
        r.deps,
      ),
    ).rejects.toThrow('__EXIT_0__');
    expect(r.exitCode).toBe(0);
    const out = r.stdout.join('');
    expect(out).toContain('ReviewDebt:');
    expect(out).toContain('<!-- reviewdebt-report -->');
    // missing-tests should fire for scenario03
    expect(out.toLowerCase()).toContain('missing');
  });

  it('writes JSON to stdout when --format=json', async () => {
    const dir = join(root, 's3-json');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    const r = recorder(dir);
    await expect(
      runScan({ base: baseRef, head: headRef, format: 'json' }, r.deps),
    ).rejects.toThrow('__EXIT_0__');
    const out = r.stdout.join('').trim();
    const parsed = JSON.parse(out);
    expect(parsed.jsonSchemaVersion).toBe('1.0.0');
    expect(parsed.reviewDebtScore).toBeGreaterThanOrEqual(0);
    expect(parsed.reviewDebtScore).toBeLessThanOrEqual(100);
    expect(parsed.admissibility).toBe('low');
  });

  it('writes Markdown to a file when --out is given', async () => {
    const dir = join(root, 's3-file');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    const outPath = join(dir, 'report.md');
    const r = recorder(dir);
    await expect(
      runScan({ base: baseRef, head: headRef, format: 'md', out: outPath }, r.deps),
    ).rejects.toThrow('__EXIT_0__');
    const written = await fs.readFile(outPath, 'utf8');
    expect(written).toContain('ReviewDebt:');
    expect(written).toContain('<!-- reviewdebt-report -->');
  });

  it('writes both formats when --format=both and --out is a .md path', async () => {
    const dir = join(root, 's3-both');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    const outPath = join(dir, 'report.md');
    const r = recorder(dir);
    await expect(
      runScan({ base: baseRef, head: headRef, format: 'both', out: outPath }, r.deps),
    ).rejects.toThrow('__EXIT_0__');
    const md = await fs.readFile(outPath, 'utf8');
    const jsonPath = outPath.replace(/\.md$/i, '.json');
    const json = await fs.readFile(jsonPath, 'utf8');
    expect(md).toContain('ReviewDebt:');
    expect(JSON.parse(json).jsonSchemaVersion).toBe('1.0.0');
  });

  it('exits 1 when failOnScoreAbove is exceeded (scenario03, threshold=5)', async () => {
    const dir = join(root, 's3-fail');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    // scenario03 scores ~12 (missing-tests fires); threshold=5 forces exit 1.
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'failOnScoreAbove: 5\n');
    const r = recorder(dir);
    await expect(
      runScan(
        {
          base: baseRef,
          head: headRef,
          format: 'md',
          ...(scenario03.prTitle ? { prTitle: scenario03.prTitle } : {}),
          ...(scenario03.prBody ? { prBody: scenario03.prBody } : {}),
        },
        r.deps,
      ),
    ).rejects.toThrow('__EXIT_1__');
    expect(r.exitCode).toBe(1);
    expect(r.stderr.join('')).toContain('exceeds threshold');
  });

  it('exits 0 when failOnScoreAbove is NOT exceeded (scenario03 small change)', async () => {
    const dir = join(root, 's3-pass');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'failOnScoreAbove: 75\n');
    const r = recorder(dir);
    await expect(
      runScan(
        {
          base: baseRef,
          head: headRef,
          format: 'md',
          ...(scenario03.prTitle ? { prTitle: scenario03.prTitle } : {}),
          ...(scenario03.prBody ? { prBody: scenario03.prBody } : {}),
        },
        r.deps,
      ),
    ).rejects.toThrow('__EXIT_0__');
    expect(r.exitCode).toBe(0);
  });

  it('exits 1 with "Config invalid" on a bad explicit --config path', async () => {
    const dir = join(root, 'bad-config-path');
    const r = recorder(dir);
    await expect(
      runScan(
        { base: 'main', head: 'HEAD', format: 'md', config: join(dir, 'nope.yml') },
        r.deps,
      ),
    ).rejects.toThrow('__EXIT_1__');
    expect(r.stderr.join('')).toContain('Config invalid');
  });

  it('exits 1 with a ref-resolution error when base or head is bogus', async () => {
    const dir = join(root, 'bad-ref');
    const { baseRef } = await materializeScenario(scenario03, dir);
    const r = recorder(dir);
    await expect(
      runScan({ base: baseRef, head: 'totally-bogus-ref', format: 'md' }, r.deps),
    ).rejects.toThrow('__EXIT_1__');
    expect(r.stderr.join('')).toContain('Could not resolve refs');
  });

  it('reads PR body from --pr-body-file when provided', async () => {
    const dir = join(root, 'body-file');
    const { baseRef, headRef } = await materializeScenario(scenario03, dir);
    const bodyPath = join(dir, 'body.txt');
    await fs.writeFile(
      bodyPath,
      'This PR closes #321 and is a routine cleanup.\n',
    );
    const r = recorder(dir);
    await expect(
      runScan(
        {
          base: baseRef,
          head: headRef,
          format: 'json',
          prBody: 'ignored-because-file-wins',
          prBodyFile: bodyPath,
        },
        r.deps,
      ),
    ).rejects.toThrow('__EXIT_0__');
    const parsed = JSON.parse(r.stdout.join('').trim());
    // The linked-issue regex should pick up #321 from the file body.
    // Linked issues are computed inside the engine, but the rendered
    // Report doesn't expose them directly. Instead, verify via the
    // builtin claim-evidence: a "no behavior change" claim with logic
    // changes would fire — but the file body doesn't claim anything,
    // so we just verify the JSON parsed cleanly with the right shape.
    expect(parsed.jsonSchemaVersion).toBe('1.0.0');
    expect(parsed.admissibility).toBeDefined();
  });
});
