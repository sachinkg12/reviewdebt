import type { ReviewUnit } from '@reviewdebt/graph';
export interface SourceSharingPolicy { deniedPaths?: string[] }
/** Sensitive data/config paths; ordinary source modules named credentials.ts remain reviewable. */
export function isSensitiveSourcePath(path: string): boolean {
  return /(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.azure|\.gcp|\.reviewdebt-private|credentials(?:\.(?:json|ya?ml|ini|toml|conf|txt|properties))?|id_rsa|id_ed25519)(?:\/|$)|\.(?:pem|key|p12|pfx|keystore)$/i.test(path);
}
export function assertShareableSourcePath(path: string, policy: SourceSharingPolicy = {}): void {
  if (typeof path !== 'string' || path.length > 1000 || path.startsWith('/') || /[\\\x00-\x1f]/.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Use a safe repository-relative source path.');
  if (isSensitiveSourcePath(path) || policy.deniedPaths?.some((prefix) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : prefix + '/'))) throw new Error('This path is excluded by the trusted source-sharing policy.');
}
export function assertNoKnownCredentials(text: string): void {
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b/.test(text)) throw new Error('Potential credential material was detected in context. Remove or narrow it before sharing. This check cannot detect all secrets.');
}
export function sourceSharingFromEnvironment(env: NodeJS.ProcessEnv): SourceSharingPolicy {
  const paths: string[] = [];
  for (const name of ['REVIEWDEBT_DENIED_PATHS','REVIEWDEBT_CHAT_DENIED_PATHS']) if (env[name]) { let value: unknown; try { value = JSON.parse(env[name]!); } catch { throw new Error(`${name} must be a JSON string array.`); } if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) throw new Error(`${name} must be a JSON string array.`); paths.push(...value); }
  return paths.length ? {deniedPaths:[...new Set(paths)]} : {};
}
export function assertReviewRequestSharing(unit: ReviewUnit, policy: SourceSharingPolicy = {}, referencedPaths: string[] = []): void {
  for (const path of new Set([...unit.paths, ...referencedPaths])) assertShareableSourcePath(path,policy);
  assertNoKnownCredentials(unit.payload);
}
