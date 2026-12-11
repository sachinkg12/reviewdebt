import { Command } from 'commander';
import { builtinChecks } from '@reviewdebt/core';

export interface ExplainDeps {
  exit: (code: number) => never;
  stderr: (msg: string) => void;
  stdout: (msg: string) => void;
}

const realDeps: ExplainDeps = {
  exit: (code) => process.exit(code),
  stderr: (msg) => process.stderr.write(msg),
  stdout: (msg) => process.stdout.write(msg),
};

export async function runExplain(
  checkId: string | undefined,
  deps: ExplainDeps = realDeps,
): Promise<void> {
  if (checkId) {
    const c = builtinChecks.find((x) => x.id === checkId);
    if (!c) {
      deps.stderr(`Unknown check: ${checkId}\n`);
      deps.exit(1);
      return;
    }
    deps.stdout(`${c.id} — ${c.title}\n`);
    deps.exit(0);
    return;
  }
  deps.stdout('Built-in checks:\n');
  for (const c of builtinChecks) {
    deps.stdout(`  ${c.id.padEnd(22)} ${c.title}\n`);
  }
  deps.exit(0);
}

export const explainCommand = new Command('explain')
  .description('Describe built-in checks (no scan).')
  .argument('[check-id]', 'check id to describe; omit to list all')
  .action(async (checkId?: string) => {
    await runExplain(checkId);
  });
