import type { PullRequestInfo } from './pull-request.js';
import { readReportArchive } from './report-archive.js';
export interface GitHubReportPolicy { workflow: string; artifact: string; filename: string }
export interface GitHubReportReader { json(path: string): Promise<unknown>; archive(info: PullRequestInfo, id: number, digest: string): Promise<Uint8Array> }
export interface AcquiredReviewReport { status: 'available' | 'missing' | 'unavailable'; note: string; report?: unknown; origin?: { workflow: string; runId: number; artifactId: number; headRef: string; digest: string } }
export function validateGitHubReportPolicy(policy: GitHubReportPolicy): void {
  if (!/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(policy.workflow) || !/^[A-Za-z0-9_.-]{1,100}$/.test(policy.artifact) || !/^[A-Za-z0-9_.-]+\.json$/.test(policy.filename)) throw new Error('Configure explicit safe workflow, artifact and report filename identities.');
}
export class GitHubReviewReports {
  constructor(private readonly reader: GitHubReportReader, readonly policy: GitHubReportPolicy) { validateGitHubReportPolicy(policy); }
  async acquire(info: PullRequestInfo): Promise<AcquiredReviewReport> {
    const prefix = `/repos/${info.owner}/${info.repository}`;
    try {
      const data = await this.reader.json(`${prefix}/actions/runs?head_sha=${info.headRef}&per_page=20`) as { workflow_runs: { id: number; path: string; head_sha: string; event: string; status: string; conclusion: string; repository: { full_name: string }; head_repository?: { full_name: string }; pull_requests?: { number: number }[] }[] };
      if (!Array.isArray(data.workflow_runs)) throw new Error('Malformed workflow list.');
      const runs = data.workflow_runs.filter((r) => Number.isSafeInteger(r.id) && r.id > 0 && r.path === this.policy.workflow && r.head_sha === info.headRef && r.event === 'pull_request' && r.status === 'completed' && r.conclusion === 'success' && r.repository?.full_name?.toLowerCase() === `${info.owner}/${info.repository}`.toLowerCase() && r.head_repository?.full_name?.toLowerCase() === info.headRepository.toLowerCase() && (!r.pull_requests?.length || r.pull_requests.some((p) => p.number === info.number))).sort((a, b) => b.id - a.id).slice(0, 3);
      if (!runs.length) return { status: 'missing', note: 'No successful configured PR workflow for this exact head was found in the 20 most recent matching runs. Fresh source remains available.' };
      for (const run of runs) {
        const listed = await this.reader.json(`${prefix}/actions/runs/${run.id}/artifacts?per_page=100`) as { artifacts: { id: number; name: string; expired: boolean; size_in_bytes: number; digest?: string; workflow_run?: { id: number; head_sha: string } }[] };
        if (!Array.isArray(listed.artifacts)) throw new Error('Malformed artifact list.');
        const artifact = listed.artifacts.filter((a) => a.name === this.policy.artifact && a.expired === false && Number.isSafeInteger(a.id) && a.id > 0 && Number.isSafeInteger(a.size_in_bytes) && a.size_in_bytes > 0 && a.size_in_bytes <= 8000000 && /^sha256:[a-f0-9]{64}$/.test(a.digest ?? '') && a.workflow_run?.id === run.id && a.workflow_run.head_sha === info.headRef).sort((a,b) => b.id - a.id)[0];
        if (!artifact) continue;
        const archive = await this.reader.archive(info, artifact.id, artifact.digest!);
        return { status: 'available', report: readReportArchive(archive, this.policy.filename), origin: { workflow: run.path, runId: run.id, artifactId: artifact.id, headRef: info.headRef, digest: artifact.digest! }, note: 'Acquired the configured current-head GitHub workflow artifact and checked its archive digest. Its report references still require independent source validation; model prose and workflow execution policy are not proof of correctness.' };
      }
      return { status: 'missing', note: 'No unexpired, bounded, digest-bearing configured artifact matched the inspected runs. Fresh source remains available.' };
    } catch { return { status: 'unavailable', note: 'The configured report could not be acquired safely (access, API, archive, digest or destination check). It was not reused; source analysis remains available.' }; }
  }
}
