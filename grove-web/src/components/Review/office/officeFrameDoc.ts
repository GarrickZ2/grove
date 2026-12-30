export type OfficeKind = 'docx' | 'pptx';

const STYLES = `
html, body { margin: 0; background: transparent; }
body { box-sizing: border-box; padding: 16px; font-family: system-ui, sans-serif; }
.docx-wrapper { padding: 0 !important; background: transparent !important; }
.docx-wrapper > section.docx { margin-bottom: 16px !important; box-shadow: 0 2px 8px rgba(0, 0, 0, .15) !important; }
`;

/**
 * The page a document is rendered in. It has an opaque origin, runs only the
 * script given here, and loads nothing from the network, so whatever a
 * document holds reaches neither Grove nor a server.
 */
export function buildOfficeFrameDoc(script: string, nonce: string): string {
  const policy = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data: blob:',
  ].join('; ');
  // In a string or a regular expression "\/" is "/" and "\x3c" is "<", so the
  // script means the same and can't close or comment out its own element.
  const inline = script.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '\\x3c!--');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">`
    + `<base target="_blank"><style>${STYLES}</style></head>`
    + `<body><div id="document"></div><script nonce="${nonce}">${inline}</script></body></html>`;
}

/** Each library is read only when a file of its kind is opened. */
export async function loadOfficeFrameDoc(kind: OfficeKind): Promise<string> {
  const { default: script } = await (kind === 'docx' ? import('./docxFrame.ts?frame') : import('./pptxFrame.ts?frame'));
  return buildOfficeFrameDoc(script, crypto.getRandomValues(new Uint32Array(4)).join(''));
}
