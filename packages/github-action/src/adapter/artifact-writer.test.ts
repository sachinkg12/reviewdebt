import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeOutputFiles } from './artifact-writer.js';

let root: string;

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-artifact-writer-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('writeOutputFiles', () => {
  it('writes both JSON (with trailing newline) and Markdown (verbatim) to the given paths', async () => {
    const jsonPath = join(root, 'a.json');
    const mdPath = join(root, 'a.md');
    await writeOutputFiles({
      jsonPath,
      markdownPath: mdPath,
      json: '{"k":1}',
      markdown: '# r\n',
    });
    expect(await fs.readFile(jsonPath, 'utf8')).toBe('{"k":1}\n');
    expect(await fs.readFile(mdPath, 'utf8')).toBe('# r\n');
  });

  it('creates parent directories as needed', async () => {
    const jsonPath = join(root, 'nested', 'deep', 'b.json');
    const mdPath = join(root, 'nested', 'deep', 'b.md');
    await writeOutputFiles({
      jsonPath,
      markdownPath: mdPath,
      json: '{}',
      markdown: 'x\n',
    });
    expect(await fs.readFile(jsonPath, 'utf8')).toBe('{}\n');
    expect(await fs.readFile(mdPath, 'utf8')).toBe('x\n');
  });
});
