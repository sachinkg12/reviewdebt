import { describe, it, expect } from 'vitest';
import { diffSizeCheck } from './diff-size.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, PullRequestContext } from '../types/context.js';

function ctx(files: ChangedFile[]): PullRequestContext {
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: files,
    fileDiffs: [],
    commits: [],
    prTitle: '',
    prBody: '',
    prLabels: [],
    prBranchName: '',
    linkedIssues: [],
    ciChecks: [],
    ciOverallStatus: 'unavailable',
    repositoryMetadata: {},
    ignoredPathCount: 0,
  };
}

function file(path: string, added: number, deleted = 0, opts: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: 'modified',
    addedLines: added,
    deletedLines: deleted,
    isBinary: false,
    isGenerated: false,
    ...opts,
  };
}

describe('diffSizeCheck', () => {
  it('returns null for small clean PRs (<=10 files AND <200 LoC, no extras)', () => {
    const c = ctx([file('a.ts', 10), file('b.ts', 20)]);
    expect(diffSizeCheck.run(c, defaultConfig())).toBeNull();
  });

  it('fires +5 for 11-25 changed files', () => {
    const files = Array.from({ length: 15 }, (_, i) => file(`f${i}.ts`, 5));
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(5);
  });

  it('fires +10 for 26-50 changed files', () => {
    const files = Array.from({ length: 40 }, (_, i) => file(`f${i}.ts`, 1));
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(10);
  });

  it('fires +15 for 51+ changed files', () => {
    const files = Array.from({ length: 60 }, (_, i) => file(`f${i}.ts`, 1));
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(15);
  });

  it('adds +3 for 201-500 LoC', () => {
    const files = Array.from({ length: 5 }, (_, i) => file(`f${i}.ts`, 60));
    // 5 files (no file-count band), 300 LoC (in 201-500 band) → +3
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(3);
  });

  it('adds +7 for 501-1000 LoC', () => {
    const files = Array.from({ length: 5 }, (_, i) => file(`f${i}.ts`, 150));
    // 5 files, 750 LoC → +7
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(7);
  });

  it('adds +12 for 1001+ LoC', () => {
    const files = Array.from({ length: 5 }, (_, i) => file(`f${i}.ts`, 250));
    // 5 files, 1250 LoC → +12
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(12);
  });

  it('adds +3 for binary file present', () => {
    const r = diffSizeCheck.run(ctx([file('img.png', 0, 0, { isBinary: true })]), defaultConfig());
    expect(r?.scoreImpact).toBe(3);
  });

  it('adds +2 for generated file present', () => {
    const r = diffSizeCheck.run(ctx([file('dist/x.js', 50, 0, { isGenerated: true })]), defaultConfig());
    expect(r?.scoreImpact).toBe(2);
  });

  it('adds +3 for any single file with >500 added lines', () => {
    const r = diffSizeCheck.run(ctx([file('big.ts', 600)]), defaultConfig());
    expect(r?.scoreImpact).toBe(3);
  });

  it('caps total impact at 25 even when many triggers fire', () => {
    const files = [
      ...Array.from({ length: 60 }, (_, i) => file(`f${i}.ts`, 100)), // +15 file count, +12 LoC band
      file('big.ts', 600), // +3 huge
      file('img.png', 0, 0, { isBinary: true }), // +3 binary
      file('dist/x.js', 5, 0, { isGenerated: true }), // +2 generated
    ];
    const r = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(r?.scoreImpact).toBe(25);
  });

  it('floors small PRs to 0 when no huge/generated/binary triggers fire', () => {
    const files = Array.from({ length: 8 }, (_, i) => file(`f${i}.ts`, 20));
    // 8 files (under 11), 160 LoC (under 200) → null
    expect(diffSizeCheck.run(ctx(files), defaultConfig())).toBeNull();
  });

  it('small PR floor does NOT suppress huge-file/binary/generated triggers', () => {
    // Floor applies (2 files, 5 LoC) but binary still fires (+3), and size evidence is suppressed.
    const r = diffSizeCheck.run(
      ctx([file('a.ts', 5), file('img.png', 0, 0, { isBinary: true })]),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(3);
    expect(r?.evidence.some((e) => e.kind === 'binary')).toBe(true);
    expect(r?.evidence.some((e) => e.kind === 'changed-files')).toBe(false);
    expect(r?.evidence.some((e) => e.kind === 'lines-changed')).toBe(false);
  });

  it('produces identical output for identical input (determinism)', () => {
    const files = [file('a.ts', 50), file('b.ts', 30), file('dist/x.js', 5, 0, { isGenerated: true })];
    const a = diffSizeCheck.run(ctx(files), defaultConfig());
    const b = diffSizeCheck.run(ctx(files), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: scoreCap caps the impact and breakdown reflects it', () => {
    const files = Array.from({ length: 60 }, (_, i) => file(`f${i}.ts`, 100)); // raw diff-size impact = 25
    const cfg = defaultConfig();
    cfg.checks['diff-size'] = { enabled: true, scoreCap: 10 };
    const r = scan({ context: ctx(files), config: cfg, checks: [diffSizeCheck] });
    expect(r.reviewDebtScore).toBe(10);
    const entry = r.scoreBreakdown.find((e) => e.id === 'diff-size');
    expect(entry).toBeDefined();
    expect(entry?.rawImpact).toBe(25);
    expect(entry?.appliedImpact).toBe(10);
    expect(entry?.capped).toBe(true);
  });

  it('integrates with scan: enabled=false skips the check entirely', () => {
    const files = Array.from({ length: 60 }, (_, i) => file(`f${i}.ts`, 100));
    const cfg = defaultConfig();
    cfg.checks['diff-size'] = { enabled: false };
    const r = scan({ context: ctx(files), config: cfg, checks: [diffSizeCheck] });
    expect(r.reviewDebtScore).toBe(0);
    expect(r.checkResults.find((c) => c.id === 'diff-size')).toBeUndefined();
  });
});
