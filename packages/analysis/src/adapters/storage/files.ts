import { mkdir, readFile, rename, unlink, writeFile, lstat, open, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { StateStore } from '../../ports/storage.js';

/** Atomic JSON files; the caller controls the directory. No state is published or uploaded. */
export class FileStateStore implements StateStore {
  readonly root: string;
  constructor(root: string, private readonly retention?: { maxBytes?: number; maxAgeMs?: number }) { this.root = resolve(root); }
  private path(namespace: string, key: string): string {
    if (!/^[a-z][a-z0-9-]{0,48}$/.test(namespace) || !/^[a-f0-9]{40,64}$/.test(key)) throw new Error('State namespace/key must be a safe namespace and content hash.');
    return join(this.root, namespace, `${key}.json`);
  }
  private async checkDirectory(directory: string): Promise<void> {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('State directories must be real directories.');
  }
  async get<T>(namespace: string, key: string): Promise<T | undefined> {
    const path = this.path(namespace, key);
    try {
      await this.checkDirectory(this.root); await this.checkDirectory(join(this.root, namespace));
      const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink() || info.size > 100000000) { if (['history', 'conversations'].includes(namespace)) throw new Error('Protected state is not a readable regular JSON file within the size limit; it was not reset.'); return undefined; }
      return JSON.parse(await readFile(path, 'utf8')) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError && !['history', 'conversations'].includes(namespace)) return undefined;
      throw error;
    }
  }
  async put<T>(namespace: string, key: string, value: T): Promise<void> {
    const path = this.path(namespace, key), directory = join(this.root, namespace);
    await mkdir(this.root, { recursive: true, mode: 0o700 }); await this.checkDirectory(this.root);
    await mkdir(directory, { recursive: true, mode: 0o700 }); await this.checkDirectory(directory);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); await rename(temporary, path); }
    finally { await unlink(temporary).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; }); }
  }
  async inspect(): Promise<{ namespace: string; key: string; bytes: number; modifiedMs: number }[]> {
    const entries: { namespace: string; key: string; bytes: number; modifiedMs: number }[] = [];
    try { await this.checkDirectory(this.root); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return entries; throw error; }
    for (const namespace of await readdir(this.root)) {
      if (!/^[a-z][a-z0-9-]{0,48}$/.test(namespace)) continue;
      const directory = join(this.root, namespace), info = await lstat(directory); if (!info.isDirectory() || info.isSymbolicLink()) continue;
      for (const name of await readdir(directory)) {
        const key = name.replace(/\.json$/, ''); if (!/^[a-f0-9]{40,64}\.json$/.test(name)) continue;
        const info = await lstat(join(directory, name)); if (info.isFile() && !info.isSymbolicLink()) entries.push({ namespace, key, bytes: info.size, modifiedMs: info.mtimeMs });
      }
    }
    return entries;
  }
  async prune(options: { maxBytes?: number; maxAgeMs?: number; apply?: boolean } = {}): Promise<{ removed: number; removedBytes: number; remainingBytes: number; protectedBytes: number; applied: boolean }> {
    for (const value of [options.maxBytes, options.maxAgeMs]) if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new Error('Retention limits must be nonnegative safe integers.');
    const entries = await this.inspect(), protectedBytes = entries.filter((e) => ['history', 'conversations'].includes(e.namespace)).reduce((n, e) => n + e.bytes, 0);
    let remainingBytes = entries.reduce((n, e) => n + e.bytes, 0), removed = 0, removedBytes = 0;
    for (const entry of entries.filter((e) => !['history', 'conversations'].includes(e.namespace)).sort((a, b) => a.modifiedMs - b.modifiedMs || a.key.localeCompare(b.key))) {
      if (!(options.maxAgeMs !== undefined && Date.now() - entry.modifiedMs > options.maxAgeMs) && !(options.maxBytes !== undefined && remainingBytes > options.maxBytes)) continue;
      if (options.apply) await this.delete(entry.namespace, entry.key);
      removed++; removedBytes += entry.bytes; remainingBytes -= entry.bytes;
    }
    return { removed, removedBytes, remainingBytes, protectedBytes, applied: options.apply === true };
  }
  async maintain(): Promise<void> { if (this.retention) await this.prune({ ...this.retention, apply: true }); }
  async update<T>(namespace: string, key: string, change: (previous: T | undefined) => T): Promise<T> {
    const path = this.path(namespace, key), directory = join(this.root, namespace);
    await mkdir(this.root, { recursive: true, mode: 0o700 }); await this.checkDirectory(this.root);
    await mkdir(directory, { recursive: true, mode: 0o700 }); await this.checkDirectory(directory);
    const lockPath = path + '.lock'; let lock;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { lock = await open(lockPath, 'wx', 0o600); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; await new Promise((done) => setTimeout(done, 20)); }
    }
    if (!lock) throw new Error('State is locked by another update. Retry; an abandoned .lock file requires operator inspection.');
    try { const value = change(await this.get<T>(namespace, key)); await this.put(namespace, key, value); return value; }
    finally { await lock.close(); await unlink(lockPath); }
  }
  async delete(namespace: string, key: string): Promise<void> {
    const path = this.path(namespace, key);
    try { await this.checkDirectory(this.root); await this.checkDirectory(join(this.root, namespace)); await unlink(path); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
}
