export interface ContextChunker { readonly id: string; split(text: string, budgetBytes: number): string[] }
const bytes = (text: string) => new TextEncoder().encode(text).length;
function bytePieces(text: string, budget: number): string[] {
  const pieces: string[] = []; let current = '', size = 0;
  for (const c of text) { const n = bytes(c); if (current && size + n > budget) { pieces.push(current); current = ''; size = 0; } current += c; size += n; }
  if (current) pieces.push(current); return pieces;
}
/** Prefer diff hunks/declarations, then lines. Oversized individual lines use Unicode-safe fallback. */
export const sourceBoundaryChunker: ContextChunker = { id: 'source-boundaries', split(text, budget) {
  const blocks: string[] = []; let block = '';
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (block && (/^@@/.test(line) || /^[+\- ]?(?:export\s+)?(?:async\s+)?(?:function|class|interface|type)\s/.test(line))) { blocks.push(block); block = ''; }
    block += line;
  }
  if (block) blocks.push(block);
  const fragments = blocks.flatMap((item) => {
    if (bytes(item) <= budget) return [item];
    const lines: string[] = []; let value = '';
    for (const line of item.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      if (bytes(line) > budget) { if (value) { lines.push(value); value = ''; } lines.push(...bytePieces(line, budget)); }
      else if (bytes(value + line) > budget) { lines.push(value); value = line; } else value += line;
    }
    if (value) lines.push(value); return lines;
  });
  const chunks: string[] = []; let current = '';
  for (const item of fragments) { if (current && bytes(current + item) > budget) { chunks.push(current); current = ''; } current += item; }
  if (current) chunks.push(current); return chunks;
} };
