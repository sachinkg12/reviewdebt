import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario07: FixtureScenario = {
  id: '07-public-api',
  description:
    'OpenAPI spec changed alongside a versioned API folder; PR body claims backward compatibility without evidence.',
  prTitle: 'Add v2 users endpoint',
  prBody: 'backward compatible. small change.',
  context: emptyContext({
    prTitle: 'Add v2 users endpoint',
    prBody: 'backward compatible. small change.',
    ciOverallStatus: 'passed',
    changedFiles: [
      changedFile('openapi.yaml', { addedLines: 40 }),
      changedFile('src/api/v2/users.ts', { addedLines: 60 }),
      changedFile('src/api/v2/users.test.ts', { addedLines: 30 }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'low',
    firingChecks: ['claim-evidence', 'public-api'],
    scoreRange: [15, 22],
  },
};
