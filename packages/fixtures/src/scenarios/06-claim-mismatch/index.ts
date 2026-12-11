import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario06: FixtureScenario = {
  id: '06-claim-mismatch',
  description:
    'PR claims "no behavior change" + "refactor only" + "tests pass" but source logic changed and CI is unavailable.',
  prTitle: 'Refactor payment service',
  prBody: 'no behavior change. refactor only. tests pass.',
  context: emptyContext({
    prTitle: 'Refactor payment service',
    prBody: 'no behavior change. refactor only. tests pass.',
    ciOverallStatus: 'unavailable',
    changedFiles: [
      changedFile('src/payments/charge.ts', { addedLines: 30, deletedLines: 15 }),
      changedFile('src/payments/refund.ts', { addedLines: 20, deletedLines: 10 }),
      // Test file present but unchanged keeps missing-tests from firing — the
      // intent is to exercise claim/evidence only, with no other signal.
      changedFile('src/payments/charge.test.ts', { addedLines: 0, deletedLines: 0 }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'low',
    firingChecks: ['claim-evidence'],
    scoreRange: [12, 18],
  },
};
