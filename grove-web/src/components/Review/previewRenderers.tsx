/* eslint-disable react-refresh/only-export-components */
import { FileInfoPreview } from "../ui/FileInfoPreview";
import { MediaPreview } from "../ui/MediaPreview";
import { fileInfoCategory, looksBinary } from "../ui/filePreviewPolicy";
import { lazy, Suspense, useEffect, useRef, useMemo, useState, useId, type ReactNode, type ComponentProps } from 'react';
import { MarkdownRenderer, MermaidBlock, D2Block } from '../ui/MarkdownRenderer';
import anchorSource from '../../utils/commentAnchor.js?raw';
import { PreviewCommentHost, type MarkdownCommentConfig, type MarkdownCommentMarker } from './PreviewCommentHost';
import { highlightCode as highlightLocal, detectLanguage as detectLanguageLocal } from './syntaxHighlight';
import type { DataTable } from './dataTableParsers';
import type { FileLocation } from '../ui/fileLocation';
import { useAuthenticatedFileUrl } from '../../hooks/useAuthenticatedFileUrl';
import { splitFrontmatter } from './frontmatter';
import { MarkdownFrontmatter } from './MarkdownFrontmatter';
import { injectHtmlFileNavigation, HTML_FILE_NAVIGATION_MESSAGE } from './htmlFileNavigation';

// AG Grid Community + papaparse together weigh ~300 kB gzipped. The data-table
// preview only renders when the user opens a .csv / .tsv / .jsonl artifact, so
// lazy-load both the component and the parsers to keep them out of main.
const DataTablePreview = lazy(() =>
  import('./DataTablePreview').then((m) => ({ default: m.DataTablePreview })),
);

// SheetJS (xlsx) + the tab-switcher component — only loaded when an .xlsx /
// .xlsm / .xls / .xlsb / .ods file is opened.
const XlsxWorkbook = lazy(() =>
  import('./XlsxWorkbook').then((m) => ({ default: m.XlsxWorkbook })),
);

// docx-preview and pptx-renderer (with ECharts) — each only loaded when a file
// of its kind is opened.
const OfficePreview = lazy(() =>
  import('./office/OfficePreview').then((m) => ({ default: m.OfficePreview })),
);

type TableKind = 'csv' | 'tsv' | 'jsonl';

async function parseTable(content: string, kind: TableKind): Promise<DataTable> {
  const m = await import('./dataTableParsers');
  return kind === 'csv' ? m.parseCSV(content) : kind === 'tsv' ? m.parseTSV(content) : m.parseJSONL(content);
}

function withCommentHost(
  node: ReactNode,
  previewComment: RenderFullProps['previewComment'] | undefined,
  fill = false,
): ReactNode {
  if (!previewComment) return node;
  return <PreviewCommentHost previewComment={previewComment} fill={fill}>{node}</PreviewCommentHost>;
}

// ============================================================================
// Preview Renderer Registry
// ============================================================================

export type PreviewCommentMarker = MarkdownCommentMarker;

export interface RenderFullProps {
  content: string;
  fileName?: string;
  /** Download URL for the source file. Set when `contentType` is `'url'` or
   *  `'binary'`; the renderer can fetch it for anything that needs the raw
   *  bytes (the xlsx, docx and pptx renderers do this). */
  downloadUrl?: string;
  onImageClick?: (url: string) => void;
  onSvgClick?: (svg: string) => void;
  previewComment?: MarkdownCommentConfig;
  /** Scopes `sketch://<uuid>` references in markdown to a specific Studio
   *  task. When provided, the markdown renderer swaps such references for an
   *  inline image of the sketch's PNG render (lightbox on click; falls back
   *  to plain text if the render is missing). */
  sketchContext?: { projectId: string; taskId: string };
  /** Storage namespace and path of the file currently being previewed. */
  location?: FileLocation;
  /** File-relative HTML links are opened by the owning preview. */
  onNavigateFile?: (reference: string) => void;
  htmlFragment?: string;
  /** Actions and facts for files that have nothing to render. */
  fileSize?: number;
  onDownload?: () => void;
  onOpenFile?: () => void;
}

export interface PreviewRenderer {
  /** Unique identifier */
  id: string;
  /** Human-readable label for tooltip */
  label: string;
  /** Test whether this renderer handles the given file path */
  match: (path: string) => boolean;
  /**
   * 'url'    — `content` is a file URL the renderer loads through the signed
   *            API before handing the bytes to <img>/<iframe>.
   * 'text'   — `content` is the fetched file text and is safe to render.
   * 'binary' — `downloadUrl` is the raw file URL; the renderer fetches +
   *            parses it itself (e.g. .xlsx via SheetJS).
   */
  contentType: 'url' | 'text' | 'binary';
  /** Whether the renderer owns a bounded viewport or grows like a document. */
  layout: 'fill' | 'document';
  /**
   * Render full-file preview content.
   * `content` is either a URL or file text depending on `contentType`.
   * For `binary`, the renderer fetches `downloadUrl` itself.
   * Optional `onImageClick` / `onSvgClick` callbacks enable lightbox support.
   */
  renderFull: (props: RenderFullProps) => React.ReactNode;
  /**
   * Whether this renderer supports diff-mode segment preview.
   * If false, the preview drawer will use `renderFull` with reconstructed content.
   */
  supportsDiffSegments: boolean;
  /**
   * Whether the preview supports element-level comments. Defaults to true.
   * Cross-origin iframes (e.g. the browser PDF viewer) can't be introspected
   * so they opt out explicitly.
   */
  supportsComments?: boolean;
}

// ============================================================================
// Built-in Renderers
// ============================================================================

const markdownRenderer: PreviewRenderer = {
  id: 'markdown',
  label: 'Preview markdown',
  match: (path) => /\.(md|markdown)$/i.test(path),
  contentType: 'text',
  layout: 'document',
  renderFull: ({ content, onImageClick, onSvgClick, previewComment, sketchContext, location }) => (
    <MarkdownDocument
      content={content}
      renderMode="document"
      onImageClick={onImageClick}
      onMermaidClick={onSvgClick}
      onD2Click={onSvgClick}
      enableHeadingIds
      sketchContext={sketchContext}
      sketchRenderMode="image"
      location={location}
      comments={previewComment}
    />
  ),
  supportsDiffSegments: true,
};

/** A Markdown file as a document: its frontmatter (SKILL.md, memory, MDC
 *  rules) as properties, then the body. */
function MarkdownDocument({ content, ...rest }: ComponentProps<typeof MarkdownRenderer>) {
  const split = useMemo(() => splitFrontmatter(content), [content]);
  if (!split) return <MarkdownRenderer content={content} {...rest} />;
  return (
    <>
      <MarkdownFrontmatter entries={split.entries} />
      <MarkdownRenderer content={split.body} {...rest} />
    </>
  );
}

const mermaidRenderer: PreviewRenderer = {
  id: 'mermaid',
  label: 'Preview diagram',
  match: (path) => /\.(mmd|mermaid)$/i.test(path),
  contentType: 'text',
  layout: 'document',
  renderFull: ({ content, onSvgClick, previewComment }) => withCommentHost(
    <MermaidBlock code={content} onPreviewClick={onSvgClick} />,
    previewComment,
  ),
  supportsDiffSegments: false,
};

const svgRenderer: PreviewRenderer = {
  id: 'svg',
  label: 'Preview SVG',
  match: (path) => /\.svg$/i.test(path),
  contentType: 'text',
  layout: 'document',
  renderFull: ({ content, onSvgClick, previewComment }) => withCommentHost(
    <div
      className={`flex items-center justify-center p-4 [&_svg]:max-w-full [&_svg]:max-h-[70vh]${onSvgClick ? " cursor-pointer hover:opacity-80 transition-opacity" : ""}`}
      dangerouslySetInnerHTML={{ __html: content }}
      onClick={onSvgClick ? () => {
        const responsive = content
          .replace(/\s*width="[^"]*"/, ' width="100%"')
          .replace(/\s*height="[^"]*"/, ' height="100%"')
          .replace(/(<svg[^>]*?)(?=\s*>)/, '$1 style="max-width:90vw;max-height:85vh;width:auto;height:auto;" preserveAspectRatio="xMidYMid meet"');
        onSvgClick(responsive);
      } : undefined}
    />,
    previewComment,
  ),
  supportsDiffSegments: false,
};

const imageRenderer: PreviewRenderer = {
  id: 'image',
  label: 'Preview image',
  match: (path) => /\.(png|jpe?g|webp|gif|bmp|ico)$/i.test(path),
  contentType: 'url',
  layout: 'fill',
  renderFull: ({ content, onImageClick, previewComment }) => withCommentHost(
    <AuthenticatedImagePreview path={content} onImageClick={onImageClick} />,
    previewComment,
    true,
  ),
  supportsDiffSegments: false,
};

function AuthenticatedImagePreview({ path, onImageClick }: { path: string; onImageClick?: (url: string) => void }) {
  const { url, error } = useAuthenticatedFileUrl(path);
  return (
    <div
      className={`flex items-center justify-center h-full p-6${onImageClick ? " cursor-pointer" : ""}`}
      style={{ background: "var(--color-bg-secondary)" }}
      onClick={url && onImageClick ? () => onImageClick(url) : undefined}
    >
      {url && <img
        src={url}
        alt=""
        className={`max-w-full max-h-[70vh] object-contain rounded-lg shadow-md${onImageClick ? " hover:opacity-80 transition-opacity" : ""}`}
        onError={(e) => {
          (e.target as HTMLImageElement).style.display = 'none';
          (e.target as HTMLImageElement).nextElementSibling?.classList.remove('hidden');
        }}
      />}
      <div className={error ? 'text-sm' : 'hidden text-sm'} style={{ color: "var(--color-text-muted)" }}>Failed to load image</div>
    </div>
  );
}

// ============================================================================
// Tabular Renderers (CSV / TSV / JSONL) — share DataTablePreview (AG Grid)
// ============================================================================

const htmlRenderer: PreviewRenderer = {
  id: 'html',
  label: 'Preview HTML',
  match: (path) => /\.(html?|htm)$/i.test(path),
  contentType: 'text',
  layout: 'fill',
  renderFull: ({ content, previewComment, onNavigateFile, htmlFragment }) => (
    <HtmlPreviewFrame content={content} previewComment={previewComment} onNavigateFile={onNavigateFile} fragment={htmlFragment} />
  ),
  supportsDiffSegments: false,
};

function LazyDataTable({ data, kind }: { data: DataTable | null; kind: TableKind }) {
  if (!data) {
    return (
      <div className="flex items-center justify-center h-full text-sm" style={{ color: 'var(--color-text-muted)' }}>
        Parsing {kind.toUpperCase()}…
      </div>
    );
  }
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center h-full text-sm" style={{ color: 'var(--color-text-muted)' }}>
        Loading table renderer…
      </div>
    }>
      <DataTablePreview {...data} />
    </Suspense>
  );
}

function LazyTable({ content, kind }: { content: string; kind: TableKind }) {
  const [data, setData] = useState<DataTable | null>(null);
  useEffect(() => {
    let cancelled = false;
    parseTable(content, kind).then((d) => {
      if (!cancelled) setData(d);
    });
    return () => {
      cancelled = true;
    };
  }, [content, kind]);
  return <LazyDataTable data={data} kind={kind} />;
}

// Block-level comments on a virtualized AG Grid aren't meaningful — the
// user can't anchor a comment to a row that isn't currently rendered, and
// the comment-mode crosshair ends up over the loading spinner for xlsx.
// Disable the comment toolbar for all four tabular renderers; column-level
// filtering + the existing text renderer's comment mode cover the same
// use case more reliably.
const TABLE_RENDERER_FLAGS = { supportsDiffSegments: false, supportsComments: false } as const;

const csvRenderer: PreviewRenderer = {
  id: 'csv',
  label: 'Preview CSV',
  match: (path) => /\.csv$/i.test(path),
  contentType: 'text',
  layout: 'fill',
  renderFull: ({ content, previewComment }) => withCommentHost(
    <LazyTable content={content} kind="csv" />,
    previewComment,
  ),
  ...TABLE_RENDERER_FLAGS,
};

const tsvRenderer: PreviewRenderer = {
  id: 'tsv',
  label: 'Preview TSV',
  match: (path) => /\.tsv$/i.test(path),
  contentType: 'text',
  layout: 'fill',
  renderFull: ({ content, previewComment }) => withCommentHost(
    <LazyTable content={content} kind="tsv" />,
    previewComment,
  ),
  ...TABLE_RENDERER_FLAGS,
};

const jsonlRenderer: PreviewRenderer = {
  id: 'jsonl',
  label: 'Preview JSONL',
  match: (path) => /\.jsonl$/i.test(path),
  contentType: 'text',
  layout: 'fill',
  renderFull: ({ content, previewComment }) => withCommentHost(
    <LazyTable content={content} kind="jsonl" />,
    previewComment,
  ),
  ...TABLE_RENDERER_FLAGS,
};

// ============================================================================
// XLSX Renderer (binary; fetches + parses with SheetJS, multi-sheet tab UI)
// ============================================================================

const xlsxRenderer: PreviewRenderer = {
  id: 'xlsx',
  label: 'Preview Excel',
  match: (path) => /\.(xlsx|xlsm|xlsb|xls|ods)$/i.test(path),
  contentType: 'binary',
  layout: 'fill',
  renderFull: ({ downloadUrl, previewComment }) => {
    const node = downloadUrl ? (
      <Suspense fallback={
        <div className="h-full w-full flex items-center justify-center text-sm"
          style={{ color: 'var(--color-text-muted)' }}>
          Loading workbook…
        </div>
      }>
        <XlsxWorkbook downloadUrl={downloadUrl} />
      </Suspense>
    ) : (
      <div className="h-full w-full flex items-center justify-center text-sm"
        style={{ color: 'var(--color-text-muted)' }}>
        No download URL available
      </div>
    );
    return withCommentHost(node, previewComment);
  },
  supportsDiffSegments: false,
  supportsComments: false,
};

// ============================================================================
// PDF Renderer
// ============================================================================

const pdfRenderer: PreviewRenderer = {
  id: 'pdf',
  label: 'Preview PDF',
  match: (path) => /\.pdf$/i.test(path),
  contentType: 'url',
  layout: 'fill',
  renderFull: ({ content }) => <AuthenticatedPdfPreview path={content} />,
  supportsDiffSegments: false,
  supportsComments: false,
};

function AuthenticatedPdfPreview({ path }: { path: string }) {
  const { url, error } = useAuthenticatedFileUrl(path);
  if (error) return <div className="flex items-center justify-center h-full text-sm">Failed to load PDF</div>;
  return url ? (
    <iframe
      src={url}
      className="w-full h-full border-0"
      title="PDF preview"
    />
  ) : null;
}

function resolveThemeHighlight(): string {
  if (typeof window === 'undefined') return '#f59e0b';
  const v = getComputedStyle(document.documentElement).getPropertyValue('--color-highlight').trim();
  return v || '#f59e0b';
}

function postPreviewCommentTheme(
  frame: HTMLIFrameElement | null,
  previewId: string | undefined,
) {
  if (!frame?.contentWindow || !previewId) return;
  frame.contentWindow.postMessage({
    type: 'grove-preview-comment:theme',
    previewId,
    highlight: resolveThemeHighlight(),
  }, '*');
}

function postPreviewCommentMode(
  frame: HTMLIFrameElement | null,
  previewId: string | undefined,
  enabled: boolean | undefined,
) {
  if (!frame?.contentWindow || !previewId) return;
  frame.contentWindow.postMessage({
    type: enabled ? 'grove-preview-comment:start' : 'grove-preview-comment:stop',
    previewId,
  }, '*');
}

function postPreviewCommentMarkers(
  frame: HTMLIFrameElement | null,
  previewId: string | undefined,
  markers: PreviewCommentMarker[] | undefined,
) {
  if (!frame?.contentWindow || !previewId) return;
  frame.contentWindow.postMessage({
    type: 'grove-preview-comment:markers',
    previewId,
    markers: markers ?? [],
  }, '*');
}

function syncPreviewCommentState(
  frame: HTMLIFrameElement | null,
  previewComment?: RenderFullProps["previewComment"],
) {
  if (!previewComment) return;
  postPreviewCommentTheme(frame, previewComment.previewId);
  postPreviewCommentMode(frame, previewComment.previewId, previewComment.enabled);
  postPreviewCommentMarkers(frame, previewComment.previewId, previewComment.markers);
}

function HtmlPreviewFrame({
  content,
  previewComment,
  onNavigateFile,
  fragment,
}: {
  content: string;
  previewComment?: RenderFullProps["previewComment"];
  onNavigateFile?: RenderFullProps['onNavigateFile'];
  fragment?: string;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frameId = useId();
  const [reportedHeight, setReportedHeight] = useState<{ content: string; height: number } | null>(null);
  const fittedHeight = reportedHeight?.content === content ? reportedHeight.height : undefined;
  // srcDoc only depends on content + stable previewId — never on `enabled` or
  // markers. Toggling comment mode / editing markers must not remount iframe.
  const previewSrcDoc = previewComment
    ? buildHtmlPreviewSrcdoc(content, previewComment.previewId)
    : injectPreviewBase(content);
  const srcDoc = injectHtmlFileNavigation(
    injectHtmlPreviewFitBridge(previewSrcDoc, frameId), frameId, Boolean(onNavigateFile), fragment,
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const source = frameRef.current?.contentWindow;
      if (!source || event.source !== source) return;
      const data = event.data;
      if (data?.type === HTML_FILE_NAVIGATION_MESSAGE && data.frameId === frameId && typeof data.reference === 'string') {
        onNavigateFile?.(data.reference);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameId, onNavigateFile]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== frameRef.current?.contentWindow || !event.data || typeof event.data !== 'object') return;
      const data = event.data as { type?: string; frameId?: string; height?: unknown };
      if (data.type !== HTML_PREVIEW_FIT_MESSAGE || data.frameId !== frameId || typeof data.height !== 'number') return;
      if (Number.isFinite(data.height) && data.height > 0) setReportedHeight({ content, height: data.height });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [content, frameId]);

  useEffect(() => {
    postPreviewCommentTheme(frameRef.current, previewComment?.previewId);
    postPreviewCommentMode(frameRef.current, previewComment?.previewId, previewComment?.enabled);
  }, [previewComment?.enabled, previewComment?.previewId]);

  useEffect(() => {
    postPreviewCommentMarkers(frameRef.current, previewComment?.previewId, previewComment?.markers);
  }, [previewComment?.markers, previewComment?.previewId]);

  return (
    <iframe
      ref={frameRef}
      srcDoc={srcDoc}
      sandbox={PREVIEW_IFRAME_SANDBOX}
      className="w-full shrink-0 border-0 min-h-[200px]"
      style={{ height: fittedHeight ? `${fittedHeight}px` : '100%' }}
      title="HTML Preview"
      onLoad={() => syncPreviewCommentState(frameRef.current, previewComment)}
    />
  );
}

const HTML_PREVIEW_FIT_MESSAGE = 'grove:html-preview-fit';

function injectHtmlPreviewFitBridge(html: string, frameId: string): string {
  // HTML assets often use a fixed-size canvas. Fit that canvas to the preview
  // width and report its scaled height so the surrounding Review pane owns the
  // vertical scrollbar instead of clipping the lower part of the document.
  const bridge = [
    '<script>',
    '(function(){',
    `var frameId=${JSON.stringify(frameId)};`,
    `var type=${JSON.stringify(HTML_PREVIEW_FIT_MESSAGE)};`,
    // `zoom` is the reader's own pinch on a touch screen (1 = fitted).
    'var zoom=1;',
    'function fit(){',
    'var root=document.documentElement,body=document.body;if(!body||!window.innerWidth)return;',
    "body.style.transform='';root.style.height='';",
    'var width=Math.max(root.scrollWidth,body.scrollWidth,root.offsetWidth,body.offsetWidth);',
    'var height=Math.max(root.scrollHeight,body.scrollHeight,root.offsetHeight,body.offsetHeight);',
    'if(!width||!height)return;',
    'var scale=Math.min(1,window.innerWidth/width)*zoom;',
    "body.style.transformOrigin='top left';body.style.transform='scale('+scale+')';",
    "var fittedHeight=Math.ceil(height*scale);root.style.overflowY='hidden';root.style.overflowX=zoom>1?'auto':'hidden';root.style.height=fittedHeight+'px';",
    "window.parent.postMessage({type:type,frameId:frameId,height:fittedHeight},'*');",
    '}',
    // Two fingers zoom the page in place, keeping the point between them still sideways.
    'var pinch=null;',
    'function span(t){return Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY)||1;}',
    "document.addEventListener('touchstart',function(e){if(e.touches.length===2){pinch={d:span(e.touches),k:zoom,x:(e.touches[0].clientX+e.touches[1].clientX)/2};e.preventDefault();}},{passive:false,capture:true});",
    "document.addEventListener('touchmove',function(e){if(!pinch||e.touches.length<2)return;e.preventDefault();var root=document.documentElement;var before=zoom;zoom=Math.min(4,Math.max(1,pinch.k*span(e.touches)/pinch.d));if(zoom===before)return;var left=(root.scrollLeft+pinch.x)*zoom/before-pinch.x;fit();root.scrollLeft=Math.max(0,left);},{passive:false,capture:true});",
    "document.addEventListener('touchend',function(e){if(e.touches.length<2)pinch=null;},true);",
    "window.addEventListener('load',function(){requestAnimationFrame(fit);});window.addEventListener('resize',fit);requestAnimationFrame(fit);",
    '})();',
    '</script>',
  ].join('');
  return /<\/body\s*>/i.test(html)
    ? html.replace(/<\/body\s*>/i, `${bridge}</body>`)
    : `${html}${bridge}`;
}

// The anchor code is a module for the app; the frame gets it as plain script.
const ANCHOR_SCRIPT = anchorSource.replace(/^export /gm, '');

function buildPreviewCommentBridge(previewId: string): string {
  const idJson = JSON.stringify(previewId);
  return [
    '<script>',
    '(function(){',
    'var previewId=' + idJson + ';',
    'var enabled=false;',
    'var overlay=null;',
    'var markerLayer=null;',
    'var markerList=[];',
    'var located=null;',
    'var themeColor="#f59e0b";',
    'function hexToRgb(h){h=String(h||"").trim();if(h.charAt(0)==="#")h=h.slice(1);if(h.length===3)h=h.split("").map(function(c){return c+c;}).join("");if(!/^[0-9a-fA-F]{6}$/.test(h))return null;return{r:parseInt(h.slice(0,2),16),g:parseInt(h.slice(2,4),16),b:parseInt(h.slice(4,6),16)};}',
    'function withAlpha(c,a){var rgb=hexToRgb(c);if(rgb)return "rgba("+rgb.r+","+rgb.g+","+rgb.b+","+a+")";return c;}',
    'function cssEscape(v){return (window.CSS&&CSS.escape)?CSS.escape(v):String(v).replace(/[^a-zA-Z0-9_-]/g,function(ch){return "\\0000"+ch.charCodeAt(0).toString(16)+" ";});}',
    'function hideOverlay(){if(overlay)overlay.style.display="none";}',
    'function ensureMarkerLayer(){if(markerLayer)return markerLayer;markerLayer=document.createElement("div");markerLayer.setAttribute("data-grove-preview-comment-overlay","true");markerLayer.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:2147483646;";document.documentElement.appendChild(markerLayer);return markerLayer;}',
    // Shared with the app: see utils/commentAnchor.js.
    ANCHOR_SCRIPT,
    'function headText(m){var l=m.locator||{};if(typeof l.blockText==="string")return l.blockText;return m.extraBlocks&&m.extraBlocks.length?undefined:l.text;}',
    'function resolveMarkerEls(m){if(!located)located={};var known=located[m.id];if(known)return known;var out=[];out.stale=false;var head=locateAnchor({selector:m.selector,xpath:m.xpath,text:headText(m)},document);if(head&&!head.guess){out.push(head.element);out.stale=head.changed;(Array.isArray(m.extraBlocks)?m.extraBlocks:[]).forEach(function(eb){var f=locateAnchor(eb,document);if(f&&!f.guess){out.push(f.element);if(f.changed)out.stale=true;}});}located[m.id]=out;return out;}',
    'function renderMarkers(){var layer=ensureMarkerLayer();layer.innerHTML="";markerList.forEach(function(m){var els=resolveMarkerEls(m);if(els.length===0)return;var rects=[];for(var i=0;i<els.length;i++){var rr=els[i].getBoundingClientRect();if(rr.width>0&&rr.height>0)rects.push(rr);}if(rects.length===0)return;var u=unionRect(rects);if(!u)return;var color=els.stale?"#8a8a8a":themeColor;var box=document.createElement("div");box.style.cssText="position:absolute;left:"+u.left+"px;top:"+u.top+"px;width:"+Math.max(0,u.width)+"px;height:"+Math.max(0,u.height)+"px;border:1.5px dashed "+withAlpha(color,.85)+";background:"+withAlpha(color,.08)+";box-shadow:0 0 0 1px rgba(255,255,255,.7);border-radius:3px;pointer-events:none;";layer.appendChild(box);var badge=document.createElement("div");badge.textContent=m.label;badge.title=els.stale?"Comment #"+m.label+": this part has changed since":"Click to edit or delete comment #"+m.label;badge.style.cssText="position:absolute;left:"+(u.left-6)+"px;top:"+(u.top-10)+"px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:"+color+";color:#fff;font:600 11px/18px -apple-system,BlinkMacSystemFont,\\"Segoe UI\\",Roboto,sans-serif;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.25);pointer-events:auto;cursor:pointer;transition:transform .12s;";badge.addEventListener("mouseenter",function(){badge.style.transform="scale(1.15)";});badge.addEventListener("mouseleave",function(){badge.style.transform="scale(1)";});badge.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();ev.stopImmediatePropagation();window.parent.postMessage({type:"grove-preview-comment:marker-click",previewId:previewId,markerId:m.id},"*");});layer.appendChild(badge);});}',
    'function pathSelector(el){if(!el||el.nodeType!==1)return "";if(el.id)return "#"+cssEscape(el.id);var parts=[];while(el&&el.nodeType===1&&el!==document.documentElement){var part=el.tagName.toLowerCase();var cls=Array.from(el.classList||[]).filter(Boolean).slice(0,2);if(cls.length)part+="."+cls.map(cssEscape).join(".");var parent=el.parentElement;if(parent){var same=Array.from(parent.children).filter(function(c){return c.tagName===el.tagName;});if(same.length>1)part+=":nth-of-type("+(same.indexOf(el)+1)+")";}parts.unshift(part);el=parent;if(parts.length>=6)break;}return parts.join(" > ");}',
    'function xPath(el){if(!el||el.nodeType!==1)return "";var segs=[];while(el&&el.nodeType===1){var i=1,sib=el.previousElementSibling;while(sib){if(sib.tagName===el.tagName)i++;sib=sib.previousElementSibling;}segs.unshift(el.tagName.toLowerCase()+"["+i+"]");el=el.parentElement;if(el===document)break;}return "/"+segs.join("/");}',
    'function clean(s,n){return String(s||"").replace(/\\s+/g," ").trim().slice(0,n);}',
    'function describe(el){var r=el.getBoundingClientRect();var cls=typeof el.className==="string"?el.className:(el.getAttribute("class")||"");return{type:"dom",selector:pathSelector(el),xpath:xPath(el),tagName:el.tagName.toLowerCase(),id:el.id||undefined,className:clean(cls,160)||undefined,role:el.getAttribute("role")||undefined,text:clean(el.innerText||el.textContent||"",300),html:clean(el.outerHTML||"",300),rect:{x:r.x,y:r.y,width:r.width,height:r.height}};}',
    'function pickBlock(el){if(!el)return null;if(el.nodeType!==1){el=el.parentElement;if(!el)return null;}if(el.closest&&el.closest("[data-grove-preview-comment-overlay]"))return null;var cur=el;while(cur&&cur.nodeType===1&&cur!==document.body&&cur!==document.documentElement){var tag=cur.tagName&&cur.tagName.toLowerCase();if(["section","article","main","header","footer","nav","aside","form","table","tr","li","button","a","img","svg","canvas"].indexOf(tag)>=0)return cur;if(/^h[1-6]$/.test(tag)||tag==="p")return cur;var rect=cur.getBoundingClientRect();if(tag==="div"&&rect.width>=24&&rect.height>=16)return cur;if(rect.width>=24&&rect.height>=16){for(var ci=0;ci<cur.childNodes.length;ci++){var cn=cur.childNodes[ci];if(cn.nodeType===Node.TEXT_NODE&&(cn.textContent||"").trim()){return cur;}}}cur=cur.parentElement;}return el;}',
    'function isBlockCandidate(el){var tag=el.tagName&&el.tagName.toLowerCase();if(["section","article","main","header","footer","nav","aside","form","table","tr","li","button","a","img","svg","canvas"].indexOf(tag)>=0)return true;if(/^h[1-6]$/.test(tag)||tag==="p")return true;var r=el.getBoundingClientRect();if(r.width<24||r.height<16)return false;if(tag==="div")return true;for(var i=0;i<el.childNodes.length;i++){var c=el.childNodes[i];if(c.nodeType===Node.TEXT_NODE&&(c.textContent||"").trim())return true;}return false;}',
    'var BLOCKS_BETWEEN_CAP=200;',
    'function blocksBetween(start,end){if(start===end)return [start];var first=start,last=end;if(start.compareDocumentPosition(end)&Node.DOCUMENT_POSITION_PRECEDING){first=end;last=start;}var result=[first];var prev=first;var w=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_ELEMENT);w.currentNode=first;var n=w.nextNode();var steps=0;while(n){if(++steps>BLOCKS_BETWEEN_CAP*8)return [first,last];if(n===last)break;if(!prev.contains(n)&&isBlockCandidate(n)){result.push(n);prev=n;if(result.length>=BLOCKS_BETWEEN_CAP)return [first,last];}n=w.nextNode();}if(result[result.length-1]!==last)result.push(last);return result;}',
    'function describeMulti(blocks){var head=blocks[0];var r=head.getBoundingClientRect();var cls=typeof head.className==="string"?head.className:(head.getAttribute("class")||"");var extras=[];var fullText=clean((head.innerText||head.textContent||""),300);for(var i=1;i<blocks.length;i++){extras.push({selector:pathSelector(blocks[i]),xpath:xPath(blocks[i]),text:clean(blocks[i].innerText||blocks[i].textContent||"",300)});var t=clean((blocks[i].innerText||blocks[i].textContent||""),300);if(t)fullText+="\\n"+t;}return{type:"dom",selector:pathSelector(head),xpath:xPath(head),tagName:head.tagName.toLowerCase(),id:head.id||undefined,className:clean(cls,160)||undefined,role:head.getAttribute("role")||undefined,text:clean(fullText,600),html:"[multi blocks="+blocks.length+" first="+head.tagName.toLowerCase()+"]\\n"+clean(head.outerHTML||"",200),rect:{x:r.x,y:r.y,width:r.width,height:r.height},extraBlocks:extras.length>0?extras:undefined,blockText:clean(head.innerText||head.textContent||"",300)};}',
    'function ensureHoverLayer(){if(overlay)return overlay;overlay=document.createElement("div");overlay.setAttribute("data-grove-preview-comment-overlay","true");overlay.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:none;";document.documentElement.appendChild(overlay);return overlay;}',
    'function unionRect(rects){if(rects.length===0)return null;var l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;for(var i=0;i<rects.length;i++){var rc=rects[i];if(rc.left<l)l=rc.left;if(rc.top<t)t=rc.top;if(rc.right>r)r=rc.right;if(rc.bottom>b)b=rc.bottom;}return {left:l,top:t,right:r,bottom:b,width:r-l,height:b-t};}',
    'function drawBlocks(blocks){var layer=ensureHoverLayer();layer.innerHTML="";var rects=[];for(var i=0;i<blocks.length;i++)rects.push(blocks[i].getBoundingClientRect());var u=unionRect(rects);if(!u){layer.style.display="none";return;}var box=document.createElement("div");box.style.cssText="position:absolute;left:"+u.left+"px;top:"+u.top+"px;width:"+Math.max(0,u.width)+"px;height:"+Math.max(0,u.height)+"px;border:2px solid "+themeColor+";background:"+withAlpha(themeColor,.12)+";box-shadow:0 0 0 1px rgba(255,255,255,.85),0 0 0 4px "+withAlpha(themeColor,.18)+";pointer-events:none;";layer.appendChild(box);layer.style.display="block";}',
    'var startBlock=null;var lastBlocks=[];',
    'function resetDrag(){startBlock=null;lastBlocks=[];}',
    'function onDown(e){if(!enabled)return;var el=pickBlock(e.target);if(!el)return;e.preventDefault();try{window.getSelection().removeAllRanges();}catch(_){}startBlock=el;lastBlocks=[el];drawBlocks(lastBlocks);}',
    'function onMove(e){if(!enabled)return;if(startBlock&&e.buttons===0){resetDrag();}var el=pickBlock(e.target);if(!el){if(!startBlock)hideOverlay();return;}if(startBlock){lastBlocks=blocksBetween(startBlock,el);drawBlocks(lastBlocks);}else{lastBlocks=[el];drawBlocks(lastBlocks);}}',
    'function onUp(e){if(!enabled){resetDrag();return;}var hit=pickBlock(e.target);if(!hit){resetDrag();hideOverlay();return;}var blocks=lastBlocks&&lastBlocks.length>0?lastBlocks:[hit];resetDrag();e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();try{window.getSelection().removeAllRanges();}catch(_){}var payload=blocks.length===1?describe(blocks[0]):describeMulti(blocks);window.parent.postMessage({type:"grove-preview-comment:selected",previewId:previewId,payload:payload},"*");hideOverlay();}',
    'function onLeave(e){if(e&&e.buttons===0){resetDrag();hideOverlay();}else if(!startBlock){hideOverlay();}}',
    'function key(e){if(e.key==="Escape"&&enabled){e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();enabled=false;hideOverlay();resetDrag();document.documentElement.style.cursor="";window.parent.postMessage({type:"grove-preview-comment:cancel",previewId:previewId},"*");}}',
    'document.addEventListener("mousedown",onDown,true);document.addEventListener("mousemove",onMove,true);document.addEventListener("mouseup",onUp,true);document.addEventListener("mouseleave",onLeave,true);document.addEventListener("keydown",key,true);window.addEventListener("blur",function(){if(startBlock){resetDrag();hideOverlay();}});',
    'var rerenderScheduled=false;function scheduleRerender(){if(rerenderScheduled)return;rerenderScheduled=true;requestAnimationFrame(function(){rerenderScheduled=false;renderMarkers();});}',
    'window.addEventListener("resize",scheduleRerender);window.addEventListener("scroll",scheduleRerender,true);',
    'if(window.ResizeObserver){try{var ro=new ResizeObserver(scheduleRerender);ro.observe(document.documentElement);if(document.body)ro.observe(document.body);}catch(e){}}',
    'if(window.MutationObserver){try{var mo=new MutationObserver(function(records){for(var i=0;i<records.length;i++){var t=records[i].target;var ok=true;var node=t.nodeType===1?t:t.parentNode;while(node){if(node.nodeType===1&&node.getAttribute&&node.getAttribute("data-grove-preview-comment-overlay")==="true"){ok=false;break;}node=node.parentNode;}if(ok){located=null;scheduleRerender();return;}}});mo.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});}catch(e){}}',
    // ── Search support ──────────────────────────────────────────────────
    'var searchRanges=[];var searchMarks=[];var searchUseHL=(typeof CSS!=="undefined"&&"highlights" in CSS);',
    'function clearSearch(){if(searchUseHL){try{CSS.highlights.delete("grove-search");CSS.highlights.delete("grove-search-current");}catch(e){}}for(var i=0;i<searchMarks.length;i++){var m=searchMarks[i];var p=m.parentNode;if(!p)continue;while(m.firstChild)p.insertBefore(m.firstChild,m);p.removeChild(m);}searchRanges=[];searchMarks=[];}',
    'function ensureSearchStyle(){if(document.getElementById("grove-search-style"))return;var st=document.createElement("style");st.id="grove-search-style";st.textContent="::highlight(grove-search){background-color:rgba(245,158,11,.55);color:inherit;}::highlight(grove-search-current){background-color:rgba(245,158,11,.9);color:#1a1a1a;}mark[data-grove-search-mark]{background-color:rgba(245,158,11,.55);border-radius:2px;}mark[data-grove-search-mark][data-grove-search-mark-current=\\"true\\"]{background-color:rgba(245,158,11,.9);color:#1a1a1a;}";document.head.appendChild(st);}',
    'function runSearch(q){clearSearch();if(!q)return 0;ensureSearchStyle();var lower=q.toLowerCase();var qLen=q.length;var nodes=[];var walker=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT,{acceptNode:function(node){var p=node.parentElement;if(!p)return NodeFilter.FILTER_REJECT;if(p.closest("[data-grove-preview-comment-overlay]"))return NodeFilter.FILTER_REJECT;var tag=p.tagName&&p.tagName.toLowerCase();if(tag==="script"||tag==="style"||tag==="noscript")return NodeFilter.FILTER_REJECT;if(!node.textContent)return NodeFilter.FILTER_REJECT;return NodeFilter.FILTER_ACCEPT;}});var n;while((n=walker.nextNode()))nodes.push(n);if(searchUseHL){var ranges=[];for(var i=0;i<nodes.length;i++){var t=nodes[i];var txt=t.textContent||"";var lo=txt.toLowerCase();var idx=0;while((idx=lo.indexOf(lower,idx))!==-1){var r=document.createRange();try{r.setStart(t,idx);r.setEnd(t,idx+qLen);ranges.push(r);}catch(e){}idx+=qLen;}}searchRanges=ranges;if(ranges.length){try{var hl=new Highlight();for(var k=0;k<ranges.length;k++)hl.add(ranges[k]);CSS.highlights.set("grove-search",hl);}catch(e){}}return ranges.length;}else{var marks=[];for(var j=0;j<nodes.length;j++){var tn=nodes[j];var txt2=tn.textContent||"";var lo2=txt2.toLowerCase();var occ=[];var p=0;while((p=lo2.indexOf(lower,p))!==-1){occ.push(p);p+=qLen;}if(!occ.length)continue;var pa=tn.parentNode;if(!pa)continue;var cur=tn;var consumed=0;for(var o=0;o<occ.length;o++){var ls=occ[o]-consumed;var aft=cur.splitText(ls);var matched=aft.splitText(qLen);var mk=document.createElement("mark");mk.setAttribute("data-grove-search-mark","true");mk.appendChild(aft);pa.insertBefore(mk,matched);marks.push(mk);cur=matched;consumed=occ[o]+qLen;}}searchMarks=marks;return marks.length;}}',
    'function gotoSearch(idx){if(searchUseHL){if(!searchRanges.length)return;var i=((idx%searchRanges.length)+searchRanges.length)%searchRanges.length;try{CSS.highlights.set("grove-search-current",new Highlight(searchRanges[i]));}catch(e){}var el=searchRanges[i].startContainer.parentElement;if(el&&el.scrollIntoView)el.scrollIntoView({block:"center",behavior:"smooth"});}else{if(!searchMarks.length)return;var j=((idx%searchMarks.length)+searchMarks.length)%searchMarks.length;for(var k=0;k<searchMarks.length;k++)searchMarks[k].removeAttribute("data-grove-search-mark-current");var m=searchMarks[j];m.setAttribute("data-grove-search-mark-current","true");if(m.scrollIntoView)m.scrollIntoView({block:"center",behavior:"smooth"});}}',
    'window.addEventListener("message",function(event){var d=event.data||{};if(d.previewId!==previewId)return;if(d.type==="grove-preview-comment:theme"){if(d.highlight)themeColor=d.highlight;scheduleRerender();}if(d.type==="grove-preview-comment:start"){enabled=true;resetDrag();hideOverlay();document.documentElement.style.cursor="crosshair";}if(d.type==="grove-preview-comment:stop"){enabled=false;resetDrag();document.documentElement.style.cursor="";hideOverlay();}if(d.type==="grove-preview-comment:markers"){markerList=Array.isArray(d.markers)?d.markers:[];located=null;scheduleRerender();}if(d.type==="grove-preview-search:query"){var total=runSearch(String(d.query||""));window.parent.postMessage({type:"grove-preview-search:result",previewId:previewId,total:total},"*");if(total>0)gotoSearch(0);}if(d.type==="grove-preview-search:goto"){gotoSearch(Number(d.index)||0);}if(d.type==="grove-preview-search:clear"){clearSearch();}});',
    'window.parent.postMessage({type:"grove-preview-comment:ready",previewId:previewId},"*");',
    '})();',
    '</script>',
  ].join('');
}

// Srcdoc iframes inherit the parent document's origin, so a relative link
// like `<a href="/protofilo">` resolves to localhost:3001/protofilo. The
// `sandbox="allow-scripts"` flag does not block top-level navigation under
// user activation, so clicking the link would navigate the parent Grove
// page — and any path that isn't a Grove route falls through to the SPA
// landing. Injecting `<base target="_blank">` forces all links to open in a
// new tab, keeping the Code Review session intact. The matching `allow-popups`
// + `allow-popups-to-escape-sandbox` flags (see PREVIEW_IFRAME_SANDBOX) are
// required so the new tab actually opens and runs at its real origin.
const PREVIEW_BASE_TAG = '<base target="_blank">';
const PREVIEW_IFRAME_SANDBOX =
  'allow-scripts allow-popups allow-popups-to-escape-sandbox';

function injectPreviewBase(html: string): string {
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}${PREVIEW_BASE_TAG}`);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(
      /<html[^>]*>/i,
      (m) => `${m}<head>${PREVIEW_BASE_TAG}</head>`,
    );
  }
  return `${PREVIEW_BASE_TAG}${html}`;
}

// Sandboxed iframes (`allow-scripts` only, no `allow-same-origin`) throw a
// SecurityError on any `localStorage` / `sessionStorage` access. React 19 and
// many libraries touch storage during render, which crashes the preview. This
// shim installs an in-memory replacement before any other script runs.
const SANDBOX_STORAGE_SHIM = [
  '<script>',
  '(function(){',
  'function makeStore(){',
  'var data=Object.create(null);',
  'return{',
  'getItem:function(k){return Object.prototype.hasOwnProperty.call(data,k)?data[k]:null;},',
  'setItem:function(k,v){data[String(k)]=String(v);},',
  'removeItem:function(k){delete data[k];},',
  'clear:function(){data=Object.create(null);},',
  'key:function(i){return Object.keys(data)[i]||null;},',
  'get length(){return Object.keys(data).length;}',
  '};',
  '}',
  'function install(name){',
  'try{',
  'var probe=window[name];',
  'probe&&probe.getItem("__grove_probe__");',
  '}catch(e){',
  'try{Object.defineProperty(window,name,{value:makeStore(),configurable:true,writable:true});}catch(_){}',
  '}',
  '}',
  'install("localStorage");install("sessionStorage");',
  '})();',
  '</script>',
].join('');

function buildHtmlPreviewSrcdoc(html: string, previewId: string): string {
  const bridge = buildPreviewCommentBridge(previewId);
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(
      /<head[^>]*>/i,
      (m) => `${m}${PREVIEW_BASE_TAG}${SANDBOX_STORAGE_SHIM}`,
    );
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(
      /<html[^>]*>/i,
      (m) => `${m}<head>${PREVIEW_BASE_TAG}${SANDBOX_STORAGE_SHIM}</head>`,
    );
  } else {
    html = `${PREVIEW_BASE_TAG}${SANDBOX_STORAGE_SHIM}${html}`;
  }
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${bridge}</body>`);
  }
  return `${html}${bridge}`;
}

// ============================================================================
// Source Code Renderer (fallback — any text file, line-level comments)
// ============================================================================

function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  let currentLine = '';
  const openTags: string[] = [];
  let i = 0;
  while (i < html.length) {
    if (html[i] === '\n') {
      for (let t = openTags.length - 1; t >= 0; t--) currentLine += '</span>';
      lines.push(currentLine);
      currentLine = openTags.join('');
      i++;
    } else if (html[i] === '<') {
      const tagEnd = html.indexOf('>', i);
      if (tagEnd === -1) { currentLine += html.slice(i); break; }
      const tag = html.slice(i, tagEnd + 1);
      if (tag.startsWith('</')) { openTags.pop(); currentLine += tag; }
      else if (tag.endsWith('/>')) { currentLine += tag; }
      else { openTags.push(tag); currentLine += tag; }
      i = tagEnd + 1;
    } else {
      currentLine += html[i];
      i++;
    }
  }
  if (currentLine || lines.length > 0) lines.push(currentLine);
  return lines;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function SourceCodePreview({ content, previewComment, fileName }: RenderFullProps) {
  const lang = fileName ? detectLanguageLocal(fileName) : undefined;
  const lines = useMemo(() => {
    const rawLines = content.split('\n');
    if (!lang) return rawLines.map(escapeHtml);
    try {
      const code = rawLines.join('\n');
      const highlighted = highlightLocal(code, lang);
      const split = splitHighlightedLines(highlighted);
      if (split.length === rawLines.length) return split;
      return rawLines.map(escapeHtml);
    } catch {
      return rawLines.map(escapeHtml);
    }
  }, [content, lang]);

  const node = (
    <pre className="markdown-code-block text-xs font-mono leading-6 overflow-x-auto" style={{ color: "var(--color-text)", margin: 0 }}>
      <code>
        {lines.map((lineHtml, i) => (
          <div key={i} className="source-line" style={{ minHeight: '1.5rem', paddingRight: '1rem' }}>
            <span
              dangerouslySetInnerHTML={{ __html: lineHtml || '&nbsp;' }}
            />
          </div>
        ))}
      </code>
    </pre>
  );

  return withCommentHost(node, previewComment);
}

const d2Renderer: PreviewRenderer = {
  id: 'd2',
  label: 'Preview D2 diagram',
  match: (path) => /\.d2$/i.test(path),
  contentType: 'text',
  layout: 'document',
  renderFull: ({ content, onSvgClick, previewComment }) => withCommentHost(
    <D2Block code={content} onPreviewClick={onSvgClick} />,
    previewComment,
  ),
  supportsDiffSegments: false,
};

/** Files with nothing to read: says what they are and offers what to do. */
export const fileInfoRenderer: PreviewRenderer = {
  id: 'file-info',
  label: 'File info',
  match: (path) => fileInfoCategory(path) !== '',
  contentType: 'binary',
  layout: 'fill',
  renderFull: ({ fileName, fileSize, onDownload, onOpenFile }) => (
    <FileInfoPreview
      fileName={fileName ?? ''}
      fileSize={fileSize}
      onDownload={onDownload}
      onOpenFile={onOpenFile}
    />
  ),
  supportsComments: false,
  supportsDiffSegments: false,
};

const docxRenderer: PreviewRenderer = {
  id: 'docx',
  label: 'Preview Word document',
  match: (path) => /\.docx$/i.test(path),
  contentType: 'binary',
  layout: 'fill',
  renderFull: (props) => renderOffice('docx', props),
  supportsComments: false,
  supportsDiffSegments: false,
};

const pptxRenderer: PreviewRenderer = {
  id: 'pptx',
  label: 'Preview PowerPoint',
  match: (path) => /\.pptx$/i.test(path),
  contentType: 'binary',
  layout: 'fill',
  renderFull: (props) => renderOffice('pptx', props),
  supportsComments: false,
  supportsDiffSegments: false,
};

function renderOffice(kind: 'docx' | 'pptx', props: RenderFullProps): ReactNode {
  const fallback = fileInfoRenderer.renderFull(props);
  if (!props.downloadUrl) return fallback;
  return (
    <Suspense fallback={null}>
      <OfficePreview kind={kind} downloadUrl={props.downloadUrl} fallback={fallback} />
    </Suspense>
  );
}

const mediaRenderer: PreviewRenderer = {
  id: 'media',
  label: 'Play media',
  match: (path) => ['video', 'audio'].includes(fileInfoCategory(path)),
  contentType: 'url',
  layout: 'fill',
  renderFull: (props) => (
    <MediaPreview path={props.content} fileName={props.fileName ?? ''} fallback={fileInfoRenderer.renderFull(props)} />
  ),
  supportsComments: false,
  supportsDiffSegments: false,
};

const sourceCodeRenderer: PreviewRenderer = {
  id: 'source',
  label: 'Preview source code',
  match: () => true,
  contentType: 'text',
  layout: 'document',
  renderFull: (props) => <SourceCodePreview {...props} />,
  supportsDiffSegments: false,
};

const renderers: PreviewRenderer[] = [
  htmlRenderer,
  markdownRenderer,
  mermaidRenderer,
  d2Renderer,
  svgRenderer,
  imageRenderer,
  csvRenderer,
  tsvRenderer,
  jsonlRenderer,
  xlsxRenderer,
  docxRenderer,
  pptxRenderer,
  pdfRenderer,
  mediaRenderer,
  fileInfoRenderer,
  sourceCodeRenderer,
];

/**
 * The renderer for a loaded file. An extension says little for files without a
 * known type, so the source view gives way once the content turns out binary.
 */
export function resolveFullRenderer(path: string, content: string): PreviewRenderer | undefined {
  const renderer = getPreviewRenderer(path, 'full');
  return renderer === sourceCodeRenderer && looksBinary(content) ? fileInfoRenderer : renderer;
}

/**
 * Whether a renderer still means anything in Changes (diff) mode.
 *
 * Changes mode has no whole file to hand a renderer — a `text` renderer gets fed
 * content stitched back together from the diff hunks, which is partial by
 * construction and renders to garbage for anything with real syntax. Markdown is
 * the sole renderer that handles that itself (`supportsDiffSegments`). Non-text
 * renderers never look at the diff at all — `url` / `binary` fetch the file
 * itself — so an image or a PDF previews just fine.
 *
 * Keeping the rule here, derived from fields every renderer already declares,
 * means a new renderer lands on the right side of it by filling those in
 * honestly, with no separate list to remember to update.
 */
function previewableInDiffMode(r: PreviewRenderer): boolean {
  return r !== fileInfoRenderer && (r.supportsDiffSegments || r.contentType !== 'text');
}

/**
 * Find the matching preview renderer for a file path, for the given view mode.
 * Returns undefined if no renderer matches, or if the match isn't trustworthy in
 * Changes mode (see previewableInDiffMode) — callers use undefined to mean "no
 * preview available", which also hides the preview toggle.
 */
export function getPreviewRenderer(path: string, viewMode: 'diff' | 'full'): PreviewRenderer | undefined {
  const renderer = renderers.find((r) => r.match(path));
  if (!renderer) return undefined;
  if (viewMode === 'diff' && !previewableInDiffMode(renderer)) return undefined;
  return renderer;
}
