import type { Check, CheckResult } from '../types/check.js';

const POINTS_LOW_OVERLAP = 10;
const POINTS_MEDIUM_OVERLAP = 5;
const LOW_OVERLAP_THRESHOLD = 0.1;
const MEDIUM_OVERLAP_THRESHOLD = 0.3;
const MIN_TOKEN_LENGTH = 3;

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'or', 'to', 'for', 'in', 'on', 'with', 'by', 'is', 'are',
  'fix', 'bug', 'add', 'remove', 'update', 'change', 'feat', 'refactor', 'chore', 'test',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s/_-]/g, ' ')
    .split(/[\s/_-]+/)
    .filter((t) => t.length >= MIN_TOKEN_LENGTH && !STOP_WORDS.has(t));
}

export const scopeCheck: Check = {
  id: 'scope',
  title: 'Scope vs linked issue',
  run(ctx): CheckResult | null {
    if (ctx.linkedIssues.length === 0) return null;
    if (ctx.changedFiles.length === 0) return null;

    const titleTokens = new Set(tokenize(ctx.prTitle));
    if (titleTokens.size === 0) return null;

    const matched = ctx.changedFiles.filter((f) => {
      const fileTokens = new Set(tokenize(f.path));
      for (const t of titleTokens) {
        if (fileTokens.has(t)) return true;
      }
      return false;
    });

    const overlap = matched.length / ctx.changedFiles.length;
    if (overlap >= MEDIUM_OVERLAP_THRESHOLD) return null;

    const points = overlap < LOW_OVERLAP_THRESHOLD ? POINTS_LOW_OVERLAP : POINTS_MEDIUM_OVERLAP;
    const overlapRounded = Math.round(overlap * 100) / 100;

    return {
      id: 'scope',
      title: 'Scope vs linked issue',
      severity: points >= POINTS_LOW_OVERLAP ? 'high' : 'medium',
      scoreImpact: points,
      evidence: [
        {
          kind: 'scope-overlap',
          detail: `Only ${matched.length}/${ctx.changedFiles.length} changed files match the linked-issue title keywords.`,
          meta: { overlap: overlapRounded, matched: matched.length, total: ctx.changedFiles.length },
        },
      ],
      explanation: 'Possible scope expansion beyond the linked issue.',
      reviewerAction: 'Check whether the change matches the linked issue.',
      authorAction: 'Either narrow the change or link a different issue / update the description.',
    };
  },
};
