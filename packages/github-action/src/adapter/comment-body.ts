import { REVIEWDEBT_MARKER } from '@reviewdebt/reporters';

/** Leave the complete report in artifacts; GitHub comments have a bounded body. */
export function boundedComment(markdown: string, limit = 60000): string {
  if (Buffer.byteLength(markdown) <= limit) return markdown;
  const note = '\n\n_Report shortened for GitHub. Download the complete Markdown, JSON and HTML from this workflow’s artifacts._\n';
  const bytes = Buffer.from(markdown); let end = Math.max(0, limit - Buffer.byteLength(note) - 200); while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  let content = bytes.subarray(0, end).toString('utf8');
  const newline = content.lastIndexOf('\n'); if (newline > 0) content = content.slice(0, newline);
  const fences = content.split('\n').filter((line) => /^\s*```/.test(line)).length;
  if (fences % 2) content += '\n```';
  const openDetails = (content.match(/<details(?:\s[^>]*)?>/g) ?? []).length - (content.match(/<\/details>/g) ?? []).length;
  content += '\n</details>'.repeat(Math.max(0, openDetails));
  const result = `${content}${note}\n${REVIEWDEBT_MARKER}\n`;
  return Buffer.byteLength(result) <= limit ? result : `${REVIEWDEBT_MARKER}\n${note}\n${REVIEWDEBT_MARKER}\n`;
}
