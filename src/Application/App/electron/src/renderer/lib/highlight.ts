// Search snippets come from the main process as escaped HTML whose only tags
// are <mark> and </mark>. Split them into plain-text segments (entities
// decoded) so they render as text, never as HTML.

export interface Segment {
  text: string;
  mark: boolean;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const value = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : whole;
    }
    return NAMED[code.toLowerCase()] ?? whole;
  });
}

export function highlightSegments(html: string): Segment[] {
  const segments: Segment[] = [];
  let mark = false;
  for (const part of String(html ?? '').split(/(<\/?mark>)/i)) {
    if (/^<mark>$/i.test(part)) {
      mark = true;
    } else if (/^<\/mark>$/i.test(part)) {
      mark = false;
    } else if (part) {
      segments.push({ text: decodeEntities(part), mark });
    }
  }
  return segments;
}
