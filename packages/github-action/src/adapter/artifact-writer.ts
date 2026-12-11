import { promises as fs } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface WriteOutputFilesArgs {
  jsonPath: string;
  markdownPath: string;
  json: string;
  markdown: string;
}

/**
 * Write the JSON and Markdown reports to disk. **This runs BEFORE any
 * Octokit write API call** so a 403 on the PR comment never loses the
 * result. The user's `actions/upload-artifact` step picks these files up
 * later.
 *
 * JSON gets a trailing newline; Markdown is written verbatim (its renderer
 * already adds a trailing newline).
 */
export async function writeOutputFiles(args: WriteOutputFilesArgs): Promise<void> {
  const jsonAbs = resolve(args.jsonPath);
  const mdAbs = resolve(args.markdownPath);
  await fs.mkdir(dirname(jsonAbs), { recursive: true });
  await fs.mkdir(dirname(mdAbs), { recursive: true });
  await fs.writeFile(jsonAbs, `${args.json}\n`);
  await fs.writeFile(mdAbs, args.markdown);
}
