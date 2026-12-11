import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario01: FixtureScenario = {
  id: '01-small-safe-tested',
  description: 'Small focused change with matching tests; healthy PR (no findings).',
  prTitle: 'Add greet() helper',
  prBody: 'Adds a small helper. tests pass.',
  baseFiles: [
    {
      path: 'src/util.ts',
      content: 'export function add(a: number, b: number) { return a + b; }\n',
    },
    {
      path: 'src/util.test.ts',
      content:
        "import { add } from './util';\nimport { test, expect } from 'vitest';\ntest('add', () => expect(add(1, 2)).toBe(3));\n",
    },
  ],
  headFiles: [
    {
      path: 'src/util.ts',
      content:
        'export function add(a: number, b: number) { return a + b; }\nexport function greet(name: string) { return `Hello, ${name}`; }\n',
    },
    {
      path: 'src/util.test.ts',
      content:
        "import { add, greet } from './util';\nimport { test, expect } from 'vitest';\ntest('add', () => expect(add(1, 2)).toBe(3));\ntest('greet', () => expect(greet('world')).toBe('Hello, world'));\n",
    },
  ],
  context: emptyContext({
    prTitle: 'Add greet() helper',
    prBody: 'Adds a small helper. tests pass.',
    ciOverallStatus: 'passed',
    changedFiles: [
      changedFile('src/util.ts', { addedLines: 1 }),
      changedFile('src/util.test.ts', { addedLines: 2 }),
    ],
  }),
  expectedFindings: { scoreBand: 'low', firingChecks: [], scoreRange: [0, 5] },
};
