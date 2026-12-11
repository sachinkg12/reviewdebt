import { repositoryIdentity } from '../../domain/repository-identity.js';
import { createHash } from 'node:crypto';
import type { RepositorySource, RepositoryChange, SnapshotResult, SourceLimits } from '../../ports/repository.js';
import type { StateStore } from '../../ports/storage.js';
import { defaultSourcePolicy } from '../git/repository.js';
import { assertPath, defaultConversationPolicy } from '../../conversation/policy.js';
import { downloadReportArchive } from './report-download.js';

export interface GitHubConnection { allowedRepositories: string[]; token?: string; apiOrigin?: string; webOrigin?: string; maxFiles?: number; maxBytes?: number; signal?: AbortSignal; maxSourceRequests?: number; acquisitionMs?: number }
export interface PullRequestIdentity { owner: string; repository: string; number: number; url: string }
export interface PullRequestInfo extends PullRequestIdentity { title: string; body: string; baseRef: string; headRef: string; headRepository: string; changedFiles: number; state?:'open'|'closed';merged?:boolean }
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export function parsePullRequestUrl(value: string, webOrigin = 'https://github.com'): PullRequestIdentity {
  const url = new URL(value), expected = new URL(webOrigin), match = url.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)(?:\/files)?\/?$/);
  if (url.origin !== expected.origin || url.protocol !== 'https:' || url.username || url.password || !match || !Number.isSafeInteger(Number(match[3]))) throw new Error('Use an HTTPS pull-request URL on the configured GitHub host.');
  return { owner: match[1]!, repository: match[2]!, number: Number(match[3]), url: `${url.origin}/${match[1]}/${match[2]}/pull/${match[3]}` };
}
export class GitHubPullRequests {
  private readonly api: URL;
  private readonly startedAt = Date.now();
  private sourceRequests = 0;
  private rateLimited = false;
  constructor(readonly connection: GitHubConnection, private readonly request: typeof fetch = fetch) {
    this.api = new URL(connection.apiOrigin ?? 'https://api.github.com');
    if (this.api.protocol !== 'https:' || this.api.username || this.api.password || this.api.search || this.api.hash) throw new Error('The trusted GitHub API destination must use HTTPS without embedded credentials.');
    if (!Array.isArray(connection.allowedRepositories) || connection.allowedRepositories.some((s) => !repositoryPattern.test(s))) throw new Error('Configure an explicit GitHub repository allowlist.');
    if (connection.maxFiles !== undefined && (!Number.isSafeInteger(connection.maxFiles) || connection.maxFiles < 1 || connection.maxFiles > 20000) || connection.maxBytes !== undefined && (!Number.isSafeInteger(connection.maxBytes) || connection.maxBytes < 1000 || connection.maxBytes > 128000000)) throw new Error('GitHub acquisition limits are outside their supported bounds.');
    for (const [value, minimum, maximum] of [[connection.maxSourceRequests, 1, 20000], [connection.acquisitionMs, 1000, 600000]]) if (value !== undefined && (!Number.isSafeInteger(value) || value < minimum! || value > maximum!)) throw new Error('GitHub acquisition limits are outside their supported bounds.');
  }
  private approved(identity: PullRequestIdentity): void { if (!this.connection.allowedRepositories.some((r) => r.toLowerCase() === `${identity.owner}/${identity.repository}`.toLowerCase())) throw new Error('This repository is not enabled in the companion service allowlist.'); }
  async json(path: string, maxBytes = 16000000): Promise<unknown> {
    if (!path.startsWith('/repos/') || path.includes('://')) throw new Error('Unsupported GitHub read operation.');
    if (this.rateLimited) throw new Error('GitHub rate limit reached. Wait for the account limit to reset before loading more source.');
    const response = await this.request(this.api.toString().replace(/\/$/, '') + path, { method: 'GET', redirect: 'error', signal: this.connection.signal ? AbortSignal.any([this.connection.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000), headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(this.connection.token ? { Authorization: `Bearer ${this.connection.token}` } : {}) } });
    if (!response.ok) { if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') this.rateLimited = true; await response.body?.cancel().catch(() => {}); throw new Error(`GitHub read returned HTTP ${response.status}. Check repository access and API limits.`); }
    if (!response.body) throw new Error('GitHub returned no data.');
    const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > maxBytes) throw new Error('GitHub response exceeds its bounded read limit.'); chunks.push(part.value); } }
    catch (error) { await reader.cancel().catch(() => {}); throw error; } finally { reader.releaseLock(); }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  }
  async info(url: string): Promise<PullRequestInfo> {
    const identity = parsePullRequestUrl(url, this.connection.webOrigin); this.approved(identity);
    const data = await this.json(`/repos/${identity.owner}/${identity.repository}/pulls/${identity.number}`) as { title: string; body?: string; changed_files: number;state?:'open'|'closed';merged?:boolean; base: { sha: string; repo: { full_name: string } }; head: { sha: string; repo: { full_name: string } } };
    if (data.base?.repo?.full_name?.toLowerCase() !== `${identity.owner}/${identity.repository}`.toLowerCase() || !repositoryPattern.test(data.head?.repo?.full_name ?? '') || ![data.base?.sha, data.head?.sha].every((sha) => typeof sha === 'string' && /^[a-f0-9]{40,64}$/.test(sha)) || !Number.isSafeInteger(data.changed_files) || data.changed_files < 0 || typeof data.title !== 'string') throw new Error('GitHub returned inconsistent pull-request identity or revision data.');
    return { ...identity, title: data.title.slice(0, 500), body: (data.body ?? '').slice(0, 8000), baseRef: data.base.sha, headRef: data.head.sha, headRepository: data.head.repo.full_name, changedFiles: data.changed_files,state:['open','closed'].includes(data.state??'')?data.state:undefined,merged:typeof data.merged==='boolean'?data.merged:undefined };
  }
  async source(info: PullRequestInfo): Promise<GitHubPullRequestSource> { this.approved(info); if (info.changedFiles > 3000) throw new Error('GitHub lists at most 3,000 PR files. Use a local Git comparison for this larger change; no complete remote analysis is claimed.'); return new GitHubPullRequestSource(this, info); }
  async archive(info: PullRequestInfo, id: number, digest: string): Promise<Uint8Array> {
    this.approved(info); if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid artifact identity.');
    return downloadReportArchive(this.api.toString(), `/repos/${info.owner}/${info.repository}/actions/artifacts/${id}/zip`, this.connection.token, digest, this.request, this.connection.signal);
  }
  async blobJson(path: string, explicitlyRequested: boolean): Promise<unknown> {
    if (!explicitlyRequested && (this.sourceRequests >= (this.connection.maxSourceRequests ?? 4500) || Date.now() - this.startedAt > (this.connection.acquisitionMs ?? 120000))) throw new Error('Bounded remote source acquisition exhausted. Remaining source is omitted, not reviewed.');
    this.sourceRequests++; return this.json(path, 1500000);
  }
}
interface TreeEntry { path: string; sha: string; size?: number; mode: string; type: string }
interface ApiFile { filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string }
/** Read-only GitHub adapter. Snapshots are pinned and source is never executed. */
export class GitHubPullRequestSource implements RepositorySource {
  readonly id: string;
  private files?: ApiFile[];
  private readonly trees = new Map<string, { tree: TreeEntry[]; truncated: boolean }>();
  private readonly blobs = new Map<string, string>();
  private readonly pendingBlobs = new Map<string, Promise<string | undefined>>();
  private mergedBase?: string;
  constructor(private readonly api: GitHubPullRequests, readonly info: PullRequestInfo) { this.id = createHash('sha256').update(info.url).digest('hex'); }
  async identity() { return repositoryIdentity(this.id, `${new URL(this.info.url).origin}/${this.info.owner}/${this.info.repository}`, undefined, true); }
  private repository(ref: string): string { return ref === this.info.headRef ? this.info.headRepository : `${this.info.owner}/${this.info.repository}`; }
  async resolve(ref: string): Promise<string> { if (!/^[a-f0-9]{40,64}$/.test(ref) || ![this.info.baseRef, this.info.headRef, this.mergedBase].includes(ref)) throw new Error('GitHub source accepts only this PR\'s pinned commits.'); return ref; }
  async mergeBase(base: string, head: string): Promise<string> {
    if (base !== this.info.baseRef || head !== this.info.headRef) throw new Error('Comparison does not match the loaded PR.');
    if (!this.mergedBase) { const data = await this.api.json(`/repos/${this.info.owner}/${this.info.repository}/compare/${base}...${head}`) as { merge_base_commit?: { sha: string } }; const sha = data.merge_base_commit?.sha; if (!sha || !/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('GitHub did not return a valid merge base.'); this.mergedBase = sha; } return this.mergedBase;
  }
  private async changedFiles(): Promise<ApiFile[]> {
    if (!this.files) {
      const files: ApiFile[] = []; for (let page = 1; page <= 30; page++) { const data = await this.api.json(`/repos/${this.info.owner}/${this.info.repository}/pulls/${this.info.number}/files?per_page=100&page=${page}`) as ApiFile[];
        if (!Array.isArray(data)) throw new Error('Invalid GitHub changed-file list.'); files.push(...data); if (data.length < 100) break; }
      if (files.length !== this.info.changedFiles || new Set(files.map((f) => f.filename)).size !== files.length) throw new Error('The PR changed during acquisition or its file list is incomplete. Refresh it.');
      for (const file of files) for (const path of [file.filename, file.previous_filename].filter((p): p is string => p !== undefined)) if (!path || path.startsWith('/') || /[\\\x00-\x1f]/.test(path) || path.split('/').some((p) => !p || p === '.' || p === '..')) throw new Error('GitHub returned an unsafe changed path.');
      this.files = files;
    } return this.files;
  }
  async changes(_base: string, _head: string): Promise<RepositoryChange[]> {
    return (await this.changedFiles()).map((file) => ({ path: file.filename, previousPath: file.previous_filename, status: file.status === 'removed' ? 'deleted' : file.status === 'added' ? 'added' : file.status === 'renamed' ? 'renamed' : file.status === 'copied' ? 'copied' : 'modified', addedLines: file.additions, deletedLines: file.deletions, isBinary: false, isGenerated: defaultSourcePolicy.exclude(file.filename) }));
  }
  private async tree(ref: string) { await this.resolve(ref); let tree = this.trees.get(ref); if (!tree) { tree = await this.api.json(`/repos/${this.repository(ref)}/git/trees/${ref}?recursive=1`) as { tree: TreeEntry[]; truncated: boolean }; if (!Array.isArray(tree.tree)) throw new Error('Invalid GitHub tree.'); this.trees.set(ref, tree); } return tree; }
  private async blob(ref: string, entry: TreeEntry, explicitlyRequested = false): Promise<string | undefined> {
    if (this.blobs.has(entry.sha)) return this.blobs.get(entry.sha);
    const existing = this.pendingBlobs.get(entry.sha); if (existing) return existing;
    const pending = this.loadBlob(ref, entry, explicitlyRequested); this.pendingBlobs.set(entry.sha, pending);
    try { return await pending; } finally { this.pendingBlobs.delete(entry.sha); }
  }
  private async loadBlob(ref: string, entry: TreeEntry, explicitlyRequested: boolean): Promise<string | undefined> {
    if (!/^[a-f0-9]{40,64}$/.test(entry.sha)) throw new Error('Invalid pinned blob identity.');
    const value = await this.api.blobJson(`/repos/${this.repository(ref)}/git/blobs/${entry.sha}`, explicitlyRequested) as { encoding: string; content: string; size: number; sha: string };
    if (value.encoding !== 'base64' || value.sha !== entry.sha || typeof value.content !== 'string' || value.size > 1000000) throw new Error('GitHub blob exceeds the allowed text format/size.');
    const bytes = Buffer.from(value.content, 'base64'); if (bytes.length !== value.size || entry.size !== undefined && value.size !== entry.size || bytes.includes(0)) return undefined;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes), hash = createHash(entry.sha.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if (hash !== entry.sha) throw new Error('GitHub blob content does not match its pinned object identity.'); this.blobs.set(entry.sha, text); return text;
  }
  async read(ref: string, path: string): Promise<string | undefined> { assertPath(path, defaultConversationPolicy); const entry = (await this.tree(ref)).tree.find((e) => e.path === path && e.type === 'blob' && e.mode !== '120000'); return entry && (entry.size ?? 0) <= 1000000 ? this.blob(ref, entry, true) : undefined; }
  async snapshot(ref: string, changed: Set<string>, options: { limits?: Partial<SourceLimits>; store?: StateStore } = {}): Promise<SnapshotResult> {
    const tree = await this.tree(ref), limit = Math.min(options.limits?.maxFiles ?? this.api.connection.maxFiles ?? 20000, 20000), maxBytes = Math.min(options.limits?.maxTotalBytes ?? this.api.connection.maxBytes ?? 8000000, 128000000), maxFileBytes = Math.min(options.limits?.maxFileBytes ?? 1000000, 1000000);
    const candidates = tree.tree.filter((e) => e.type === 'blob' && defaultSourcePolicy.include(e.path) && !defaultSourcePolicy.exclude(e.path)).sort((a, b) => Number(changed.has(b.path)) - Number(changed.has(a.path)) || a.path.localeCompare(b.path));
    const result: SnapshotResult = { snapshot: { ref, files: [] }, digests: {}, coverage: { eligible: candidates.length, loaded: 0, bytes: 0, cachedBlobs: 0, omitted: [] } };
    if (tree.truncated) result.coverage.omitted.push({ path: '[GitHub tree truncated]', reason: 'The remote tree is incomplete; the total eligible source count is unknown.' });
    let cursor = 0, reservedFiles = 0, reservedBytes = 0;
    const worker = async () => { for (;;) {
      const entry = candidates[cursor++]; if (!entry) return;
      let reason: string | undefined;
      try {
        assertPath(entry.path, defaultConversationPolicy);
        if (entry.mode === '120000') reason = 'Symlink source is not followed.';
        else if (reservedFiles >= limit) reason = 'Remote source-path limit reached.';
        else if (!Number.isSafeInteger(entry.size) || entry.size! < 0 || entry.size! > maxFileBytes || reservedBytes + entry.size! > maxBytes) reason = 'Remote source byte limit reached or size unknown.';
        else { reservedFiles++; reservedBytes += entry.size!; const cached = this.blobs.has(entry.sha), text = await this.blob(ref, entry); if (text === undefined) reason = 'Non-text or mismatched source omitted.'; else { result.snapshot.files.push({ path: entry.path, content: text }); result.digests[entry.path] = createHash('sha256').update(text).digest('hex'); result.coverage.bytes += Buffer.byteLength(text); if (cached) result.coverage.cachedBlobs++; } }
      } catch { reason = 'Source excluded, unavailable, rate-limited or invalid; it was not assumed reviewed.'; }
      if (reason) result.coverage.omitted.push({ path: entry.path, reason });
    } }; await Promise.all(Array.from({ length: 4 }, worker)); result.snapshot.files.sort((a, b) => a.path.localeCompare(b.path)); result.coverage.omitted.sort((a, b) => a.path.localeCompare(b.path));
    result.coverage.loaded = result.snapshot.files.length; return result;
  }
  async patch(_base: string, _head: string, change: RepositoryChange): Promise<string> {
    const file = (await this.changedFiles()).find((f) => f.filename === change.path);
    if (file?.patch) return `diff --git a/${change.previousPath ?? change.path} b/${change.path}\n${file.patch}`;
    return ''; // Missing API patch stays an explicit planning omission.
  }
}
