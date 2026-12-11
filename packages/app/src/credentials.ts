import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const ACCOUNTS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'REVIEWDEBT_GITHUB_TOKEN', 'REVIEWDEBT_CHAT_STATE_KEY'] as const;
/** Opt-in macOS adapter. Only the companion reads these fixed Keychain accounts. */
export async function keychainEnvironment(environment: NodeJS.ProcessEnv, read = async (account: string) => (await execute('/usr/bin/security', ['find-generic-password', '-s', 'reviewdebt', '-a', account, '-w'], { timeout: 15000, maxBuffer: 16000 })).stdout.trim()): Promise<NodeJS.ProcessEnv> {
  const result = { ...environment }; if (environment.REVIEWDEBT_USE_KEYCHAIN !== 'true') return result;
  if (process.platform !== 'darwin') throw new Error('This Keychain adapter supports macOS. Configure another trusted credential source for this platform.');
  for (const account of ACCOUNTS) if (!result[account]) { try { result[account] = await read(account); } catch { /* A missing credential is shown as unavailable provider/storage, never logged. */ } }
  return result;
}
