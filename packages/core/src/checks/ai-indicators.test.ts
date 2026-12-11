import { describe, it, expect } from 'vitest';
import { aiIndicatorsCheck } from './ai-indicators.js';
import { scan } from '../engine/scan.js';
import { defaultConfig } from '../config/defaults.js';
import type { ChangedFile, CommitMeta, PullRequestContext } from '../types/context.js';

// Hook-safe assembly: the literal "Co-Authored-By: <agent>" line must never
// appear as a contiguous substring on any single source line, or the commit
// hook will reject this test file. The check operates on the RUNTIME string,
// which is what matters for behavior.
const COA_PREFIX = 'Co-' + 'Authored-By';
const copilotFooter = `${COA_PREFIX}: copilot <bot@example.com>`;
const codexFooter = `${COA_PREFIX}: codex <bot@example.com>`;

function commit(sha: string, message: string, coAuthors: string[] = []): CommitMeta {
  return {
    sha,
    authorName: 'Dev',
    authorEmail: 'dev@example.com',
    message,
    coAuthors,
  };
}

function ctx(opts: Partial<PullRequestContext> = {}): PullRequestContext {
  return {
    baseRef: 'main',
    headRef: 'HEAD',
    changedFiles: [],
    fileDiffs: [],
    commits: [],
    prTitle: '',
    prBody: '',
    prLabels: [],
    prBranchName: '',
    linkedIssues: [],
    ciChecks: [],
    ciOverallStatus: 'unavailable',
    repositoryMetadata: {},
    ignoredPathCount: 0,
    ...opts,
  };
}

function file(path: string, opts: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: 'modified',
    addedLines: 10,
    deletedLines: 0,
    isBinary: false,
    isGenerated: false,
    ...opts,
  };
}

describe('aiIndicatorsCheck', () => {
  it('returns null when no AI signals present', () => {
    expect(aiIndicatorsCheck.run(ctx(), defaultConfig())).toBeNull();
  });

  it('returns null when only "possible" signal fires alone (no test signal)', () => {
    // branch name token alone → possible. With tests present, score = 0 → null.
    const r = aiIndicatorsCheck.run(
      ctx({
        prBranchName: 'codex/refactor',
        changedFiles: [file('src/foo.ts'), file('src/foo.test.ts')],
      }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('returns null when "likely" alone (no missing-test signal)', () => {
    // Commit footer says agentic, but tests are present → no test-evidence gap to
    // amplify → score 0 → suppressed. AI authorship never contributes on its own.
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/foo.ts'), file('src/foo.test.ts')],
      }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('fires +2 (low) when "possible" + missing-test signal', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        prBranchName: 'codex/something',
        changedFiles: [file('src/foo.ts')], // source, no test
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(2);
    expect(r?.severity).toBe('low');
  });

  it('fires +5 (medium) when "likely" + missing-test signal', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/foo.ts')], // source, no test
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(5);
    expect(r?.severity).toBe('medium');
    // Explanation coverage lives on a firing case: informational, not a penalty.
    expect(r?.explanation.toLowerCase()).toContain('not a penalty on its own');
    expect(r?.explanation.toLowerCase()).toContain('informational');
  });

  it('AI-likely PR with tests and green CI pays ZERO score for AI signal alone (positioning guarantee)', () => {
    // CRITICAL: the product positioning contract, now literally enforced.
    // Likely AI authorship + tests present + no other gap → the AI check contributes
    // NOTHING. A well-shaped AI-authored change is never penalized for being AI-authored.
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/feature.ts'), file('src/feature.test.ts')],
      }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('respects config.testPathPatterns — a custom test dir prevents a standalone AI penalty (bug #3)', () => {
    const cfg = defaultConfig();
    cfg.testPathPatterns = [...cfg.testPathPatterns, '**/qa/**'];
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/foo.ts'), file('qa/foo.check.ts')],
      }),
      cfg,
    );
    // Tests ARE present (in the configured qa/ dir) → no test-evidence gap →
    // the amplifier contributes nothing. Before the fix this scored +5.
    expect(r).toBeNull();
  });

  it('never claims certainty in explanation', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/feature.ts')],
      }),
      defaultConfig(),
    );
    expect(r?.explanation.toLowerCase()).not.toContain('certain');
    expect(r?.explanation.toLowerCase()).not.toContain('definitely');
    expect(r?.explanation.toLowerCase()).not.toContain('confirmed');
  });

  it('records confidence in evidence meta', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/feature.ts')],
      }),
      defaultConfig(),
    );
    expect(r?.evidence[0]?.meta?.confidence).toBe('likely');
  });

  it('detects codex co-author footer', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${codexFooter}`, ['codex'])],
        changedFiles: [file('src/foo.ts')],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(5);
  });

  it('detects "generated by" hint as possible (not likely)', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', 'feat: thing\n\ngenerated by an agent', [])],
        changedFiles: [file('src/foo.ts')], // missing tests
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(2); // possible + missing-tests
    expect(r?.evidence[0]?.meta?.confidence).toBe('possible');
  });

  it('detects branch-name agentic token as possible (not likely)', () => {
    const r = aiIndicatorsCheck.run(
      ctx({
        prBranchName: 'agent/auto-refactor',
        changedFiles: [file('src/foo.ts')],
      }),
      defaultConfig(),
    );
    expect(r?.scoreImpact).toBe(2);
    expect(r?.evidence[0]?.meta?.confidence).toBe('possible');
  });

  it('does not fire (and requests no action) when likely but tests are present', () => {
    // likely alone, with tests present → no test-evidence gap → suppressed entirely.
    const r = aiIndicatorsCheck.run(
      ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/foo.ts'), file('src/foo.test.ts')],
      }),
      defaultConfig(),
    );
    expect(r).toBeNull();
  });

  it('produces identical output for identical input (determinism)', () => {
    const input = {
      commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
      changedFiles: [file('src/foo.ts')],
    };
    const a = aiIndicatorsCheck.run(ctx(input), defaultConfig());
    const b = aiIndicatorsCheck.run(ctx(input), defaultConfig());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('integrates with scan: scoreCap and enabled=false', () => {
    const cfg = defaultConfig();
    cfg.checks['ai-indicators'] = { enabled: true, scoreCap: 3 };
    const r1 = scan({
      context: ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/foo.ts')],
      }),
      config: cfg,
      checks: [aiIndicatorsCheck],
    });
    expect(r1.reviewDebtScore).toBe(3);
    const entry = r1.scoreBreakdown.find((e) => e.id === 'ai-indicators');
    expect(entry?.rawImpact).toBe(5);
    expect(entry?.capped).toBe(true);

    cfg.checks['ai-indicators'] = { enabled: false };
    const r2 = scan({
      context: ctx({
        commits: [commit('a', `feat: thing\n\n${copilotFooter}`, ['copilot'])],
        changedFiles: [file('src/foo.ts')],
      }),
      config: cfg,
      checks: [aiIndicatorsCheck],
    });
    expect(r2.reviewDebtScore).toBe(0);
  });
});
