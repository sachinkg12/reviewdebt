import type { Check, CheckResult, EvidenceItem } from '../types/check.js';
import type { PullRequestContext } from '../types/context.js';
import { buildIsTest } from './test-detection.js';

const CAP = 20;
const POINTS_CONTRADICTED = 6;
const POINTS_UNSUPPORTED = 3;
const HIGH_SEVERITY_THRESHOLD = 12;
const SMALL_CHANGE_FILE_LIMIT = 20;
const LOGIC_CHANGE_LINES_THRESHOLD = 5;

const LOCKFILE_RE = /(?:^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|Gemfile\.lock)$/i;
const CONFIG_DIR_RE = /(?:^|\/)config\//i;
const CONFIG_EXT_RE = /\.(ya?ml|toml|ini|env)$/i;
const DB_PATH_RE = /(migration|schema)/i;
const SQL_RE = /\.sql$/i;
const SOURCE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs)$/i;
const API_CONTRACT_RE = /(openapi|swagger)\.(ya?ml|json)$|\.(proto|graphql|gql)$|\/(routes|controllers)\//i;

type Classification = 'contradicted' | 'unsupported' | 'ok';

function classify(
  phrase: string,
  ctx: PullRequestContext,
  isTest: (path: string) => boolean,
): Classification {
  const p = phrase.toLowerCase();

  if (p === 'no dependency changes') {
    return ctx.changedFiles.some((f) => LOCKFILE_RE.test(f.path)) ? 'contradicted' : 'ok';
  }
  if (p === 'no config changes') {
    return ctx.changedFiles.some(
      (f) => CONFIG_DIR_RE.test(f.path) || CONFIG_EXT_RE.test(f.path),
    )
      ? 'contradicted'
      : 'ok';
  }
  if (p === 'no database changes' || p === 'no behavior change' || p === 'refactor only') {
    const logicChanged = ctx.changedFiles.some((f) => {
      if (DB_PATH_RE.test(f.path) || SQL_RE.test(f.path)) return true;
      const isSource = SOURCE_EXT_RE.test(f.path) && !isTest(f.path);
      return isSource && f.addedLines > LOGIC_CHANGE_LINES_THRESHOLD;
    });
    return logicChanged ? 'contradicted' : 'ok';
  }
  if (p === 'tests pass') {
    // 'passed' → ok; 'unavailable' (no CI info, e.g. local CLI) → ok, since we
    // can neither confirm nor contradict the claim; otherwise unsupported.
    if (ctx.ciOverallStatus === 'passed' || ctx.ciOverallStatus === 'unavailable') return 'ok';
    return 'unsupported';
  }
  if (p === 'small change') {
    return ctx.changedFiles.length > SMALL_CHANGE_FILE_LIMIT ? 'contradicted' : 'ok';
  }
  if (p === 'no breaking change' || p === 'backward compatible') {
    return ctx.changedFiles.some((f) => API_CONTRACT_RE.test(f.path)) ? 'unsupported' : 'ok';
  }
  if (p === 'safe change' || p === 'performance improved' || p === 'security fixed') {
    return 'unsupported';
  }
  return 'unsupported';
}

export const claimEvidenceCheck: Check = {
  id: 'claim-evidence',
  title: 'Claim/evidence mismatch',
  run(ctx, cfg): CheckResult | null {
    const isTest = buildIsTest(cfg.testPathPatterns);
    const haystack = `${ctx.prTitle}\n${ctx.prBody}`.toLowerCase();
    const matched: Array<{ phrase: string; classification: Classification }> = [];
    for (const phrase of cfg.customClaimPatterns) {
      if (haystack.includes(phrase.toLowerCase())) {
        const classification = classify(phrase, ctx, isTest);
        if (classification !== 'ok') matched.push({ phrase, classification });
      }
    }
    if (matched.length === 0) return null;

    matched.sort((a, b) => a.phrase.localeCompare(b.phrase));

    let raw = 0;
    const evidence: EvidenceItem[] = [];
    for (const { phrase, classification } of matched) {
      if (classification === 'contradicted') {
        raw += POINTS_CONTRADICTED;
        evidence.push({
          kind: 'contradicted-claim',
          detail: `Claim "${phrase}" appears contradicted by the diff.`,
          meta: { phrase, classification: 'contradicted' },
        });
      } else {
        raw += POINTS_UNSUPPORTED;
        evidence.push({
          kind: 'unsupported-claim',
          detail: `Claim "${phrase}" is not supported by visible evidence.`,
          meta: { phrase, classification: 'unsupported' },
        });
      }
    }

    const total = Math.min(CAP, raw);
    return {
      id: 'claim-evidence',
      title: 'Claim/evidence mismatch',
      severity: total >= HIGH_SEVERITY_THRESHOLD ? 'high' : 'medium',
      scoreImpact: total,
      evidence,
      explanation: 'Claims in the PR description are not supported by visible evidence.',
      reviewerAction: 'Verify or push back on the claims before approving.',
      authorAction: 'Either back up the claim with evidence or remove it from the description.',
    };
  },
};
