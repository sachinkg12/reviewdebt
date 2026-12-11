import type { ReviewDebtConfig, CheckConfig } from '../types/config.js';
import { defaultConfig } from './defaults.js';

export function mergeConfig(user: Partial<ReviewDebtConfig> | undefined): ReviewDebtConfig {
  const base = defaultConfig();
  if (!user) return base;

  const merged: ReviewDebtConfig = {
    thresholds: { ...base.thresholds, ...(user.thresholds ?? {}) },
    // Concatenate base + user, then de-duplicate so a user who re-lists a default
    // pattern does not double-count it (e.g. a repeated claim pattern → double score).
    riskPaths: user.riskPaths ? [...new Set([...base.riskPaths, ...user.riskPaths])] : base.riskPaths,
    testPathPatterns: user.testPathPatterns
      ? [...new Set([...base.testPathPatterns, ...user.testPathPatterns])]
      : base.testPathPatterns,
    generatedFilePatterns: user.generatedFilePatterns
      ? [...new Set([...base.generatedFilePatterns, ...user.generatedFilePatterns])]
      : base.generatedFilePatterns,
    ignorePaths: user.ignorePaths ?? [],
    advisoryOnly: user.advisoryOnly ?? base.advisoryOnly,
    failOnScoreAbove: user.failOnScoreAbove ?? base.failOnScoreAbove,
    commentMode: user.commentMode ?? base.commentMode,
    labels: user.labels ?? [],
    customClaimPatterns: user.customClaimPatterns
      ? [...new Set([...base.customClaimPatterns, ...user.customClaimPatterns])]
      : base.customClaimPatterns,
    checks: { ...base.checks },
  };

  if (user.checks) {
    for (const [id, cfg] of Object.entries(user.checks)) {
      const existing: CheckConfig = merged.checks[id] ?? { enabled: true };
      merged.checks[id] = {
        enabled: cfg?.enabled ?? existing.enabled,
        ...(cfg?.scoreCap !== undefined ? { scoreCap: cfg.scoreCap } : {}),
      };
    }
  }

  return merged;
}
