import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { simpleGit } from 'simple-git';
import type { FixtureScenario } from '../types.js';

export interface MaterializeResult {
  baseRef: string;
  headRef: string;
  branchName: string;
}

/**
 * Write a fixture scenario into a real on-disk git repo with two commits
 * (base and head). Returns the SHAs so adapter tests can drive a real
 * `git diff base..head` against the materialized state.
 *
 * The repo is created with a fixed local user identity so commits succeed
 * without relying on the host's global git config. No network access.
 */
export async function materializeScenario(
  scenario: FixtureScenario,
  tmpDir: string,
): Promise<MaterializeResult> {
  await fs.mkdir(tmpDir, { recursive: true });
  const git = simpleGit({ baseDir: tmpDir, allowConfig: ['commit.gpgsign'] });
  await git.init(['--initial-branch=main']);
  await git.addConfig('user.email', 'fixture@example.com', false, 'local');
  await git.addConfig('user.name', 'Fixture Bot', false, 'local');
  await git.addConfig('commit.gpgsign', 'false', false, 'local');

  // Base commit.
  const baseFiles = scenario.baseFiles ?? [{ path: 'README.md', content: '# fixture\n' }];
  for (const f of baseFiles) {
    const full = join(tmpDir, f.path);
    await fs.mkdir(dirname(full), { recursive: true });
    await fs.writeFile(full, f.content);
  }
  await git.add('.');
  await git.commit('base');
  const baseRef = (await git.revparse(['HEAD'])).trim();

  // Branch for the head commit.
  const branchName = 'pr/fixture';
  await git.checkoutLocalBranch(branchName);

  // Apply deletions.
  for (const path of scenario.deletedFiles ?? []) {
    const full = join(tmpDir, path);
    try {
      await git.rm([path]);
    } catch {
      // If the file wasn't tracked, fall back to a filesystem unlink.
      await fs.rm(full, { force: true });
    }
  }

  // Apply renames.
  for (const r of scenario.renamedFiles ?? []) {
    await git.mv(r.from, r.to);
    if (r.content !== undefined) {
      const full = join(tmpDir, r.to);
      await fs.mkdir(dirname(full), { recursive: true });
      await fs.writeFile(full, r.content);
    }
  }

  // Apply additions / modifications.
  for (const f of scenario.headFiles ?? []) {
    const full = join(tmpDir, f.path);
    await fs.mkdir(dirname(full), { recursive: true });
    await fs.writeFile(full, f.content);
  }

  await git.add('.');
  const message =
    scenario.headCommitMessage ?? scenario.prTitle ?? `${scenario.id} — head`;
  await git.commit(message);
  const headRef = (await git.revparse(['HEAD'])).trim();

  return { baseRef, headRef, branchName };
}
