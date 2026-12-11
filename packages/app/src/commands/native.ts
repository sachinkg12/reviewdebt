import type { Command } from 'commander';
import { mkdir, writeFile, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGitHubReportPolicy } from '@reviewdebt/analysis';
import { NativeReviewEndpoint, assertNativeOrigin, runNativeHost } from '../native.js';
import { keychainEnvironment } from '../credentials.js';
const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
export function registerNativeCommands(program: Command): void {
  program.command('native-host').description('Run the restricted local Chrome native-messaging companion; stdout is protocol only.')
    .argument('<origin>', 'Chrome-provided extension origin').requiredOption('--extension-id <id>', 'Only this extension may connect').option('--repo <path>', 'Local workspace', process.cwd())
    .action(async (origin: string, options: { extensionId: string; repo: string }) => {
      assertNativeOrigin(origin, options.extensionId);
      const environment = await keychainEnvironment(process.env); await runNativeHost(new NativeReviewEndpoint(resolve(options.repo), { environment }), process.stdin, process.stdout);
    });
  program.command('prepare-native-host').description('Prepare a macOS/Linux launcher and registration JSON locally; does not install or publish them.')
    .requiredOption('--extension-id <id>', 'ID shown by Chrome for the reviewed unpacked extension').requiredOption('--github-repository <owner/repository>', 'Explicit allowed GitHub repository')
    .option('--repo <path>', 'Local workspace', process.cwd()).option('--out <path>', 'Prepared files directory', 'build/native-host')
    .option('--openai-model <model>', 'Explicit GPT model').option('--anthropic-model <model>', 'Explicit Claude model').option('--local-model <model>', 'Explicit compatible local model')
    .option('--report-workflow <path>', 'Explicit trusted workflow path for automatic report acquisition')
    .option('--report-artifact <name>', 'Expected artifact name', 'reviewdebt-report').option('--report-file <name>', 'Expected JSON basename', 'reviewdebt-analysis.json')
    .option('--use-keychain', 'Read fixed reviewdebt service accounts from macOS Keychain only after the companion starts')
    .action(async (options: { extensionId: string; githubRepository: string; repo: string; out: string; openaiModel?: string; anthropicModel?: string; localModel?: string; useKeychain?: boolean; reportWorkflow?: string; reportArtifact?: string; reportFile?: string }) => {
      assertNativeOrigin(`chrome-extension://${options.extensionId}/`, options.extensionId);
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.githubRepository)) throw new Error('Use an explicit owner/repository.');
      if (process.platform === 'win32') throw new Error('This launcher preparation targets macOS/Linux; Windows requires a native executable registration adapter.');
      if (options.reportWorkflow) validateGitHubReportPolicy({ workflow: options.reportWorkflow, artifact: options.reportArtifact!, filename: options.reportFile! });
      const directory = resolve(options.out), launcher = join(directory, 'reviewdebt-native-host.sh'); await mkdir(directory, { recursive: true, mode: 0o700 });
      const settings = { REVIEWDEBT_ALLOWED_GITHUB_REPOSITORIES: JSON.stringify([options.githubRepository]), OPENAI_MODEL: options.openaiModel, ANTHROPIC_MODEL: options.anthropicModel, LOCAL_MODEL: options.localModel, REVIEWDEBT_USE_KEYCHAIN: options.useKeychain ? 'true' : undefined, REVIEWDEBT_GITHUB_REPORT_WORKFLOW: options.reportWorkflow, REVIEWDEBT_GITHUB_REPORT_ARTIFACT: options.reportArtifact, REVIEWDEBT_GITHUB_REPORT_FILE: options.reportFile };
      // This command is bundled into app/dist/index.js; resolve independently of the caller's cwd.
      const entrypoint = fileURLToPath(new URL('./index.js', import.meta.url));
      const script = '#!/bin/sh\n' + Object.entries(settings).filter(([, value]) => value !== undefined).map(([key, value]) => `export ${key}=${quote(value!)}\n`).join('') + `exec ${quote(process.execPath)} ${quote(entrypoint)} native-host --repo ${quote(resolve(options.repo))} --extension-id ${quote(options.extensionId)} "$@"\n`;
      await writeFile(launcher, script, { mode: 0o700 }); await chmod(launcher, 0o700);
      const manifest = join(directory, 'org.reviewdebt.companion.json'); await writeFile(manifest, JSON.stringify({ name: 'org.reviewdebt.companion', description: 'ReviewDebt local PR conversation service', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${options.extensionId}/`] }, null, 2) + '\n', { mode: 0o600 });
      await chmod(manifest, 0o600);
      console.log(JSON.stringify({ launcher, manifest, installed: false, note: 'Review these files and follow the extension guide for explicit installation. No credentials are embedded.' }, null, 2));
    });
}
