import { Command } from 'commander';
import { initCommand } from './commands/init.js';
import { validateConfigCommand } from './commands/validate-config.js';
import { explainCommand } from './commands/explain.js';
import { scanCommand } from './commands/scan.js';

export function createProgram(): Command {
  const program = new Command();
  program
    .name('reviewdebt')
    .description('ReviewDebt — measure human review burden of a pull request.')
    .version('0.1.0');
  program.addCommand(initCommand);
  program.addCommand(validateConfigCommand);
  program.addCommand(explainCommand);
  program.addCommand(scanCommand);
  return program;
}
