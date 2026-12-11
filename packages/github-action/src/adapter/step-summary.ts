import { promises as fs } from 'node:fs';

/**
 * Append Markdown to the `$GITHUB_STEP_SUMMARY` file. This is what shows
 * up under the workflow run in the GitHub UI's "Summary" section.
 *
 * If `GITHUB_STEP_SUMMARY` is not set (e.g. the Action is being smoke-tested
 * outside a workflow runner), this is a no-op — never throws.
 */
export async function writeStepSummary(markdown: string): Promise<void> {
  const path = process.env['GITHUB_STEP_SUMMARY'];
  if (!path) return;
  await fs.appendFile(path, markdown);
}
