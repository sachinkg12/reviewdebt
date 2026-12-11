import { createHash } from 'node:crypto';
export interface RepositoryIdentity { id: string; name: string; basis: 'configured-remote' | 'explicit' | 'checkout' | 'platform'; legacySourceId: string }
/** Parse configured remotes as data. Credentials are discarded and never returned. */
export function repositoryRemote(remote: string): string | undefined {
  const value = remote.trim();
  let host: string, path: string;
  try {
    const scp = /^(?:[^@\s]+@)?([^/:\s]+):([^\s]+)$/.exec(value);
    if (scp && !value.includes('://')) { host = scp[1]!; path = scp[2]!; }
    else { const url = new URL(value); if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return; host = url.protocol === 'ssh:' && url.port === '22' ? url.hostname : url.host; path = url.pathname; }
    host = host.toLowerCase(); path = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    if (!/^[a-z0-9.-]+(?::\d+)?$/.test(host) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path) || path.split('/').some(part => part === '.' || part === '..')) return;
    if (host === 'github.com') path = path.toLowerCase();
    return `${host}/${path}`;
  } catch { return; }
}
export function repositoryIdentity(sourceId: string, remote?: string, explicit?: string, platform = false): RepositoryIdentity {
  if (explicit) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,300}$/.test(explicit) || explicit.includes('..') || explicit.includes('//')) throw new Error('Use a bounded credential-free logical repository identity.');
    return { id: createHash('sha256').update('logical-repository-v1:' + explicit).digest('hex'), name: explicit, basis: 'explicit', legacySourceId: sourceId };
  }
  const name = remote ? repositoryRemote(remote) : undefined;
  if (name) return { id: createHash('sha256').update('logical-repository-v1:' + name).digest('hex'), name, basis: platform ? 'platform' : 'configured-remote', legacySourceId: sourceId };
  return { id: sourceId, name: 'Local checkout (no logical remote mapping)', basis: 'checkout', legacySourceId: sourceId };
}
