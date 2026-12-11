import { describe, it, expect } from 'vitest';
import { dependencyCheck } from './dependency.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, PullRequestContext } from '../types/context.js';

function ctx(paths: string[]): PullRequestContext {
  const files: ChangedFile[] = paths.map((p) => ({
    path: p,
    status: 'modified',
    addedLines: 5,
    deletedLines: 0,
    isBinary: false,
    isGenerated: false,
  }));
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

describe('dependencyCheck', () => {
  it('returns null when no manifest or lockfile changed', () => {
    expect(dependencyCheck.run(ctx(['src/foo.ts']), defaultConfig())).toBeNull();
  });

  it('+5 when only a lockfile changed', () => {
    expect(dependencyCheck.run(ctx(['package-lock.json']), defaultConfig())?.scoreImpact).toBe(5);
  });

  it('+3 when only a manifest changed (no lockfile)', () => {
    expect(dependencyCheck.run(ctx(['package.json']), defaultConfig())?.scoreImpact).toBe(3);
  });

  it('+5 (not +8) when both lockfile and matching manifest changed (same ecosystem)', () => {
    // lockfile present → +5 (POINTS_LOCKFILE); hasManifestOnly is false; same ecosystem → no multi-ecosystem bonus.
    expect(
      dependencyCheck.run(ctx(['package.json', 'package-lock.json']), defaultConfig())?.scoreImpact,
    ).toBe(5);
  });

  it('+8 (lockfile + multi-ecosystem) when two ecosystems' + " 'lockfiles' present", () => {
    // package-lock.json (npm) + Cargo.lock (rust) → +5 lockfile + +3 multi = 8
    expect(
      dependencyCheck.run(ctx(['package-lock.json', 'Cargo.lock']), defaultConfig())?.scoreImpact,
    ).toBe(8);
  });

  it('+6 (manifest-only + multi-ecosystem) when two manifests in different ecosystems', () => {
    // package.json (npm) + Cargo.toml (rust) → +3 manifest-only + +3 multi = 6
    expect(
      dependencyCheck.run(ctx(['package.json', 'Cargo.toml']), defaultConfig())?.scoreImpact,
    ).toBe(6);
  });

  it('caps at 10 when many lockfiles across many ecosystems', () => {
    expect(
      dependencyCheck.run(
        ctx(['package-lock.json', 'Cargo.lock', 'go.sum', 'poetry.lock', 'Gemfile.lock']),
        defaultConfig(),
      )?.scoreImpact,
    ).toBe(10);
  });

  it('records ecosystem in evidence meta', () => {
    const r = dependencyCheck.run(ctx(['package-lock.json']), defaultConfig());
    expect(r?.evidence[0]?.meta?.ecosystem).toBe('npm');
  });

  it('records correct evidence kind (lockfile vs manifest)', () => {
    const r = dependencyCheck.run(ctx(['package-lock.json', 'package.json']), defaultConfig());
    const lockEv = r?.evidence.find((e) => e.path === 'package-lock.json');
    const manEv = r?.evidence.find((e) => e.path === 'package.json');
    expect(lockEv?.kind).toBe('lockfile');
    expect(manEv?.kind).toBe('manifest');
  });

  it('per-file evidence sorted alphabetically by path (determinism)', () => {
    const r = dependencyCheck.run(
      ctx(['Cargo.lock', 'package-lock.json', 'go.sum']),
      defaultConfig(),
    );
    const paths = r?.evidence
      .filter((e) => e.kind === 'lockfile' || e.kind === 'manifest')
      .map((e) => e.path);
    expect(paths).toEqual(['Cargo.lock', 'go.sum', 'package-lock.json']);
  });

  it('emits ecosystem-count summary evidence when multi-ecosystem', () => {
    const r = dependencyCheck.run(
      ctx(['package-lock.json', 'Cargo.lock', 'go.sum']),
      defaultConfig(),
    );
    const summary = r?.evidence.find((e) => e.kind === 'ecosystem-count');
    expect(summary).toBeDefined();
    expect(summary?.meta?.ecosystemCount).toBe(3);
    expect(summary?.detail).toContain('3 ecosystems');
  });

  it('omits ecosystem-count summary for single-ecosystem changes', () => {
    const r = dependencyCheck.run(ctx(['package-lock.json', 'package.json']), defaultConfig());
    const summary = r?.evidence.find((e) => e.kind === 'ecosystem-count');
    expect(summary).toBeUndefined();
  });

  it('matches lockfiles in nested directories', () => {
    expect(dependencyCheck.run(ctx(['frontend/package-lock.json']), defaultConfig())?.scoreImpact).toBe(5);
  });

  it('integrates with scan: scoreCap and enabled=false', () => {
    const cfg = defaultConfig();
    cfg.checks['dependency'] = { enabled: true, scoreCap: 4 };
    const r1 = scan({
      context: ctx(['package-lock.json']),
      config: cfg,
      checks: [dependencyCheck],
    });
    expect(r1.reviewDebtScore).toBe(4);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'dependency');
    expect(entry?.rawImpact).toBe(5);
    expect(entry?.capped).toBe(true);

    cfg.checks['dependency'] = { enabled: false };
    const r2 = scan({
      context: ctx(['package-lock.json']),
      config: cfg,
      checks: [dependencyCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
  });
});
