import type { Check, CheckResult, EvidenceItem } from '../types/check.js';

const CAP = 25;

function fileCountPoints(n: number): number {
  if (n >= 51) return 15;
  if (n >= 26) return 10;
  if (n >= 11) return 5;
  return 0;
}

function locPoints(loc: number): number {
  if (loc >= 1001) return 12;
  if (loc >= 501) return 7;
  if (loc >= 201) return 3;
  return 0;
}

export const diffSizeCheck: Check = {
  id: 'diff-size',
  title: 'Diff size',
  run(ctx): CheckResult | null {
    const files = ctx.changedFiles;
    const fileCount = files.length;
    const loc = files.reduce((s, f) => s + f.addedLines + f.deletedLines, 0);
    const hasBinary = files.some((f) => f.isBinary);
    const hasGenerated = files.some((f) => f.isGenerated);
    const hasHuge = files.some((f) => f.addedLines > 500);

    // Lines from files with more than 500 added lines are excluded from the
    // aggregate LoC band to avoid double counting the same review burden:
    // a single oversized file is captured by the per-file huge-file flag.
    const locForBand = files.reduce(
      (s, f) => s + (f.addedLines > 500 ? 0 : f.addedLines + f.deletedLines),
      0,
    );

    const fc = fileCountPoints(fileCount);
    const lp = locPoints(locForBand);
    const binaryPts = hasBinary ? 3 : 0;
    const generatedPts = hasGenerated ? 2 : 0;
    const hugePts = hasHuge ? 3 : 0;
    const sizePts = fc + lp;
    const extraPts = binaryPts + generatedPts + hugePts;

    const floorApplies = fileCount <= 10 && loc < 200;
    const sizePtsAfterFloor = floorApplies ? 0 : sizePts;

    const total = Math.min(CAP, sizePtsAfterFloor + extraPts);
    if (total === 0) return null;

    const evidence: EvidenceItem[] = [];
    if (fc > 0 && !floorApplies) {
      evidence.push({ kind: 'changed-files', detail: `${fileCount} files changed`, meta: { count: fileCount } });
    }
    if (lp > 0 && !floorApplies) {
      const oversized = loc - locForBand;
      const detail =
        oversized > 0
          ? `${loc} lines changed (${oversized} in oversized file(s), scored separately)`
          : `${loc} lines changed`;
      evidence.push({ kind: 'lines-changed', detail, meta: { lines: loc } });
    }
    if (hasBinary) evidence.push({ kind: 'binary', detail: 'Binary file(s) present' });
    if (hasGenerated) evidence.push({ kind: 'generated', detail: 'Generated file(s) present' });
    if (hasHuge) evidence.push({ kind: 'huge-file', detail: 'A single file has more than 500 added lines' });

    return {
      id: 'diff-size',
      title: 'Diff size',
      severity: total >= 18 ? 'high' : total >= 10 ? 'medium' : 'low',
      scoreImpact: total,
      evidence,
      explanation: 'PR is large — review will take longer.',
      reviewerAction: 'Sample a few representative files first; ask the author to split if scope is unclear.',
      authorAction: 'If multiple unrelated changes are bundled, consider splitting the PR.',
    };
  },
};
