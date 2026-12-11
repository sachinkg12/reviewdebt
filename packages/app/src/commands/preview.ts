import type { Command } from 'commander';
import { resolve } from 'node:path';
import { createApp, renderStandalone } from '../server.js';
import { demoAnalysis } from '../demo.js';
import { analyzeRepository } from '@reviewdebt/analysis';
import { repositoryOptions, projectOptions, writeArtifact } from './common.js';
import type { CommonOptions } from './common.js';
export function registerPreviewCommands(program: Command): void {
  program.command('serve').description('Start the optional loopback viewer. Models run only after explicit consent.')
    .option('--repo <path>', 'Repository', process.cwd()).option('--port <number>', 'Loopback port', '4317').action((options: { repo: string; port: string }) => {
      const port = Number(options.port); if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535.');
      const server = createApp(resolve(options.repo)); server.on('error', (error) => { console.error(`ReviewDebt: ${error.message}`); process.exitCode = 1; });
      server.listen(port, '127.0.0.1', () => console.log(`ReviewDebt: http://127.0.0.1:${port}\nRepository: ${resolve(options.repo)}\nModel execution requires explicit configuration and consent.`));
    });
  // Compatibility commands retain the previous visual-report and measurement interface.
  for (const name of ['report', 'measure']) repositoryOptions(program.command(name)).option('--out <path>', 'Output path').action(async (options: CommonOptions & { out?: string }) => {
    const analysis = options.demo ? demoAnalysis() : await analyzeRepository(options.repo, options.base, options.head, options.title, undefined, projectOptions(options));
    const output = name === 'report' ? await renderStandalone(analysis) : JSON.stringify({ repository: analysis.repository, demo: analysis.demo,
      baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef, metrics: analysis.graph.metrics, plan: { ...analysis.plan, units: analysis.plan.units.map(({ payload: _payload, ...unit }) => unit) }, warnings: analysis.warnings }, null, 2) + '\n';
    if (options.out || name === 'report') console.log(await writeArtifact(options.out ?? 'reviewdebt-visual.html', output)); else console.log(output);
  });
}
