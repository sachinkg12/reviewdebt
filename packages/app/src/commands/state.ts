import type { Command } from 'commander';
import { resolve } from 'node:path';
import { FileStateStore, GitRepository, ReviewHistoryRepository } from '@reviewdebt/analysis';
import type { FindingDisposition } from '@reviewdebt/analysis';
export function registerStateCommands(program: Command): void {
  const options = (command: Command) => command.option('--repo <path>', 'Repository', process.cwd()).option('--state-dir <path>', 'State directory relative to repository', '.reviewdebt-cache');
  options(program.command('history').description('Inspect PR-scoped history or record a reviewer disposition.'))
    .requiredOption('--scope <scope>', 'Stable PR or branch review identity').option('--finding <id>', 'Finding to update').option('--disposition <state>', 'open, acknowledged or dismissed')
    .option('--reason <text>', 'Review reason; required for dismissal', '').option('--reviewer <name>', 'Reviewer identifier').action(async (o) => {
      const store = new FileStateStore(resolve(o.repo, o.stateDir)), history = new ReviewHistoryRepository(store), repositoryId = new GitRepository(o.repo).id;
      const result = o.finding ? await history.disposition(repositoryId, o.scope, o.finding, o.disposition as FindingDisposition, o.reason, o.reviewer ?? '') : await history.get(repositoryId, o.scope);
      console.log(JSON.stringify(result ?? { scope: o.scope, status: 'no-history' }, null, 2));
    });
  options(program.command('state').description('Inspect cache size or preview/apply byte and age retention.'))
    .option('--max-bytes <number>', 'Maximum total bytes; history records stay protected').option('--max-age-days <number>', 'Maximum cache age in days')
    .option('--apply', 'Apply pruning; absent means preview only').action(async (o) => {
      const store = new FileStateStore(resolve(o.repo, o.stateDir));
      const result = o.maxBytes !== undefined || o.maxAgeDays !== undefined ? await store.prune({ maxBytes: o.maxBytes === undefined ? undefined : Number(o.maxBytes), maxAgeMs: o.maxAgeDays === undefined ? undefined : Number(o.maxAgeDays) * 86400000, apply: !!o.apply }) : await store.inspect();
      console.log(JSON.stringify(result, null, 2));
    });
}
