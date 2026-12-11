import { Command, Option } from 'commander';
import { promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import {
  scan as runEngine,
  builtinChecks,
  validateReport,
  ConfigError,
} from '@reviewdebt/core';
import { renderMarkdown, renderJson } from '@reviewdebt/reporters';
import { loadConfig } from '../adapter/config-loader.js';
import { buildLocalContext } from '../adapter/local-git.js';
import { writeOutput, type OutputFormat } from '../adapter/output.js';
import { EXIT_OK, EXIT_FAILURE } from '../adapter/exit-codes.js';

export interface ScanDeps {
  cwd: () => string;
  exit: (code: number) => never;
  stderr: (msg: string) => void;
  stdout: (msg: string) => void;
}

const realDeps: ScanDeps = {
  cwd: () => process.cwd(),
  exit: (code) => process.exit(code),
  stderr: (msg) => process.stderr.write(msg),
  stdout: (msg) => process.stdout.write(msg),
};

export interface ScanOptions {
  base: string;
  head: string;
  format: OutputFormat;
  out?: string;
  config?: string;
  prTitle?: string;
  prBody?: string;
  prBodyFile?: string;
}

async function readPrBody(options: ScanOptions, cwd: string): Promise<string> {
  if (options.prBodyFile) {
    return fs.readFile(resolve(cwd, options.prBodyFile), 'utf8');
  }
  return options.prBody ?? '';
}

export async function runScan(
  options: ScanOptions,
  deps: ScanDeps = realDeps,
): Promise<void> {
  // 1. Load config.
  let loaded;
  try {
    loaded = await loadConfig(options.config, deps.cwd());
  } catch (err) {
    if (err instanceof ConfigError) {
      deps.stderr(`Config invalid: ${err.message}\n`);
      deps.exit(EXIT_FAILURE);
      return;
    }
    throw err;
  }

  // 2. PR body resolution.
  const prBody = await readPrBody(options, deps.cwd());

  // 3. Build context.
  let context;
  try {
    context = await buildLocalContext({
      cwd: deps.cwd(),
      baseRef: options.base,
      headRef: options.head,
      prTitle: options.prTitle,
      prBody,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    deps.stderr(`Could not resolve refs ${options.base}..${options.head}: ${msg}\n`);
    deps.exit(EXIT_FAILURE);
    return;
  }

  // 4. Run engine.
  const report = runEngine({
    context,
    config: loaded.config,
    checks: builtinChecks,
    configWarnings: loaded.warnings,
  });

  // 4b. Validate the produced report against the published schema before emitting
  // it — a corrupt config or engine bug should surface as a warning, not ship silently.
  const validation = validateReport(report);
  if (!validation.valid) {
    deps.stderr(
      `Warning: produced report failed schema validation: ${validation.errors.join('; ')}\n`,
    );
  }

  // 5. Render.
  const markdown = renderMarkdown(report);
  const json = renderJson(report, { pretty: true });

  // 6. Write output.
  if (!options.out) {
    // No file target — emit to the injected stdout so tests can capture it.
    if (options.format === 'json') {
      deps.stdout(`${json}\n`);
    } else if (options.format === 'md') {
      deps.stdout(markdown);
    } else {
      // both
      deps.stdout(markdown);
      deps.stdout('--- JSON ---\n');
      deps.stdout(`${json}\n`);
    }
  } else {
    await writeOutput({
      format: options.format,
      markdown,
      json,
      out: options.out,
    });
  }

  // 7. Apply failOnScoreAbove (if set in config).
  const threshold = loaded.config.failOnScoreAbove;
  if (threshold !== null && report.reviewDebtScore > threshold) {
    deps.stderr(
      `ReviewDebt score ${report.reviewDebtScore} exceeds threshold ${threshold}.\n`,
    );
    deps.exit(EXIT_FAILURE);
    return;
  }

  deps.exit(EXIT_OK);
}

export const scanCommand = new Command('scan')
  .description('Scan a PR (base..head) and produce a ReviewDebt report.')
  .option('--base <ref>', 'base ref', 'main')
  .option('--head <ref>', 'head ref', 'HEAD')
  .addOption(
    new Option('--format <fmt>', 'output format').choices(['md', 'json', 'both']).default('md'),
  )
  .option('--out <path>', 'write to file instead of stdout')
  .option('-c, --config <path>', 'config file path')
  .option('--pr-title <str>', 'override PR title')
  .option('--pr-body <str>', 'override PR body')
  .option('--pr-body-file <path>', 'read PR body from file')
  .action(async (opts: ScanOptions) => {
    await runScan(opts);
  });
