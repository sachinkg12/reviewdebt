import type { Octokit } from '@octokit/rest';

export interface PullRequestEvent {
  state?: 'open' | 'closed'; merged?: boolean;
  number: number;
  base: { ref: string; sha?: string };
  head: { ref: string; sha?: string; repo?: { full_name?: string } | null };
}
/** Dispatch inputs identify a PR; immutable source revisions always come from GitHub. */
export async function resolvePullRequest(octokit: Octokit, owner: string, repo: string, event: {
  name: string; payload: { pull_request?: unknown }; requestedNumber?: number;
}): Promise<PullRequestEvent> {
  if (event.name === 'workflow_dispatch') {
    if (!Number.isSafeInteger(event.requestedNumber) || event.requestedNumber! < 1) throw new Error('workflow_dispatch requires a positive pr-number input.');
    const { data } = await octokit.pulls.get({ owner, repo, pull_number: event.requestedNumber! });
    return { number: data.number, state: data.state, merged: data.merged, base: data.base, head: data.head };
  }
  if (!['pull_request','pull_request_review','pull_request_review_comment'].includes(event.name) || !event.payload.pull_request) throw new Error('ReviewDebt requires pull_request or an explicit workflow_dispatch PR number.');
  return event.payload.pull_request as PullRequestEvent;
}
/** A newer push must not receive an older analysis. An unavailable check suppresses writes. */
export async function headIsCurrent(octokit: Octokit, owner: string, repo: string, prNumber: number, expected?: string,expectedState?:'open'|'closed'|'merged'): Promise<boolean> {
  if (!expected) return true; // Legacy callers without source revisions preserve their existing behavior.
  try { const { data } = await octokit.pulls.get({ owner, repo, pull_number: prNumber }); const state=data.state==='closed'?(data.merged?'merged':'closed'):data.state==='open'?'open':undefined;return data.head.sha === expected&&(!expectedState||state===expectedState); }
  catch { return false; }
}
