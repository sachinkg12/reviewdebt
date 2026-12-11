import type { Check, CheckResult } from '../types/check.js';
import type { CiStatus } from '../types/context.js';

const CAP = 20;
const POINTS = {
  failed: 20,
  missing: 12,
  pending: 8,
} as const;

type FiringStatus = keyof typeof POINTS;

function actionStringsFor(status: FiringStatus): {
  reviewerAction: string;
  authorAction: string;
} {
  if (status === 'failed') {
    return {
      reviewerAction: 'Block on a green CI before reviewing.',
      authorAction: 'Fix the failing tests or CI checks.',
    };
  }
  return {
    reviewerAction: 'Wait for CI to complete before merging.',
    authorAction: 'Wait for the pipeline to finish.',
  };
}

export const ciConfidenceCheck: Check = {
  id: 'ci-confidence',
  title: 'CI confidence',
  run(ctx): CheckResult | null {
    const status: CiStatus = ctx.ciOverallStatus;
    if (status === 'passed' || status === 'unavailable') return null;

    const points = Math.min(CAP, POINTS[status]);
    const actions = actionStringsFor(status);

    return {
      id: 'ci-confidence',
      title: 'CI confidence',
      severity: status === 'failed' ? 'high' : 'medium',
      scoreImpact: points,
      evidence: [
        {
          kind: 'ci-status',
          detail: `CI status: ${status}`,
          meta: { status },
        },
      ],
      explanation: `CI did not pass cleanly (status: ${status}).`,
      reviewerAction: actions.reviewerAction,
      authorAction: actions.authorAction,
    };
  },
};
