import { describe, it, expect } from 'vitest';
import { riskPathsCheck } from './risk-paths.js';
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

describe('riskPathsCheck', () => {
  it('returns null when no risky paths touched', () => {
    expect(riskPathsCheck.run(ctx(['src/util/foo.ts']), defaultConfig())).toBeNull();
  });

  it('fires +5 for one risky category hit', () => {
    const r = riskPathsCheck.run(ctx(['src/auth/login.ts']), defaultConfig());
    expect(r?.scoreImpact).toBe(5);
  });

  it('deduplicates: 5 files under auth/ count as one auth hit', () => {
    const r = riskPathsCheck.run(
      ctx(['src/auth/a.ts', 'src/auth/b.ts', 'src/auth/c.ts', 'src/auth/d.ts', 'src/auth/e.ts']),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(5);
  });

  it('+5 per distinct category', () => {
    const r = riskPathsCheck.run(
      ctx(['src/auth/a.ts', 'db/migration/001.sql', 'config/prod.yaml']),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(15);
  });

  it('caps at 25 when many distinct categories fire', () => {
    const r = riskPathsCheck.run(
      ctx([
        'src/auth/a.ts',
        'db/migration/001.sql',
        'config/prod.yaml',
        'infra/main.tf',
        '.github/workflows/ci.yml',
        'crypto/keys.ts',
        'logging/log.ts',
      ]),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(25);
  });

  it('respects custom riskPaths from config (additive over defaults)', () => {
    const cfg = defaultConfig();
    cfg.riskPaths = [...cfg.riskPaths, 'my-vault'];
    const r = riskPathsCheck.run(ctx(['src/my-vault/x.ts']), cfg);
    expect(r?.scoreImpact).toBe(5);
  });

  it('attaches category to each evidence item meta', () => {
    const r = riskPathsCheck.run(ctx(['src/auth/login.ts']), defaultConfig());
    expect(r?.evidence[0]?.meta?.category).toBe('auth');
  });

  it('attaches fileCount to evidence meta', () => {
    const r = riskPathsCheck.run(
      ctx(['src/auth/a.ts', 'src/auth/b.ts', 'src/auth/c.ts']),
      defaultConfig(),
    );
    const authEvidence = r?.evidence.find((e) => e.meta?.category === 'auth');
    expect(authEvidence?.meta?.fileCount).toBe(3);
  });

  it('evidence lists the first matching path alphabetically', () => {
    const r = riskPathsCheck.run(
      ctx(['src/auth/zeta.ts', 'src/auth/alpha.ts', 'src/auth/mu.ts']),
      defaultConfig(),
    );
    const authEvidence = r?.evidence.find((e) => e.meta?.category === 'auth');
    expect(authEvidence?.path).toBe('src/auth/alpha.ts');
  });

  it('evidence is sorted alphabetically by category', () => {
    const r = riskPathsCheck.run(
      ctx(['crypto/keys.ts', 'src/auth/a.ts', 'db/migration/001.sql']),
      defaultConfig(),
    );
    const categories = r?.evidence.map((e) => e.meta?.category as string) ?? [];
    expect(categories).toEqual(['auth', 'crypto', 'migration']);
  });

  it('matches substring categories like ".github/workflows"', () => {
    const r = riskPathsCheck.run(ctx(['.github/workflows/release.yml']), defaultConfig());
    expect(r?.scoreImpact).toBeGreaterThan(0);
    const evidence = r?.evidence ?? [];
    const hitCategories = evidence.map((e) => e.meta?.category as string);
    expect(hitCategories).toContain('.github/workflows');
  });

  it('produces identical output for identical input (determinism)', () => {
    const paths = ['src/auth/x.ts', 'db/migration/m.sql', 'config/dev.yml'];
    const a = riskPathsCheck.run(ctx(paths), defaultConfig());
    const b = riskPathsCheck.run(ctx(paths), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: scoreCap caps the impact and enabled=false skips', () => {
    const paths = [
      'src/auth/a.ts',
      'db/migration/001.sql',
      'config/prod.yaml',
      'infra/main.tf',
    ]; // raw impact = 20
    const cfg = defaultConfig();
    cfg.checks['risk-paths'] = { enabled: true, scoreCap: 8 };
    const r1 = scan({ context: ctx(paths), config: cfg, checks: [riskPathsCheck] });
    expect(r1.reviewDebtScore).toBe(8);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'risk-paths');
    expect(entry?.rawImpact).toBe(20);
    expect(entry?.appliedImpact).toBe(8);
    expect(entry?.capped).toBe(true);

    cfg.checks['risk-paths'] = { enabled: false };
    const r2 = scan({ context: ctx(paths), config: cfg, checks: [riskPathsCheck] });
    expect(r2.reviewDebtScore).toBe(0);
    expect(r2.checkResults.find((c) => c.id === 'risk-paths')).toBeUndefined();
  });
});

describe('riskPathsCheck — conservative matching', () => {
  it('matches an UPPERCASE auth segment (case-insensitive)', () => {
    const r = riskPathsCheck.run(ctx(['src/AUTH/login.ts']), defaultConfig());
    expect(r?.evidence.map((e) => e.meta?.category)).toContain('auth');
  });

  it('matches alias "authentication" under auth category', () => {
    const r = riskPathsCheck.run(ctx(['src/authentication/session.ts']), defaultConfig());
    expect(r?.evidence.map((e) => e.meta?.category)).toContain('auth');
  });

  it('matches alias "authorization" under auth category', () => {
    const r = riskPathsCheck.run(ctx(['src/authorization/policy.ts']), defaultConfig());
    expect(r?.evidence.map((e) => e.meta?.category)).toContain('auth');
  });

  it('does NOT match "author" under auth category (no false positive)', () => {
    const r = riskPathsCheck.run(ctx(['src/author/bio.ts']), defaultConfig());
    expect(r).toBeNull();
  });

  it('does NOT match "pkg-config-helper" under config category (hyphenated segment is one token)', () => {
    const r = riskPathsCheck.run(ctx(['src/pkg-config-helper/index.ts']), defaultConfig());
    expect(r).toBeNull();
  });

  it('matches a top-level config/ directory under config category', () => {
    const r = riskPathsCheck.run(ctx(['config/app.yml']), defaultConfig());
    expect(r?.evidence.map((e) => e.meta?.category)).toContain('config');
  });
});
