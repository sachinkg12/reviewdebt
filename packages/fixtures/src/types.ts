import type { Admissibility, PullRequestContext } from '@reviewdebt/core';

export interface FixtureFile {
  path: string;
  content: string;
}

export interface FixtureRename {
  from: string;
  to: string;
  /** Optional new content; if absent, the file content is preserved from base. */
  content?: string;
}

export interface FixtureScenario {
  id: string;
  description: string;
  /** Pre-built PullRequestContext for direct core / reporter tests. */
  context: PullRequestContext;
  /** Expected outcomes for the scan-against-builtin-checks assertion. */
  expectedFindings: {
    scoreBand: Admissibility;
    firingChecks: string[];
    scoreRange: [number, number];
  };
  /** Files present at the base commit. Defaults to a minimal README if absent. */
  baseFiles?: FixtureFile[];
  /** Files written or modified in the head commit. */
  headFiles?: FixtureFile[];
  /** Paths to delete in the head commit (relative to repo root). */
  deletedFiles?: string[];
  /** Files renamed in the head commit (git mv). */
  renamedFiles?: FixtureRename[];
  /** Optional PR-like metadata used by adapters that materialize the scenario. */
  prTitle?: string;
  prBody?: string;
  /** Optional head commit message; defaults to prTitle or "pr commit". */
  headCommitMessage?: string;
}
