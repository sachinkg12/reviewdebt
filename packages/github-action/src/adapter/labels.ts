import type { Octokit } from '@octokit/rest';
import { guard } from './permission-guard.js';

export interface ApplyLabelsArgs {
  octokit: Octokit;
  owner: string;
  repo: string;
  prNumber: number;
  labels: string[];
}

export interface ApplyLabelsResult {
  applied: boolean;
  permissionDenied: boolean;
}

/**
 * Apply labels to a PR. **Best-effort only** — labels are not part of the
 * Action's core contract, so any failure (403, network, etc.) logs a
 * warning and is otherwise silent. The Action never fails because labels
 * couldn't be applied.
 *
 * No-op when `labels` is empty (the typical case — labels are opt-in
 * via `.reviewdebt.yml`).
 */
export async function applyLabels(args: ApplyLabelsArgs): Promise<ApplyLabelsResult> {
  if (args.labels.length === 0) {
    return { applied: false, permissionDenied: false };
  }
  const r = await guard('issues.addLabels', () =>
    args.octokit.issues.addLabels({
      owner: args.owner,
      repo: args.repo,
      issue_number: args.prNumber,
      labels: args.labels,
    }),
  );
  return {
    applied: r.ok,
    permissionDenied: !r.ok && r.status === 403,
  };
}
