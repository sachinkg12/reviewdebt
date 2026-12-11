import type { ReviewDebtConfig } from '../types/config.js';
import { BUILTIN_CHECK_IDS } from './builtin-ids.js';

export const DEFAULT_RISK_PATHS = [
  'auth', 'security', 'permissions', 'roles',
  'database', 'migration', 'schema',
  'config', 'infra', 'terraform', 'helm', 'kubernetes',
  '.github/workflows', 'ci',
  'dependencies', 'lockfiles',
  'public-api', 'api-contracts',
  'serialization', 'deserialization',
  'crypto', 'secrets',
  'logging', 'observability',
];

export const DEFAULT_TEST_PATTERNS = [
  '**/test/**', '**/tests/**', '**/spec/**', '**/__tests__/**',
  '**/*.test.*', '**/*.spec.*',
  '**/src/test/**',
];

export const DEFAULT_GENERATED_PATTERNS = [
  '**/dist/**', '**/build/**', '**/coverage/**',
  '**/*.min.js', '**/*.bundle.js',
  '**/*.generated.*', '**/*.gen.*',
  '**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml',
  '**/poetry.lock', '**/Pipfile.lock', '**/Cargo.lock', '**/go.sum', '**/Gemfile.lock',
];

export const DEFAULT_CLAIM_PATTERNS = [
  'tests pass',
  'no behavior change',
  'refactor only',
  'small change',
  'safe change',
  'no breaking change',
  'no dependency changes',
  'no config changes',
  'no database changes',
  'backward compatible',
  'performance improved',
  'security fixed',
];

export function defaultConfig(): ReviewDebtConfig {
  const checks: Record<string, { enabled: boolean }> = {};
  for (const id of BUILTIN_CHECK_IDS) checks[id] = { enabled: true };
  return {
    thresholds: {
      baseMinutes: 5,
      minutesPerFile: 0.5,
      minutesPerLine: 0.02,
      minutesPerRiskCategory: 5,
      minutesForMissingTests: 8,
      minutesPerContradictedClaim: 4,
      minutesPerDependencyManifest: 5,
      minutesForPublicApi: 6,
      minutesForCiFailed: 10,
      minutesForCiPendingOrMissing: 4,
    },
    riskPaths: [...DEFAULT_RISK_PATHS],
    testPathPatterns: [...DEFAULT_TEST_PATTERNS],
    generatedFilePatterns: [...DEFAULT_GENERATED_PATTERNS],
    ignorePaths: [],
    advisoryOnly: true,
    failOnScoreAbove: null,
    commentMode: 'upsert',
    labels: [],
    customClaimPatterns: [...DEFAULT_CLAIM_PATTERNS],
    checks,
  };
}
