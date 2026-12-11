import { StringDecoder } from 'node:string_decoder';
import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { ProviderFactory } from './registry.js';
import { REVIEW_INSTRUCTIONS } from '../../domain/prompt.js';
import { validateExplanation } from '../../validation/explanation.js';
import { digest } from '../../domain/hash.js';
function argumentsFrom(text?: string): string[] | undefined {
  try { const value = JSON.parse(text || '[]'); return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : undefined; } catch { return; }
}
export const commandProvider: ProviderFactory = {
  id: 'command', label: 'Configured assistant command',
  fromEnvironment: (env) => ({ id: 'command', model: env.REVIEWDEBT_COMMAND_MODEL || '', command: env.REVIEWDEBT_COMMAND && argumentsFrom(env.REVIEWDEBT_COMMAND_ARGS) ? { executable: env.REVIEWDEBT_COMMAND, args: argumentsFrom(env.REVIEWDEBT_COMMAND_ARGS)! } : undefined }),
  status: (config) => ({ id: 'command', label: 'Configured assistant command', ready: !!config.command && isAbsolute(config.command.executable), detail: 'Set REVIEWDEBT_COMMAND to a trusted absolute executable implementing the JSON stdin/stdout protocol; optional REVIEWDEBT_COMMAND_ARGS is a JSON string array. No shell is used.' }),
  create(config) {
    if (!config.command || !isAbsolute(config.command.executable)) throw new Error('An absolute trusted command is required.');
    const command = config.command;
    return { id: `command/${digest({ command, model: config.model }).slice(0, 20)}`, async explain(unit, invocation = {}) {
      const timeout = AbortSignal.timeout(invocation.timeoutMs ?? 90000), signal = invocation.signal ? AbortSignal.any([invocation.signal, timeout]) : timeout;
      if (signal.aborted) throw new Error('Assistant command cancelled.');
      const text = await new Promise<string>((accept, reject) => {
        const child = spawn(command.executable, command.args, { shell: false, stdio: ['pipe', 'pipe', 'pipe'], signal });
        let output = '', settled = false, size = 0; const decoder = new StringDecoder('utf8');
        let forced: ReturnType<typeof setTimeout> | undefined; const stop = () => { forced = setTimeout(() => child.kill('SIGKILL'), 1000); forced.unref(); }; signal.addEventListener('abort', stop, { once: true });
        const fail = (reason: string) => { if (!settled) { settled = true; reject(new Error(reason)); } };
        child.on('error', () => fail(signal.aborted ? 'Assistant command cancelled or timed out.' : 'Assistant command could not start.'));
        child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 100000) { fail('Assistant output exceeded 100000 bytes.'); child.kill(); } else output += decoder.write(chunk); });
        child.stderr.resume(); child.stdin.on('error', () => fail('Assistant command closed its input.'));
        child.on('close', (code) => { signal.removeEventListener('abort', stop); if (forced) clearTimeout(forced); output += decoder.end(); if (settled) return; settled = true; if (code !== 0 || signal.aborted) reject(new Error(signal.aborted ? 'Assistant command cancelled or timed out.' : 'Assistant command exited unsuccessfully.')); else accept(output); });
        child.stdin.end(JSON.stringify({ version: 1, instructions: REVIEW_INSTRUCTIONS, unit, maxOutputTokens: invocation.maxOutputTokens ?? config.maxOutputTokens ?? 2000 }));
      });
      return validateExplanation(text, unit, 'command', config.model || undefined);
    } };
  },
};
