import type { Report } from '@reviewdebt/core';

export const REVIEWDEBT_MARKER = '<!-- reviewdebt-report -->';

/** Extend a report while preserving the marker used for a single updatable PR comment. */
export function appendReportSection(markdown: string, section: string): string {
  const last = markdown.lastIndexOf(REVIEWDEBT_MARKER);
  if (last < 0) throw new Error('Report is missing its comment marker.');
  return markdown.slice(0, last).trimEnd() + '\n\n' + section.trim() + '\n\n' + REVIEWDEBT_MARKER + '\n';
}
/** Put the semantic explanation before the older heuristic score while keeping one comment. */
export function prependReportSection(markdown: string, section: string): string {
  const first = markdown.indexOf(REVIEWDEBT_MARKER);
  if (first < 0) throw new Error('Report is missing its comment marker.');
  const end = first + REVIEWDEBT_MARKER.length;
  return markdown.slice(0, end) + '\n\n' + section.trim() + '\n\n' + markdown.slice(end).trimStart();
}

const BAND_LABEL: Record<Report['admissibility'], string> = {
  low: 'Low review burden',
  normal: 'Normal review',
  'needs-evidence': 'Needs evidence',
  high: 'High review burden',
};

function bullets(lines: string[]): string {
  if (lines.length === 0) return '_None._';
  return lines.map((l) => `- ${l}`).join('\n');
}

function numbered(lines: string[]): string {
  if (lines.length === 0) return '_None._';
  return lines.map((l, i) => `${i + 1}. ${l}`).join('\n');
}

function breakdownTable(report: Report): string {
  if (report.scoreBreakdown.length === 0) return '_No checks fired._';
  const header = '| Check | Raw | Applied | Capped | Severity |';
  const sep = '|---|---:|---:|:---:|---|';
  const rows = report.scoreBreakdown.map(
    (e) =>
      `| ${e.title} | ${e.rawImpact} | ${e.appliedImpact} | ${e.capped ? 'yes' : 'no'} | ${e.severity} |`,
  );
  return [header, sep, ...rows].join('\n');
}

export function renderMarkdown(report: Report): string {
  const lines: string[] = [];
  lines.push(REVIEWDEBT_MARKER);
  lines.push('');
  lines.push(`**ReviewDebt: ${report.reviewDebtScore} / 100 — ${BAND_LABEL[report.admissibility]}**`);
  lines.push('');
  lines.push(`Estimated human review effort: ${report.estimatedReviewMinutes} minutes`);
  lines.push('');
  lines.push('### Why');
  lines.push(numbered(report.topReasons));
  lines.push('');
  lines.push('### Reviewer focus');
  lines.push(bullets(report.reviewerFocus));
  lines.push('');
  lines.push('### Author next actions');
  lines.push(bullets(report.authorNextActions));
  lines.push('');
  lines.push('<details><summary>Score breakdown</summary>');
  lines.push('');
  lines.push(breakdownTable(report));
  lines.push('');
  lines.push('</details>');

  if (report.configWarnings.length > 0) {
    lines.push('');
    lines.push('### Configuration notes');
    lines.push(bullets(report.configWarnings.map((w) => `${w.kind}: ${w.message}`)));
  }

  if (report.ignoredPathCount > 0) {
    lines.push('');
    lines.push(`Ignored paths: ${report.ignoredPathCount}`);
  }

  lines.push('');
  lines.push(REVIEWDEBT_MARKER);
  return lines.join('\n') + '\n';
}
