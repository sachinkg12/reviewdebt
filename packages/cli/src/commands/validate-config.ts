import { Command } from 'commander';
import { ConfigError } from '@reviewdebt/core';
import { loadConfig } from '../adapter/config-loader.js';
import { EXIT_OK, EXIT_FAILURE } from '../adapter/exit-codes.js';

export interface ValidateDeps {
  cwd: () => string;
  exit: (code: number) => never;
  stderr: (msg: string) => void;
  stdout: (msg: string) => void;
}

const realDeps: ValidateDeps = {
  cwd: () => process.cwd(),
  exit: (code) => process.exit(code),
  stderr: (msg) => process.stderr.write(msg),
  stdout: (msg) => process.stdout.write(msg),
};

export async function runValidateConfig(
  options: { config?: string },
  deps: ValidateDeps = realDeps,
): Promise<void> {
  try {
    const result = await loadConfig(options.config, deps.cwd());
    if (result.warnings.length > 0) {
      deps.stdout(`Config OK with ${result.warnings.length} warning(s):\n`);
      for (const w of result.warnings) {
        deps.stdout(`  - [${w.kind}] ${w.message}\n`);
      }
    } else {
      deps.stdout('Config OK.\n');
    }
    deps.exit(EXIT_OK);
  } catch (err) {
    if (err instanceof ConfigError) {
      deps.stderr(`Config invalid: ${err.message}\n`);
      deps.exit(EXIT_FAILURE);
      return;
    }
    throw err;
  }
}

export const validateConfigCommand = new Command('validate-config')
  .description('Parse .reviewdebt.yml; exit 0 on warnings-only, 1 on validation errors.')
  .option('-c, --config <path>', 'config file path')
  .action(async (opts: { config?: string }) => {
    await runValidateConfig(opts);
  });
