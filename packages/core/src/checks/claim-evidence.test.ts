import { describe, it, expect } from 'vitest';
import { claimEvidenceCheck } from './claim-evidence.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, PullRequestContext } from '../types/context.js';

function ctx(opts: Partial<PullRequestContext> = {}): PullRequestContext {
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: [],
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
    ...opts,
  };
}

function file(path: string, added = 10): ChangedFile {
  return {
    path,
    status: 'modified',
    addedLines: added,
    deletedLines: 0,
    isBinary: false,
    isGenerated: false,
  };
}

describe('claimEvidenceCheck', () => {
  it('returns null when no claim phrases match', () => {
    const r = claimEvidenceCheck.run(ctx({ prBody: 'Fix typo in README.' }), defaultConfig());
    expect(r).toBeNull();
  });

  it('returns null when matched claims are all "ok" (no penalty)', () => {
    // "no dependency changes" is ok if no lockfile changed.
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'no dependency changes here', changedFiles: [file('src/util.ts', 2)] }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('flags "no dependency changes" + lockfile changed as contradicted (+6)', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'no dependency changes here',
        changedFiles: [file('package-lock.json', 5)],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(6);
    expect(r?.evidence.some((e) => e.kind === 'contradicted-claim')).toBe(true);
  });

  it('flags "tests pass" as unsupported when CI is failing (+3)', () => {
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'tests pass', ciOverallStatus: 'failed' }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(3);
    expect(r?.evidence.some((e) => e.kind === 'unsupported-claim')).toBe(true);
  });

  it('does NOT flag "tests pass" when CI is unavailable — cannot confirm or contradict (bug #9)', () => {
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'tests pass locally', ciOverallStatus: 'unavailable' }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('flags "refactor only" over a substantive change to a path containing "test" (bug #4)', () => {
    // attestation.ts is SOURCE, not a test file — a substring match on "test"
    // previously excluded it and missed the contradiction.
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'refactor only', changedFiles: [file('src/attestation.ts', 200)] }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(6);
    expect(r?.evidence.some((e) => e.kind === 'contradicted-claim')).toBe(true);
  });

  it('classifies "tests pass" as ok when CI passed', () => {
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'tests pass', ciOverallStatus: 'passed' }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('flags "small change" + >20 files as contradicted', () => {
    const files = Array.from({ length: 25 }, (_, i) => file(`src/f${i}.ts`));
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'small change', changedFiles: files }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(6);
  });

  it('flags "no behavior change" + source-logic-changed as contradicted', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'no behavior change',
        changedFiles: [file('src/payments/charge.ts', 30)],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(6);
  });

  it('flags "refactor only" + sql file as contradicted', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'refactor only',
        changedFiles: [file('db/migrations/001.sql', 10)],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(6);
  });

  it('flags "no config changes" + yml file as contradicted', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'no config changes',
        changedFiles: [file('config/prod.yml', 5)],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(6);
  });

  it('flags "backward compatible" + openapi change as unsupported', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'backward compatible refactor',
        changedFiles: [file('openapi.yaml', 30)],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(3);
  });

  it('flags "safe change" as always unsupported regardless of diff', () => {
    const r = claimEvidenceCheck.run(
      ctx({ prBody: 'safe change', changedFiles: [file('src/a.ts', 1)] }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(3);
  });

  it('caps total impact at 20', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'tests pass. no behavior change. no dependency changes. no config changes. no database changes. small change.',
        changedFiles: [
          file('package-lock.json', 5), // contradicts no-dependency-changes (+6)
          file('config/prod.yml', 5), // contradicts no-config-changes (+6)
          file('db/migration/001.sql', 5), // contradicts no-behavior-change AND no-database-changes (+6 each)
          ...Array.from({ length: 25 }, (_, i) => file(`src/f${i}.ts`, 10)), // contradicts small-change (+6)
        ],
        ciOverallStatus: 'unavailable', // makes tests-pass unsupported (+3)
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(20);
  });

  it('orders evidence alphabetically by phrase (determinism)', () => {
    const r = claimEvidenceCheck.run(
      ctx({
        prBody: 'tests pass. no behavior change. safe change.',
        changedFiles: [file('src/a.ts', 30)],
        ciOverallStatus: 'unavailable',
      }),
      defaultConfig(),
    );
    const phrases = r?.evidence.map((e) => e.meta?.phrase as string) ?? [];
    expect(phrases).toEqual([...phrases].sort());
  });

  it('integrates with scan: scoreCap and enabled=false work', () => {
    const cfg = defaultConfig();
    cfg.checks['claim-evidence'] = { enabled: true, scoreCap: 4 };
    const r1 = scan({
      context: ctx({
        prBody: 'no dependency changes',
        changedFiles: [file('package-lock.json', 5)],
      }),
      config: cfg,
      checks: [claimEvidenceCheck],
    });
    expect(r1.reviewDebtScore).toBe(4);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'claim-evidence');
    expect(entry?.rawImpact).toBe(6);
    expect(entry?.capped).toBe(true);

    cfg.checks['claim-evidence'] = { enabled: false };
    const r2 = scan({
      context: ctx({
        prBody: 'no dependency changes',
        changedFiles: [file('package-lock.json', 5)],
      }),
      config: cfg,
      checks: [claimEvidenceCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
  });
});
