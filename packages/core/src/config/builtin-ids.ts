export const BUILTIN_CHECK_IDS = [
  'diff-size',
  'risk-paths',
  'missing-tests',
  'claim-evidence',
  'scope',
  'dependency',
  'ci-confidence',
  'ai-indicators',
  'review-concentration',
  'public-api',
] as const;

export type BuiltinCheckId = (typeof BUILTIN_CHECK_IDS)[number];

export const BUILTIN_TOP_LEVEL_KEYS = [
  'thresholds',
  'riskPaths',
  'testPathPatterns',
  'generatedFilePatterns',
  'ignorePaths',
  'advisoryOnly',
  'failOnScoreAbove',
  'commentMode',
  'labels',
  'customClaimPatterns',
  'checks',
] as const;
