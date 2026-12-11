import * as core from '@actions/core';

/**
 * Wraps an Octokit call (or any async operation) so the Action degrades
 * gracefully on 401/403 instead of crashing. The Action must never fail
 * the workflow because of a missing permission — outputs and step summary
 * are always written first.
 *
 * On success: returns { ok: true, value }.
 * On 401/403 or any other thrown error: logs a structured warning via
 * `@actions/core.warning` and returns { ok: false, reason, status }.
 */

export interface GuardSuccess<T> {
  ok: true;
  value: T;
}

export interface GuardFailure {
  ok: false;
  reason: string;
  status: number;
}

export type GuardResult<T> = GuardSuccess<T> | GuardFailure;

interface HttpLikeError {
  status?: number;
  message?: string;
}

export async function guard<T>(label: string, fn: () => Promise<T>): Promise<GuardResult<T>> {
  try {
    const value = await fn();
    return { ok: true, value };
  } catch (err) {
    const e = err as HttpLikeError;
    const status = typeof e.status === 'number' ? e.status : 0;
    const message = typeof e.message === 'string' ? e.message : String(err);
    if (status === 401 || status === 403) {
      core.warning(`[${label}] permission denied (${status}): ${message}`);
    } else {
      core.warning(`[${label}] error: ${message}`);
    }
    return { ok: false, reason: message, status };
  }
}
