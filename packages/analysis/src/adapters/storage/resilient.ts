import type { StateStore } from '../../ports/storage.js';
/** A failed optional cache must not discard repository analysis. One failure disables it for this operation. */
export class ResilientStateStore implements StateStore {
  private failed = false;
  constructor(private readonly inner: StateStore, private readonly onFailure: () => void) {}
  async get<T>(namespace: string, key: string): Promise<T | undefined> {
    if (this.failed) return;
    try { return await this.inner.get<T>(namespace, key); } catch { this.failed = true; this.onFailure(); return; }
  }
  async put<T>(namespace: string, key: string, value: T): Promise<void> {
    if (this.failed) return;
    try { await this.inner.put(namespace, key, value); } catch { this.failed = true; this.onFailure(); }
  }
  async delete(namespace: string, key: string): Promise<void> {
    if (this.failed) return;
    try { await this.inner.delete(namespace, key); } catch { this.failed = true; this.onFailure(); }
  }
}
