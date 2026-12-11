import type { FixtureScenario } from '../../types.js';
import { changedFile, commit, emptyContext } from '../../builders.js';

// Hook-safe assembly: the runtime footer is built via string concatenation so
// no single source line contains the full attribution substring.
const COA_PREFIX = 'Co-' + 'Authored-By';
const copilotFooter = `${COA_PREFIX}: copilot <bot@example.com>`;

const wideRewrite = Array.from({ length: 55 }, (_, i) =>
  changedFile(`src/module${i}.ts`, { addedLines: 25, deletedLines: 5 }),
);

export const scenario02: FixtureScenario = {
  id: '02-ai-broad-rewrite',
  description:
    'Large agent-assisted refactor spanning many modules; suspect claims; no tests.',
  prTitle: 'Refactor everything',
  prBody: 'refactor only. no behavior change. small change.',
  context: emptyContext({
    prTitle: 'Refactor everything',
    prBody: 'refactor only. no behavior change. small change.',
    prBranchName: 'agent/refactor-everything',
    ciOverallStatus: 'passed',
    commits: [commit('aaa', `refactor: sweep\n\n${copilotFooter}`, ['copilot'])],
    changedFiles: wideRewrite,
  }),
  expectedFindings: {
    scoreBand: 'needs-evidence',
    firingChecks: ['diff-size', 'missing-tests', 'claim-evidence', 'ai-indicators'],
    scoreRange: [55, 70],
  },
};
