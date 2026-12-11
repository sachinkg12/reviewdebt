import { createHash } from 'node:crypto';
export async function boundedResponseBytes(response: Response, maximum: number): Promise<Buffer> {
  if (!response.body) throw new Error('The archive response has no body.');
  const declared = response.headers.get('content-length'); if (declared && (!/^\d+$/.test(declared) || Number(declared) > maximum)) { await response.body.cancel(); throw new Error('The archive exceeds its bounded download limit.'); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > maximum) throw new Error('The archive exceeds its bounded download limit.'); chunks.push(part.value); } }
  catch (error) { await reader.cancel().catch(() => {}); throw error; } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}
/** Only a GitHub API response may nominate the one approved blob redirect. Never forward its token. */
export async function downloadReportArchive(apiOrigin: string, path: string, token: string | undefined, digest: string, request: typeof fetch, signal?: AbortSignal): Promise<Buffer> {
  const origin = new URL(apiOrigin);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || !/^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/artifacts\/[1-9]\d*\/zip$/.test(path) || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid trusted artifact identity/digest.');
  const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000);
  let response = await request(origin.toString().replace(/\/$/, '') + path, { method: 'GET', redirect: 'manual', signal: timeout, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (response.status === 302) {
    const location = response.headers.get('location'); await response.body?.cancel().catch(() => {}); if (!location) throw new Error('Artifact redirect has no destination.'); const target = new URL(location);
    if (target.protocol !== 'https:' || target.username || target.password || target.port && target.port !== '443' || target.hash || !/^[a-z0-9-]+\.blob\.core\.windows\.net$/i.test(target.hostname)) throw new Error('Artifact redirect destination is outside the approved GitHub blob-storage boundary.');
    response = await request(target.toString(), { method: 'GET', redirect: 'error', signal: timeout, headers: { Accept: 'application/zip' } });
  }
  if (response.status !== 200) { await response.body?.cancel().catch(() => {}); throw new Error(`Artifact read returned HTTP ${response.status}; no report was imported.`); }
  const bytes = await boundedResponseBytes(response, 8000000);
  if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('The artifact archive does not match its GitHub digest.');
  return bytes;
}
