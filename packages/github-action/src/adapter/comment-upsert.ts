import type { Octokit } from '@octokit/rest';
import { REVIEWDEBT_MARKER } from '@reviewdebt/reporters';
import { guard } from './permission-guard.js';

export type CommentMode = 'upsert' | 'append' | 'off';

export interface UpsertArgs {
  octokit: Octokit;
  owner: string;
  repo: string;
  prNumber: number;
  body: string;
  mode: CommentMode;
  author?: string;
}

export interface UpsertResult {
  posted: boolean;
  updatedExisting: boolean;
  permissionDenied: boolean;
}

interface RawComment {
  id: number;
  body: string | null;
  user?: { login?: string };
}

/**
 * Post or update the ReviewDebt PR comment.
 *
 * - `upsert` (default): list existing comments, find the one containing
 *   the REVIEWDEBT_MARKER (top OR bottom — `includes` matches either),
 *   update it if found, else create a new one.
 * - `append`: always create a new comment (audit-trail mode).
 * - `off`: no-op, no API calls.
 *
 * Every Octokit call goes through `guard()` — on 401/403 the result reports
 * `permissionDenied: true` and the Action continues without failing.
 */
export async function upsertReviewDebtComment(args: UpsertArgs): Promise<UpsertResult> {
  if (args.mode === 'off') {
    return { posted: false, updatedExisting: false, permissionDenied: false };
  }

  if (args.mode === 'append') {
    const created = await guard('issues.createComment', () =>
      args.octokit.issues.createComment({
        owner: args.owner,
        repo: args.repo,
        issue_number: args.prNumber,
        body: args.body,
      }),
    );
    return {
      posted: created.ok,
      updatedExisting: false,
      permissionDenied: !created.ok && created.status === 403,
    };
  }

  // upsert
  const listed = await guard('issues.listComments', () =>
    args.octokit.paginate(args.octokit.issues.listComments, {
      owner: args.owner,
      repo: args.repo,
      issue_number: args.prNumber,
      per_page: 100,
    }),
  );

  if (!listed.ok) {
    return {
      posted: false,
      updatedExisting: false,
      permissionDenied: listed.status === 403 || listed.status === 401,
    };
  }

  const comments = (listed.value ?? []) as RawComment[];
  const existing = comments.find((c) => c.user?.login?.toLowerCase() === (args.author ?? 'github-actions[bot]').toLowerCase() && c.body?.includes(REVIEWDEBT_MARKER));

  if (existing) {
    const updated = await guard('issues.updateComment', () =>
      args.octokit.issues.updateComment({
        owner: args.owner,
        repo: args.repo,
        comment_id: existing.id,
        body: args.body,
      }),
    );
    return {
      posted: updated.ok,
      updatedExisting: updated.ok,
      permissionDenied: !updated.ok && updated.status === 403,
    };
  }

  const created = await guard('issues.createComment', () =>
    args.octokit.issues.createComment({
      owner: args.owner,
      repo: args.repo,
      issue_number: args.prNumber,
      body: args.body,
    }),
  );
  return {
    posted: created.ok,
    updatedExisting: false,
    permissionDenied: !created.ok && created.status === 403,
  };
}
