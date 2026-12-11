import type { Check, CheckResult, EvidenceItem } from '../types/check.js';

const CAP = 15;
const POINTS_CONTRACT = 10;
const POINTS_VERSIONED = 5;

const CONTRACT_PATTERNS: RegExp[] = [
  /(^|\/)(openapi|swagger)\.(ya?ml|json)$/i,
  /\.proto$/i,
  /\.(graphql|gql)$/i,
  /(^|\/)routes\//i,
  /(^|\/)controllers\//i,
];

const VERSIONED_FOLDER = /(^|\/)(api|v\d+)\/v\d+\//i;

function matchesContract(path: string): boolean {
  return CONTRACT_PATTERNS.some((re) => re.test(path));
}

export const publicApiCheck: Check = {
  id: 'public-api',
  title: 'Public API change',
  run(ctx): CheckResult | null {
    const evidence: EvidenceItem[] = [];
    let hasContract = false;
    let hasVersioned = false;

    for (const f of ctx.changedFiles) {
      if (matchesContract(f.path)) {
        hasContract = true;
        evidence.push({
          kind: 'api-contract',
          detail: `Public API artifact changed: ${f.path}`,
          path: f.path,
        });
      }
      if (VERSIONED_FOLDER.test(f.path)) {
        hasVersioned = true;
        evidence.push({
          kind: 'versioned-api',
          detail: `Versioned API folder change: ${f.path}`,
          path: f.path,
        });
      }
    }

    let raw = 0;
    if (hasContract) raw += POINTS_CONTRACT;
    if (hasVersioned) raw += POINTS_VERSIONED;

    if (raw === 0) return null;

    // Sort evidence by (kind, path) for determinism.
    evidence.sort((a, b) =>
      a.kind === b.kind ? (a.path ?? '').localeCompare(b.path ?? '') : a.kind.localeCompare(b.kind),
    );

    return {
      id: 'public-api',
      title: 'Public API change',
      severity: 'high',
      scoreImpact: Math.min(CAP, raw),
      evidence,
      explanation: 'PR changes public API surface.',
      reviewerAction: 'Verify backwards compatibility and that downstream consumers are notified.',
      authorAction: 'Document the API change and the compatibility story in the PR body.',
    };
  },
};
