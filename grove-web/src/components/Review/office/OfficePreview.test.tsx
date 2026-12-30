import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../../api/client';
import { getPreviewRenderer } from '../previewRenderers';
import { buildOfficeFrameDoc } from './officeFrameDoc';
import { OFFICE_FRAME_MESSAGE } from './officeFrameMessages';
import { OfficePreview } from './OfficePreview';

vi.mock('./docxFrame.ts?frame', () => ({ default: '/* docx */' }));
vi.mock('./pptxFrame.ts?frame', () => ({ default: '/* pptx */' }));

describe('Office preview', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const show = async (kind: 'docx' | 'pptx' = 'docx') => {
    await act(async () => root.render(<OfficePreview kind={kind} downloadUrl="/api/v1/file" fallback={<p>File info</p>} />));
    await vi.waitFor(() => expect(host.querySelector('iframe, p')).not.toBeNull());
  };
  const reply = (state: string, source: Window | null = host.querySelector('iframe')!.contentWindow) =>
    act(async () => window.dispatchEvent(new MessageEvent('message', { source, data: { type: OFFICE_FRAME_MESSAGE, state } })));

  it('takes docx and pptx, in Changes too, and leaves the old formats as file info', () => {
    for (const mode of ['full', 'diff'] as const) {
      expect(getPreviewRenderer('a/Report.DOCX', mode)?.id).toBe('docx');
      expect(getPreviewRenderer('deck.pptx', mode)?.id).toBe('pptx');
    }
    expect(getPreviewRenderer('old.doc', 'full')?.id).toBe('file-info');
    expect(getPreviewRenderer('old.ppt', 'full')?.id).toBe('file-info');
  });

  it('hands the file to the sandboxed frame once it is ready', async () => {
    const file = new ArrayBuffer(4);
    vi.spyOn(apiClient, 'getBlob').mockResolvedValue({ size: 4, arrayBuffer: async () => file } as Blob);
    await show('pptx');
    const frame = host.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame.srcdoc).toContain('/* pptx */');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});

    await reply('ready', window);
    expect(post).not.toHaveBeenCalled();
    await reply('ready');
    expect(post).toHaveBeenCalledWith(file, '*');
    expect(host.querySelector('[aria-label="Loading document"]')).not.toBeNull();
    await reply('rendered');
    expect(host.querySelector('[aria-label="Loading document"]')).toBeNull();
  });

  it('shows the file info when the file is unreadable, too large or missing', async () => {
    const getBlob = vi.spyOn(apiClient, 'getBlob').mockResolvedValue({ size: 4, arrayBuffer: async () => new ArrayBuffer(4) } as Blob);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show();
    await reply('failed');
    expect(host.textContent).toBe('File info');

    getBlob.mockResolvedValue({ size: 101 * 1024 * 1024 } as Blob);
    await show('pptx');
    expect(host.textContent).toBe('File info');

    getBlob.mockRejectedValue(new Error('File not found'));
    await show('docx');
    expect(host.textContent).toBe('File info');
  });

  it('lets only its own script run and loads nothing from the network', () => {
    const doc = buildOfficeFrameDoc('const a = "</script><!--";', '42');
    expect(doc).toContain("default-src 'none'; script-src 'nonce-42'");
    expect(doc).not.toMatch(/https?:/);
    expect(doc.match(/<\/script>/g)).toHaveLength(1);
    expect(doc).toContain('const a = "<\\/script>\\x3c!--";');
  });
});
