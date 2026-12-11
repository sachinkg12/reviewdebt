import { describe, it, expect } from 'vitest';
import { publicApiCheck } from './public-api.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, PullRequestContext } from '../types/context.js';

function ctx(paths: string[]): PullRequestContext {
  const files: ChangedFile[] = paths.map((p) => ({
    path: p,
    status: 'modified',
    addedLines: 1,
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

describe('publicApiCheck', () => {
  it('returns null when no public-API artifacts changed', () => {
    expect(publicApiCheck.run(ctx(['src/util/foo.ts']), defaultConfig())).toBeNull();
  });

  it('+10 for OpenAPI yaml change', () => {
    expect(publicApiCheck.run(ctx(['openapi.yaml']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+10 for swagger json change', () => {
    expect(publicApiCheck.run(ctx(['swagger.json']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+10 for protobuf change', () => {
    expect(publicApiCheck.run(ctx(['service/api.proto']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+10 for GraphQL schema change (.graphql)', () => {
    expect(publicApiCheck.run(ctx(['schema.graphql']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+10 for GraphQL schema change (.gql)', () => {
    expect(publicApiCheck.run(ctx(['schema.gql']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+10 for routes/ folder change', () => {
    expect(publicApiCheck.run(ctx(['src/routes/users.ts']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+10 for controllers/ folder change', () => {
    expect(publicApiCheck.run(ctx(['src/controllers/auth.ts']), defaultConfig())?.scoreImpact).toBe(10);
  });

  it('+5 alone for versioned API folder change (api/vN/)', () => {
    // Path matches versioned regex but not any contract pattern → +5 only
    expect(publicApiCheck.run(ctx(['api/v2/users.ts']), defaultConfig())?.scoreImpact).toBe(5);
  });

  it('+15 (capped) when both contract and versioned trigger', () => {
    expect(
      publicApiCheck.run(ctx(['openapi.yaml', 'api/v2/users.ts']), defaultConfig())?.scoreImpact,
    ).toBe(15);
  });

  it('caps at 15 even with many contract matches', () => {
    expect(
      publicApiCheck.run(ctx(['openapi.yaml', 'schema.graphql', 'service/api.proto', 'api/v2/x.ts']), defaultConfig())?.scoreImpact,
    ).toBe(15);
  });

  it('evidence sorted by (kind, path) for determinism', () => {
    const r = publicApiCheck.run(
      ctx(['schema.graphql', 'openapi.yaml', 'api/v2/users.ts']),
      defaultConfig(),
    );
    const kinds = r?.evidence.map((e) => e.kind);
    // 'api-contract' < 'versioned-api', so all api-contract entries first
    const contractIndex = kinds?.findIndex((k) => k === 'versioned-api') ?? -1;
    if (contractIndex > 0) {
      expect(kinds?.slice(0, contractIndex).every((k) => k === 'api-contract')).toBe(true);
      expect(kinds?.slice(contractIndex).every((k) => k === 'versioned-api')).toBe(true);
    }
    // Within 'api-contract', paths sorted alphabetically: openapi.yaml < schema.graphql
    const contractPaths = r?.evidence.filter((e) => e.kind === 'api-contract').map((e) => e.path);
    expect(contractPaths).toEqual(['openapi.yaml', 'schema.graphql']);
  });

  it('integrates with scan: scoreCap and enabled=false', () => {
    const cfg = defaultConfig();
    cfg.checks['public-api'] = { enabled: true, scoreCap: 6 };
    const r1 = scan({
      context: ctx(['openapi.yaml']),
      config: cfg,
      checks: [publicApiCheck],
    });
    expect(r1.reviewDebtScore).toBe(6);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'public-api');
    expect(entry?.rawImpact).toBe(10);
    expect(entry?.capped).toBe(true);

    cfg.checks['public-api'] = { enabled: false };
    const r2 = scan({
      context: ctx(['openapi.yaml']),
      config: cfg,
      checks: [publicApiCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
  });
});
