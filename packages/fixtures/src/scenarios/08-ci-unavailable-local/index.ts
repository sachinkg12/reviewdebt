import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario08: FixtureScenario = {
  id: '08-ci-unavailable-local',
  description:
    'Tiny PR run from the local CLI without a GitHub token; CI data is unavailable, NOT missing — no penalty.',
  prTitle: 'Local scan demo',
  prBody: '',
  context: emptyContext({
    prTitle: 'Local scan demo',
    ciOverallStatus: 'unavailable',
    changedFiles: [
      changedFile('src/foo.ts', { addedLines: 5 }),
      changedFile('src/foo.test.ts', { addedLines: 5 }),
    ],
  }),
  expectedFindings: { scoreBand: 'low', firingChecks: [], scoreRange: [0, 5] },
};
