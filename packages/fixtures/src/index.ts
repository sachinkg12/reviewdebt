export * from './types.js';
export * from './builders.js';
export { materializeScenario } from './test-helpers/materialize.js';
export type { MaterializeResult } from './test-helpers/materialize.js';

import type { FixtureScenario } from './types.js';
import { scenario01 } from './scenarios/01-small-safe-tested/index.js';
import { scenario02 } from './scenarios/02-ai-broad-rewrite/index.js';
import { scenario03 } from './scenarios/03-source-no-tests/index.js';
import { scenario04 } from './scenarios/04-dep-lockfile/index.js';
import { scenario05 } from './scenarios/05-config-infra/index.js';
import { scenario06 } from './scenarios/06-claim-mismatch/index.js';
import { scenario07 } from './scenarios/07-public-api/index.js';
import { scenario08 } from './scenarios/08-ci-unavailable-local/index.js';
import { scenario09 } from './scenarios/09-ai-likely-pr/index.js';
import { scenario10 } from './scenarios/10-high-risk-migration/index.js';

export const allScenarios: FixtureScenario[] = [
  scenario01,
  scenario02,
  scenario03,
  scenario04,
  scenario05,
  scenario06,
  scenario07,
  scenario08,
  scenario09,
  scenario10,
];

export {
  scenario01,
  scenario02,
  scenario03,
  scenario04,
  scenario05,
  scenario06,
  scenario07,
  scenario08,
  scenario09,
  scenario10,
};

export const VERSION = '0.1.0';
