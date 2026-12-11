import type { ChangedPath, Snapshot } from '@reviewdebt/graph';
import type { StateStore } from './storage.js';
export interface RepositoryChange extends ChangedPath {
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';
  addedLines: number; deletedLines: number; isBinary: boolean; isGenerated: boolean;
}
export interface SourceLimits { maxFiles: number; maxFileBytes: number; maxTotalBytes: number; maxPatchBytes: number }
export interface SourcePolicy { readonly id: string; include(path: string): boolean; exclude(path: string): boolean }
export interface SnapshotResult {
  snapshot: Snapshot; digests: Record<string, string>;
  coverage: { eligible: number; loaded: number; bytes: number; cachedBlobs: number; omitted: { path: string; reason: string }[] };
}
export interface RepositorySource {
  readonly id: string;
  identity?(): Promise<import('../domain/repository-identity.js').RepositoryIdentity>;
  resolve(ref: string): Promise<string>;
  mergeBase(base: string, head: string): Promise<string>;
  changes(base: string, head: string): Promise<RepositoryChange[]>;
  snapshot(ref: string, changed: Set<string>, options?: { limits?: Partial<SourceLimits>; store?: StateStore }): Promise<SnapshotResult>;
  patch(base: string, head: string, change: RepositoryChange): Promise<string>;
  patches?(base: string, head: string, changes: RepositoryChange[]): Promise<Map<string, string>>;
  read(ref: string, path: string): Promise<string | undefined>;
}
