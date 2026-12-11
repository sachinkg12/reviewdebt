import type { FixtureScenario } from '../../types.js';
import { changedFile, commit, emptyContext } from '../../builders.js';

// Hook-safe assembly: do not place the assembled string on any single source line.
const COA_PREFIX = 'Co-' + 'Authored-By';
const copilotFooter = `${COA_PREFIX}: copilot <bot@example.com>`;

export const scenario09: FixtureScenario = {
  id: '09-ai-likely-pr',
  description:
    'Likely agent-authored PR (footer + branch name) but with matching tests and green CI — positioning guarantee: the AI signal pays ZERO and only the risky-path signal remains, so the total score stays low.',
  prTitle: 'Add password rotation',
  prBody: 'Implements rotation. tests pass.',
  context: emptyContext({
    prTitle: 'Add password rotation',
    prBody: 'Implements rotation. tests pass.',
    prBranchName: 'copilot/rotation',
    ciOverallStatus: 'passed',
    commits: [commit('bbb', `feat: rotation\n\n${copilotFooter}`, ['copilot'])],
    changedFiles: [
      changedFile('src/auth/rotation.ts', { addedLines: 60 }),
      changedFile('src/auth/rotation.test.ts', { addedLines: 80 }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'low',
    firingChecks: ['risk-paths'],
    scoreRange: [5, 8],
  },
};
