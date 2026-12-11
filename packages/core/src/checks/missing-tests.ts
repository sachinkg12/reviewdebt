import type { Check, CheckResult } from '../types/check.js';
import { buildIsTest, looksLikeSource } from './test-detection.js';

// Named constants keep scoring thresholds consistent.
const POINTS_MISSING_ENTIRELY = 12;
const POINTS_THIN_RATIO = 5;
const THIN_RATIO_THRESHOLD = 5;

export const missingTestsCheck: Check = {
  id: 'missing-tests',
  title: 'Missing test evidence',
  run(ctx, cfg): CheckResult | null {
    const isTest = buildIsTest(cfg.testPathPatterns);
    const sourceFiles = ctx.changedFiles.filter(
      (f) => looksLikeSource(f.path) && !isTest(f.path),
    );
    if (sourceFiles.length === 0) return null;

    const testFiles = ctx.changedFiles.filter((f) => isTest(f.path));

    if (testFiles.length === 0) {
      return {
        id: 'missing-tests',
        title: 'Missing test evidence',
        severity: 'medium',
        scoreImpact: POINTS_MISSING_ENTIRELY,
        evidence: [
          {
            kind: 'missing-tests',
            detail: `${sourceFiles.length} source file(s) changed; no test files changed.`,
            meta: { sourceCount: sourceFiles.length, testCount: 0 },
          },
        ],
        explanation: 'Source changed but no tests were added or updated.',
        reviewerAction: 'Ask the author to attach test evidence.',
        authorAction: 'Add or update tests for the changed behavior.',
      };
    }

    const ratio = sourceFiles.length / testFiles.length;
    if (ratio > THIN_RATIO_THRESHOLD) {
      return {
        id: 'missing-tests',
        title: 'Missing test evidence',
        severity: 'low',
        scoreImpact: POINTS_THIN_RATIO,
        evidence: [
          {
            kind: 'missing-tests',
            detail: `Source/test file ratio is ${sourceFiles.length}:${testFiles.length} (>${THIN_RATIO_THRESHOLD}:1).`,
            meta: { sourceCount: sourceFiles.length, testCount: testFiles.length },
          },
        ],
        explanation: 'Tests changed but appear thin relative to the source change.',
        reviewerAction: 'Check whether the test coverage matches the surface area of the change.',
        authorAction: 'Add tests for the un-covered surface area.',
      };
    }

    return null;
  },
};
