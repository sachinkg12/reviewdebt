import type { Check, CheckResult, EvidenceItem } from '../types/check.js';

const CAP = 8;
const POINTS_SINGLE_LARGE = 5;
const POINTS_WIDE_SPREAD = 5;
const LARGE_FILE_THRESHOLD = 300;
const WIDE_SPREAD_DIR_THRESHOLD = 5;

export const reviewConcentrationCheck: Check = {
  id: 'review-concentration',
  title: 'Review concentration',
  run(ctx): CheckResult | null {
    const evidence: EvidenceItem[] = [];
    let raw = 0;

    // Single large file: pick the LARGEST file with addedLines > threshold.
    const largeFiles = ctx.changedFiles
      .filter((f) => f.addedLines > LARGE_FILE_THRESHOLD)
      .sort((a, b) => b.addedLines - a.addedLines);
    if (largeFiles.length > 0) {
      raw += POINTS_SINGLE_LARGE;
      const top = largeFiles[0]!;
      evidence.push({
        kind: 'single-large-file',
        detail: `Single file with ${top.addedLines} added lines.`,
        path: top.path,
        meta: { addedLines: top.addedLines },
      });
    }

    // Wide spread: count distinct top-level directories.
    const topDirs = new Set(
      ctx.changedFiles
        .map((f) => f.path.split('/')[0] ?? '')
        .filter((d) => d.length > 0),
    );
    if (topDirs.size > WIDE_SPREAD_DIR_THRESHOLD) {
      raw += POINTS_WIDE_SPREAD;
      evidence.push({
        kind: 'wide-spread',
        detail: `Changes span ${topDirs.size} top-level directories.`,
        meta: { dirCount: topDirs.size },
      });
    }

    if (raw === 0) return null;

    // Sort evidence by kind for determinism.
    evidence.sort((a, b) => a.kind.localeCompare(b.kind));

    return {
      id: 'review-concentration',
      title: 'Review concentration',
      severity: 'low',
      scoreImpact: Math.min(CAP, raw),
      evidence,
      explanation: 'PR is either concentrated in one large file or spread across many unrelated areas.',
      reviewerAction: 'Decide whether to focus first on the large file or to ask the author to split the PR.',
      authorAction: 'Consider splitting the PR by topic.',
    };
  },
};
