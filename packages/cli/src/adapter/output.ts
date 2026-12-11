import { promises as fs } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type OutputFormat = 'md' | 'json' | 'both';

export interface WriteOutputArgs {
  format: OutputFormat;
  markdown: string;
  json: string;
  /** If absent, output goes to stdout. */
  out?: string;
}

function jsonSiblingPath(mdPath: string): string {
  return mdPath.toLowerCase().endsWith('.md')
    ? `${mdPath.slice(0, -3)}.json`
    : `${mdPath}.json`;
}

export async function writeOutput(args: WriteOutputArgs): Promise<void> {
  if (!args.out) {
    if (args.format === 'json') {
      process.stdout.write(`${args.json}\n`);
      return;
    }
    if (args.format === 'md') {
      process.stdout.write(args.markdown);
      return;
    }
    // both
    process.stdout.write(args.markdown);
    process.stdout.write('--- JSON ---\n');
    process.stdout.write(`${args.json}\n`);
    return;
  }

  const out = resolve(args.out);
  await fs.mkdir(dirname(out), { recursive: true });
  if (args.format === 'md') {
    await fs.writeFile(out, args.markdown);
    return;
  }
  if (args.format === 'json') {
    await fs.writeFile(out, `${args.json}\n`);
    return;
  }
  // both: write markdown to args.out and JSON to its sibling
  await fs.writeFile(out, args.markdown);
  await fs.writeFile(jsonSiblingPath(out), `${args.json}\n`);
}
