import type { FixtureScenario } from '../../types.js';
import { changedFile, emptyContext } from '../../builders.js';

export const scenario05: FixtureScenario = {
  id: '05-config-infra',
  description: 'Config + infra + workflow change with claim mismatch and pending CI.',
  prTitle: 'Tune Terraform + prod config',
  prBody: 'small change. no config changes.',
  context: emptyContext({
    prTitle: 'Tune Terraform + prod config',
    prBody: 'small change. no config changes.',
    ciOverallStatus: 'pending',
    changedFiles: [
      changedFile('infra/main.tf', { addedLines: 30 }),
      changedFile('config/prod.yaml', { addedLines: 12 }),
      changedFile('.github/workflows/deploy.yml', { addedLines: 5 }),
    ],
  }),
  expectedFindings: {
    scoreBand: 'normal',
    firingChecks: ['risk-paths', 'claim-evidence', 'ci-confidence'],
    scoreRange: [26, 34],
  },
};
