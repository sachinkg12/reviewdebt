import type { StateStore } from '../../ports/storage.js';
export class MemoryStateStore implements StateStore {
  private readonly values = new Map<string, string>();
  async get<T>(namespace: string, key: string): Promise<T | undefined> {
    const value = this.values.get(`${namespace}/${key}`); return value === undefined ? undefined : JSON.parse(value) as T;
  }
  async put<T>(namespace: string, key: string, value: T): Promise<void> { this.values.set(`${namespace}/${key}`, JSON.stringify(value)); }
  async update<T>(namespace: string, key: string, change: (previous: T | undefined) => T): Promise<T> {
    // The synchronous transition executes before yielding; readers/writers cannot interleave it.
    const text = this.values.get(`${namespace}/${key}`);
    const value = change(text === undefined ? undefined : JSON.parse(text) as T);
    this.values.set(`${namespace}/${key}`, JSON.stringify(value)); return JSON.parse(JSON.stringify(value)) as T;
  }
  async delete(namespace: string, key: string): Promise<void> { this.values.delete(`${namespace}/${key}`); }
}
