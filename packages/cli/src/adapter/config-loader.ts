import { promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import { parseConfig, ConfigError, type ParseResult } from '@reviewdebt/core';

export interface LoadedConfig extends ParseResult {
  /** Absolute path of the YAML file that was loaded, or null if defaults were used. */
  configPath: string | null;
}

/**
 * Load and parse `.reviewdebt.yml`.
 *
 * - If `configPath` is undefined and the default file (`.reviewdebt.yml` in cwd)
 *   does not exist, returns the default config with no warnings and a null path.
 * - If `configPath` is explicitly provided and the file does not exist, throws
 *   a `ConfigError` so the caller can report a clear failure.
 * - Any other fs error propagates unchanged.
 */
export async function loadConfig(
  configPath: string | undefined,
  cwd: string,
): Promise<LoadedConfig> {
  const path = configPath ?? resolve(cwd, '.reviewdebt.yml');
  let raw: string | undefined;
  try {
    raw = await fs.readFile(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' && configPath === undefined) {
      const result = parseConfig(undefined);
      return { ...result, configPath: null };
    }
    if (code === 'ENOENT') {
      throw new ConfigError(`Config file not found: ${path}`);
    }
    throw err;
  }
  const result = parseConfig(raw);
  return { ...result, configPath: path };
}
