import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario10: FixtureScenario = {
  id: '10-high-risk-migration',
  description:
    'Database migration + auth change + OpenAPI change + claim mismatch + CI failed. Heavy review burden.',
  prTitle: 'DB migration for users',
  prBody: 'no breaking change. backward compatible. small change.',
  context: emptyContext({
    prTitle: 'DB migration for users',
    prBody: 'no breaking change. backward compatible. small change.',
    ciOverallStatus: 'failed',
    changedFiles: [
      changedFile('db/migration/0007_users.sql', { addedLines: 40 }),
      changedFile('src/auth/login.ts', { addedLines: 30 }),
      changedFile('openapi.yaml', { addedLines: 20 }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'needs-evidence',
    firingChecks: [
      'risk-paths',
      'missing-tests',
      'claim-evidence',
      'ci-confidence',
      'public-api',
    ],
    scoreRange: [50, 65],
  },
};
