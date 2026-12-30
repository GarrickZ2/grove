/**
 * Office draws bullets with letters of Symbol and Wingdings, fonts most
 * devices lack. These are the ones used as bullets, as ordinary characters.
 */
const SYMBOLS: Record<string, Record<number, string>> = {
  symbol: { 0xb7: '•', 0xa8: '♦', 0xae: '→', 0xde: '⇒', 0x2d: '−' },
  wingdings: {
    0x6c: '●', 0x6e: '■', 0x6f: '□', 0x71: '❑', 0x72: '❒', 0x74: '⧫', 0x75: '◆', 0x76: '❖', 0x77: '⬥',
    0x9f: '•', 0xa7: '▪', 0xa8: '◻', 0xd8: '➢', 0xe0: '→', 0xe8: '➔', 0xf0: '⇨', 0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑',
  },
};

/** The text as ordinary characters, or null when it has one not known here. */
export function plainSymbols(fontFamily: string | undefined, text: string): string | null {
  const font = fontFamily?.split(',')[0].replace(/["']/g, '').trim().toLowerCase();
  const symbols = font ? SYMBOLS[font] : undefined;
  if (!symbols || !text) return null;
  let plain = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    // Word stores them in a private range, at the letter's code + F000.
    const symbol = /\s/.test(char) ? char : symbols[code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code];
    if (!symbol) return null;
    plain += symbol;
  }
  return plain;
}
