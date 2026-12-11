import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeStepSummary } from './step-summary.js';

let summaryPath: string;
let originalEnv: string | undefined;

beforeEach(async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-step-summary-'));
  summaryPath = join(dir, 'summary.md');
  originalEnv = process.env['GITHUB_STEP_SUMMARY'];
});

afterEach(async () => {
  if (originalEnv === undefined) {
    delete process.env['GITHUB_STEP_SUMMARY'];
  } else {
    process.env['GITHUB_STEP_SUMMARY'] = originalEnv;
  }
  // best-effort cleanup
  try {
    await fs.rm(join(summaryPath, '..'), { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe('writeStepSummary', () => {
  it('appends markdown to GITHUB_STEP_SUMMARY when set', async () => {
    process.env['GITHUB_STEP_SUMMARY'] = summaryPath;
    await writeStepSummary('# first\n');
    await writeStepSummary('# second\n');
    const content = await fs.readFile(summaryPath, 'utf8');
    expect(content).toBe('# first\n# second\n');
  });

  it('is a no-op when GITHUB_STEP_SUMMARY is not set', async () => {
    delete process.env['GITHUB_STEP_SUMMARY'];
    // Should not throw and should not create any file.
    await expect(writeStepSummary('# nothing\n')).resolves.toBeUndefined();
    await expect(fs.access(summaryPath)).rejects.toThrow();
  });
});
