import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario04: FixtureScenario = {
  id: '04-dep-lockfile',
  description: 'Pure lockfile bump in two ecosystems; PR body contradicts the diff.',
  prTitle: 'Bump deps',
  prBody: 'no dependency changes here (just bumps).',
  context: emptyContext({
    prTitle: 'Bump deps',
    prBody: 'no dependency changes here (just bumps).',
    ciOverallStatus: 'passed',
    changedFiles: [
      changedFile('package-lock.json', { addedLines: 200, deletedLines: 150, isGenerated: true }),
      changedFile('Cargo.lock', { addedLines: 100, deletedLines: 90, isGenerated: true }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'low',
    firingChecks: ['diff-size', 'claim-evidence', 'dependency'],
    scoreRange: [20, 24],
  },
};
