import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from './config-loader.js';
import { ConfigError } from '@reviewdebt/core';

let root: string;

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-cfg-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('loadConfig', () => {
  it('returns defaults with a null configPath when the implicit file is missing', async () => {
    const empty = await fs.mkdtemp(join(root, 'empty-'));
    const r = await loadConfig(undefined, empty);
    expect(r.configPath).toBeNull();
    expect(r.warnings).toEqual([]);
    expect(r.config.advisoryOnly).toBe(true);
  });

  it('parses an explicit YAML file and reports the path', async () => {
    const dir = await fs.mkdtemp(join(root, 'explicit-'));
    const path = join(dir, 'custom.yml');
    await fs.writeFile(path, 'advisoryOnly: false\nfailOnScoreAbove: 50\n');
    const r = await loadConfig(path, dir);
    expect(r.configPath).toBe(path);
    expect(r.config.advisoryOnly).toBe(false);
    expect(r.config.failOnScoreAbove).toBe(50);
  });

  it('throws ConfigError when an explicit file is missing', async () => {
    const dir = await fs.mkdtemp(join(root, 'missing-'));
    await expect(loadConfig(join(dir, 'nope.yml'), dir)).rejects.toBeInstanceOf(ConfigError);
  });

  it('reads .reviewdebt.yml from cwd when present and no explicit path is given', async () => {
    const dir = await fs.mkdtemp(join(root, 'implicit-'));
    await fs.writeFile(join(dir, '.reviewdebt.yml'), 'commentMode: append\n');
    const r = await loadConfig(undefined, dir);
    expect(r.configPath).toBe(join(dir, '.reviewdebt.yml'));
    expect(r.config.commentMode).toBe('append');
  });
});
