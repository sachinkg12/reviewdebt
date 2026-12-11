import { repositoryIdentity } from '../../domain/repository-identity.js';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { RepositoryChange, RepositorySource, SnapshotResult, SourceLimits, SourcePolicy } from '../../ports/repository.js';
import type { StateStore } from '../../ports/storage.js';
import { EXCLUDE, parseChanges } from './changes.js';
import { isSensitiveSourcePath } from '../../domain/source-policy.js';

const execute = promisify(execFile);
const TEXT = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|py|java|go|rs|rb|vue|svelte|css|html|sql|graphql|gql|proto|toml)$/i;
export const defaultSourceLimits: SourceLimits = { maxFiles: 20000, maxFileBytes: 1000000, maxTotalBytes: 128000000, maxPatchBytes: 1000000 };
export const defaultSourcePolicy: SourcePolicy = { id: 'repository-text', include: (path) => TEXT.test(path) || /(?:^|\/)go\.mod$/.test(path), exclude: (path) => EXCLUDE.test(path) || isSensitiveSourcePath(path) };
const environment = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });
export async function git(repo: string, args: string[]): Promise<string> {
  return (await execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', ...args], {
    cwd: repo, encoding: 'utf8', timeout: 30000, maxBuffer: 100000000, env: environment(),
  })).stdout;
}
export async function resolveCommit(repo: string, ref: string): Promise<string> {
  if (!ref || ref.length > 200 || ref.startsWith('-') || /[\x00-\x20]/.test(ref)) throw new Error('Use a valid Git revision without whitespace or options.');
  return (await git(repo, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
}
interface Blob { sha: string; size: number; path: string }
function blobHash(content: string, sha: string): string {
  const data = Buffer.from(content); return createHash(sha.length === 64 ? 'sha256' : 'sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}
/** Batched object IDs only. No checkout, textconv, application code, or Git hooks. */
async function batch(repo: string, objects: Blob[]): Promise<Map<string, string>> {
  const output = await new Promise<Buffer>((accept, reject) => {
    const child = spawn('git', ['-c', 'core.hooksPath=/dev/null', 'cat-file', '--batch'], { cwd: repo, env: environment(), stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = []; let size = 0, errorText = '';
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Git object batch timed out.')); }, 30000);
    child.stdout.on('data', (data: Buffer) => { size += data.length; if (size > 70000000) { child.kill(); reject(new Error('Git object batch exceeds the read limit.')); } else chunks.push(data); });
    child.stderr.on('data', (data: Buffer) => { errorText += data.toString().slice(0, 1000); });
    child.on('error', (error) => { clearTimeout(timeout); reject(error); });
    child.on('close', (code) => { clearTimeout(timeout); if (code !== 0) reject(new Error(`Git object batch failed: ${errorText.slice(0, 300)}`)); else accept(Buffer.concat(chunks)); });
    child.stdin.on('error', () => {}); child.stdin.end(objects.map((o) => o.sha).join('\n') + '\n');
  });
  const results = new Map<string, string>(); let offset = 0;
  for (const object of objects) {
    const end = output.indexOf(10, offset), header = output.subarray(offset, end).toString();
    const [sha, type, rawSize] = header.split(' '), size = Number(rawSize);
    if (end < 0 || sha !== object.sha || type !== 'blob' || size !== object.size || end + size + 1 >= output.length) throw new Error('Git returned an invalid blob batch.');
    const bytes = output.subarray(end + 1, end + 1 + size); offset = end + size + 2;
    const content = bytes.toString('utf8');
    if (!bytes.includes(0) && Buffer.from(content).equals(bytes) && blobHash(content, object.sha) === object.sha) results.set(object.sha, content);
  }
  return results;
}
export class GitRepository implements RepositorySource {
  readonly root: string; readonly id: string;
  constructor(root: string, private readonly policy: SourcePolicy = defaultSourcePolicy) { this.root = resolve(root); this.id = createHash('sha256').update(this.root).digest('hex'); }
  async identity() {
    const remote = await git(this.root, ['config', '--get', 'remote.origin.url']).catch(() => '');
    return repositoryIdentity(this.id, remote);
  }
  resolve(ref: string): Promise<string> { return resolveCommit(this.root, ref); }
  async mergeBase(base: string, head: string): Promise<string> { return (await git(this.root, ['merge-base', base, head])).trim(); }
  async changes(base: string, head: string): Promise<RepositoryChange[]> {
    const [status, stats] = await Promise.all([
      git(this.root, ['diff', '--no-ext-diff', '--name-status', '-z', '-M', base, head, '--']),
      git(this.root, ['diff', '--no-ext-diff', '--numstat', '-z', '-M', base, head, '--']),
    ]);
    return parseChanges(status, stats).map((c) => ({ ...c, isGenerated: this.policy.exclude(c.path) }));
  }
  patch(base: string, head: string, change: RepositoryChange): Promise<string> {
    return git(this.root, ['diff', '--no-ext-diff', '--no-textconv', '-M', '--unified=3', base, head, '--', ...(change.previousPath ? [`:(literal)${change.previousPath}`] : []), `:(literal)${change.path}`]);
  }
  async patches(base: string, head: string, changes: RepositoryChange[]): Promise<Map<string, string>> {
    const groups: RepositoryChange[][] = []; for (let i = 0; i < changes.length; i += 16) groups.push(changes.slice(i, i + 16));
    const result = new Map<string, string>(); let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, groups.length) }, async () => {
      while (next < groups.length) {
        const group = groups[next++]!, paths = [...new Set(group.flatMap((c) => [c.path, ...(c.previousPath ? [c.previousPath] : [])]))].map((p) => `:(literal)${p}`);
        const [names, patch] = await Promise.all([
          git(this.root, ['diff', '--no-ext-diff', '--no-textconv', '-M', '--name-status', '-z', base, head, '--', ...paths]),
          git(this.root, ['diff', '--no-ext-diff', '--no-textconv', '-M', '--patch', '--unified=3', base, head, '--', ...paths]),
        ]);
        const tokens = names.split('\0'), ordered: string[] = [];
        for (let i = 0; i < tokens.length && tokens[i];) { const code = tokens[i++]!, path = tokens[i++]!; ordered.push(code.startsWith('R') || code.startsWith('C') ? tokens[i++]! : path); }
        const offsets = [...patch.matchAll(/^diff --git /gm)].map((m) => m.index!);
        if (offsets.length !== ordered.length) { for (const c of group) result.set(c.path, await this.patch(base, head, c)); continue; }
        ordered.forEach((path, i) => result.set(path, patch.slice(offsets[i], offsets[i + 1] ?? patch.length)));
      }
    }));
    return result;
  }
  async read(ref: string, path: string): Promise<string | undefined> { try { return await git(this.root, ['show', `${ref}:${path}`]); } catch { return undefined; } }
  async snapshot(ref: string, changed: Set<string>, options: { limits?: Partial<SourceLimits>; store?: StateStore } = {}): Promise<SnapshotResult> {
    const limits = { ...defaultSourceLimits, ...options.limits };
    if (Object.values(limits).some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error('Source limits must be positive integers.');
    const tree = await git(this.root, ['ls-tree', '-r', '-z', '--long', ref]);
    const candidates = tree.split('\0').filter(Boolean).map((line) => {
      const tab = line.indexOf('\t'), [mode, , sha, size] = line.slice(0, tab).split(/\s+/);
      return { mode, sha: sha!, size: Number(size), path: line.slice(tab + 1) };
    }).filter((f) => (f.mode === '100644' || f.mode === '100755') && this.policy.include(f.path) && !this.policy.exclude(f.path))
      .sort((a, b) => Number(changed.has(b.path)) - Number(changed.has(a.path)) || a.path.localeCompare(b.path));
    const coverage: SnapshotResult['coverage'] = { eligible: candidates.length, loaded: 0, bytes: 0, cachedBlobs: 0, omitted: [] };
    const selected: Blob[] = [];
    for (const item of candidates) {
      const reason = item.size > limits.maxFileBytes ? 'file size limit' : selected.length >= limits.maxFiles ? 'file count limit' : coverage.bytes + item.size > limits.maxTotalBytes ? 'total source byte limit' : '';
      if (reason) coverage.omitted.push({ path: item.path, reason });
      else { selected.push(item); coverage.bytes += item.size; }
    }
    const contents = new Map<string, string>(), missing: Blob[] = [];
    for (const item of selected) {
      const cached = await options.store?.get<{ content: string }>('blobs', item.sha);
      if (cached && typeof cached.content === 'string' && blobHash(cached.content, item.sha) === item.sha) { contents.set(item.sha, cached.content); coverage.cachedBlobs++; }
      else missing.push(item);
    }
    // Keep each response bounded even when users permit large individual files.
    const groups: Blob[][] = []; let group: Blob[] = [], size = 0;
    for (const item of missing) { if (group.length && (group.length >= 64 || size + item.size > 8000000)) { groups.push(group); group = []; size = 0; } group.push(item); size += item.size; }
    if (group.length) groups.push(group);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, groups.length) }, async () => {
      while (next < groups.length) for (const [sha, content] of await batch(this.root, groups[next++]!)) { contents.set(sha, content); await options.store?.put('blobs', sha, { content }); }
    }));
    const files: SnapshotResult['snapshot']['files'] = [], digests: Record<string, string> = {};
    for (const item of selected) {
      const content = contents.get(item.sha);
      if (content === undefined) coverage.omitted.push({ path: item.path, reason: 'binary or invalid UTF-8 source' });
      else { files.push({ path: item.path, content, digest: item.sha }); digests[item.path] = item.sha; }
    }
    coverage.loaded = files.length;
    return { snapshot: { ref, files }, digests, coverage };
  }
}
