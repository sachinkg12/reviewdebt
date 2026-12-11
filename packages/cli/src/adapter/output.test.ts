import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeOutput } from './output.js';

let root: string;
let stdoutChunks: string[];
let writeSpy: ReturnType<typeof vi.spyOn<typeof process.stdout, 'write'>>;

beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'reviewdebt-out-'));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  stdoutChunks = [];
  writeSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation(((chunk: unknown) => {
      stdoutChunks.push(
        typeof chunk === 'string'
          ? chunk
          : Buffer.from(chunk as Uint8Array).toString(),
      );
      return true;
    }) as typeof process.stdout.write);
});

afterEach(() => {
  writeSpy.mockRestore();
});

describe('writeOutput', () => {
  it('writes markdown to stdout when format=md and no out path', async () => {
    await writeOutput({ format: 'md', markdown: '# hello\n', json: '{}' });
    expect(stdoutChunks.join('')).toBe('# hello\n');
  });

  it('writes JSON with a trailing newline to stdout when format=json and no out path', async () => {
    await writeOutput({ format: 'json', markdown: '', json: '{"a":1}' });
    expect(stdoutChunks.join('')).toBe('{"a":1}\n');
  });

  it('writes both formats with a separator (no leading blank line) when format=both and no out path', async () => {
    await writeOutput({ format: 'both', markdown: '# md\n', json: '{"a":1}' });
    const out = stdoutChunks.join('');
    // Markdown ends in \n, then the separator follows immediately (no extra blank line).
    expect(out).toBe('# md\n--- JSON ---\n{"a":1}\n');
  });

  it('writes markdown to a file when format=md and out is given', async () => {
    const path = join(root, 'r1.md');
    await writeOutput({ format: 'md', markdown: '# file\n', json: '{}', out: path });
    expect(await fs.readFile(path, 'utf8')).toBe('# file\n');
  });

  it('writes JSON with a trailing newline to a file when format=json', async () => {
    const path = join(root, 'r2.json');
    await writeOutput({ format: 'json', markdown: '', json: '{"k":2}', out: path });
    expect(await fs.readFile(path, 'utf8')).toBe('{"k":2}\n');
  });

  it('writes markdown to out and JSON to its sibling when format=both', async () => {
    const path = join(root, 'r3.md');
    await writeOutput({ format: 'both', markdown: '# both\n', json: '{"k":3}', out: path });
    expect(await fs.readFile(path, 'utf8')).toBe('# both\n');
    expect(await fs.readFile(join(root, 'r3.json'), 'utf8')).toBe('{"k":3}\n');
  });
});
