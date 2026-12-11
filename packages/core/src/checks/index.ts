import type { Check } from '../types/check.js';
import { diffSizeCheck } from './diff-size.js';
import { riskPathsCheck } from './risk-paths.js';
import { missingTestsCheck } from './missing-tests.js';
import { claimEvidenceCheck } from './claim-evidence.js';
import { scopeCheck } from './scope.js';
import { dependencyCheck } from './dependency.js';
import { ciConfidenceCheck } from './ci-confidence.js';
import { aiIndicatorsCheck } from './ai-indicators.js';
import { reviewConcentrationCheck } from './review-concentration.js';
import { publicApiCheck } from './public-api.js';

export const builtinChecks: Check[] = [
  diffSizeCheck,
  riskPathsCheck,
  missingTestsCheck,
  claimEvidenceCheck,
  scopeCheck,
  dependencyCheck,
  ciConfidenceCheck,
  aiIndicatorsCheck,
  reviewConcentrationCheck,
  publicApiCheck,
];
