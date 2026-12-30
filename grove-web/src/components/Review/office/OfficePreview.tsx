import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { apiClient } from '../../../api/client';
import { loadOfficeFrameDoc, type OfficeKind } from './officeFrameDoc';
import { OFFICE_FRAME_MESSAGE, type OfficeFrameReply } from './officeFrameMessages';

const MAX_FILE_SIZE = 100 * 1024 * 1024;

interface OfficePreviewProps {
  kind: OfficeKind;
  downloadUrl: string;
  /** Shown when the file can't be read as a document. */
  fallback: ReactNode;
}

/** A Word document or a PowerPoint deck, rendered in a frame of its own. */
export function OfficePreview(props: OfficePreviewProps) {
  return <OfficeFrame key={`${props.kind} ${props.downloadUrl}`} {...props} />;
}

function OfficeFrame({ kind, downloadUrl, fallback }: OfficePreviewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [source, setSource] = useState<{ doc: string; file: ArrayBuffer } | null>(null);
  const [state, setState] = useState<'loading' | 'rendered' | 'failed'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const [doc, blob] = await Promise.all([loadOfficeFrameDoc(kind), apiClient.getBlob(downloadUrl, controller.signal)]);
        if (blob.size > MAX_FILE_SIZE) throw new Error('File is too large to preview');
        const file = await blob.arrayBuffer();
        if (!controller.signal.aborted) setSource({ doc, file });
      } catch (cause) {
        if (controller.signal.aborted) return;
        console.error('[OfficePreview]', cause);
        setState('failed');
      }
    })();
    return () => controller.abort();
  }, [kind, downloadUrl]);

  // Before the frame can run: it says it is ready once, and a listener added
  // after the paint can miss that.
  useLayoutEffect(() => {
    if (!source) return;
    const onMessage = (event: MessageEvent<OfficeFrameReply>) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target || event.data?.type !== OFFICE_FRAME_MESSAGE) return;
      // The frame's origin is opaque, so there is none to name. The file is
      // copied, not transferred: a frame that is moved loads and asks again.
      if (event.data.state === 'ready') target.postMessage(source.file, '*');
      else setState(event.data.state);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [source]);

  if (state === 'failed') return fallback;
  return (
    <div className="relative h-full w-full" style={{ background: 'var(--color-bg-secondary)' }}>
      {source && (
        <iframe
          ref={frame}
          srcDoc={source.doc}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          title="Document preview"
          className="block h-full w-full border-0"
          // A frame is see-through only while its color scheme is the page's.
          style={{ colorScheme: 'normal' }}
        />
      )}
      {state === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center" style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text-muted)' }}>
          <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading document" />
        </div>
      )}
    </div>
  );
}
