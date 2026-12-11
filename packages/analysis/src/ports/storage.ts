/** Values must be JSON-serializable. Keys are content hashes, not repository paths. */
export interface StateStore {
  get<T>(namespace: string, key: string): Promise<T | undefined>;
  put<T>(namespace: string, key: string, value: T): Promise<void>;
  maintain?(): Promise<void>;
  update?<T>(namespace: string, key: string, change: (previous: T | undefined) => T): Promise<T>;
  delete(namespace: string, key: string): Promise<void>;
}
export interface RunCheckpoint {
  version: 1; repositoryId: string; baseRef: string; headRef: string;
  provider: string; status: 'running' | 'complete' | 'partial' | 'unavailable';
  units: { id: string; status: string; cacheKey?: string }[];
}
