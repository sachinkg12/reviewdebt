import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario03: FixtureScenario = {
  id: '03-source-no-tests',
  description: 'Source files changed, no test files changed.',
  prTitle: 'Add user lookup',
  prBody: 'Adds user lookup endpoint.',
  baseFiles: [{ path: 'README.md', content: '# fixture\n' }],
  headFiles: [
    {
      path: 'src/users/lookup.ts',
      content: 'export async function lookup(id: string) {\n  return { id };\n}\n'.repeat(20),
    },
    {
      path: 'src/users/service.ts',
      content: 'export class UserService {\n  find(id: string) { return id; }\n}\n'.repeat(10),
    },
  ],
  context: emptyContext({
    prTitle: 'Add user lookup',
    prBody: 'Adds user lookup endpoint.',
    ciOverallStatus: 'unavailable',
    changedFiles: [
      changedFile('src/users/lookup.ts', { addedLines: 80 }),
      changedFile('src/users/service.ts', { addedLines: 40 }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'low',
    firingChecks: ['missing-tests'],
    scoreRange: [10, 16],
  },
};
