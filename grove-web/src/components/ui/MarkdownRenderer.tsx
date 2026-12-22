import { Children, Fragment, isValidElement, useContext, useState, useEffect, useRef, useId, memo, useMemo, type IframeHTMLAttributes } from "react";
import { Check, Code, Copy, FileText, Hash, Loader2, Play, Terminal, WrapText } from "lucide-react";
import { renderD2 } from "../../api";
import type { RenderD2Error } from "../../api";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { convertLatexDelimiters, remarkMathRules } from "./markdownMath";
import { createMarkdownSplitter, rehypeShiftPositions } from "./markdownBlocks";

// Sanitize schema used by rehype-sanitize when rendering markdown. Extends the
// default schema (which already strips unknown tags, event handlers, and
// dangerous protocols on `href`) with the `<iframe>` tag and the `style`
// attribute on all elements. `src` is restricted to http(s) by the inherited
// default protocols list; relative URLs (no scheme) are preserved as-is.
const markdownSanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "iframe"],
  // `sketch://`, `design://` and `file://` links are turned into chips by the
  // link renderer. Without this the sanitizer empties their href.
  protocols: {
    ...(defaultSchema.protocols ?? {}),
    href: [...(defaultSchema.protocols?.href ?? []), "sketch", "design", "file", "grove"],
  },
  attributes: {
    ...(defaultSchema.attributes ?? {}),
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "style"],
    // remark-math marks its code elements; rehype-katex, after the
    // sanitizer, reads `math-display` to render a block.
    code: [["className", /^language-./, "math-inline", "math-display"]],
    iframe: [
      "src",
      "width",
      "height",
      "title",
      "style",
      "sandbox",
      "allow",
      "allowfullscreen",
      "frameborder",
      "loading",
      "name",
      "id",
      "class",
      "referrerpolicy",
      "scrolling",
    ],
  },
};
// KaTeX runs after the sanitizer: its own markup is trusted, and with
// `trust` off it renders no links or raw HTML from the formula.
// CJK-friendly emphasis: `均分**`0.5596`**（` is bold, as a writer means it.
const MARKDOWN_REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly, remarkMath, remarkMathRules];
const MARKDOWN_REHYPE_PLUGINS = [
  rehypeRaw,
  [rehypeSanitize, markdownSanitizeSchema],
  [rehypeKatex, { throwOnError: false, strict: false }],
] as NonNullable<Parameters<typeof ReactMarkdown>[0]["rehypePlugins"]>;
import { VSCodeIcon } from "./VSCodeIcon";
import { SketchChip } from "./SketchChip";
import { DesignChip } from "./DesignChip";
import { AppCard } from "../../orbit/apps/AppCard";
import { parseDesignRef } from "../Studio/DesignPage/designModel";
import { sketchThumbnailUrl } from "../../api/sketches";
import { useAuthenticatedFileUrl } from "../../hooks/useAuthenticatedFileUrl";
import { apiClient, appendHmacToUrl, getMachineApiBase } from "../../api/client";
import { trackedDownload } from "../../transfers/download";
import { getTauriInternals } from "../../utils/tauri";
import { highlightLines, normalizeLanguage } from "../Review/syntaxHighlight";
import { createSlugger } from "./headingSlug";
import { useTheme } from "../../context/ThemeContext";
import { isAbsoluteFileReference, resolveFileReference, type FileLocation } from "./fileLocation";
import { markdownIframeSandbox } from "./iframeSandbox";
import { normalizeStrongEmphasis } from "./markdownPreprocess";
import { MarkdownCommentHost, type MarkdownCommentConfig } from "../Review/PreviewCommentHost";
import { selectedMarkdownForRange } from "./markdownClipboard";
import { previewCommentTaskLabel, useOptionalPreviewComments, type PreviewCommentLocator } from "../../context";
import { filePathFromUrl } from "../../utils/filesystemPath";
import { FileLinkContext } from "./fileLinkContext";

/** Languages whose code blocks may be executed in the terminal. */
const RUNNABLE_SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh"]);

/** Event name for command injection into an active XTerminal. */
export const TERMINAL_INJECT_EVENT = "grove:terminal-inject";

export interface TerminalInjectDetail {
  command: string;
}

// Match file paths like `path/to/file.ext` or `path/to/file.ext:123`.
// Accept Unicode and other non-ASCII characters in path segments.
const FILE_PATH_RE = /^(.+\/[^/]+?\.[A-Za-z0-9]+)(?::(\d+))?[,.]?$/;

// Match local file hrefs after decoding percent-encoded characters.
// e.g. "service/foo.go", "/abs/path/中文名.md", or ends with "#L505"
const FILE_HREF_RE = /^(.+\/[^/]+?\.[A-Za-z0-9]+)(?:[:#]L?(\d+))?$/;

// Matches `sketch-<uuid>`. Used to validate `sketch://` hrefs.
const SKETCH_ID_RE = /^sketch-[0-9a-f-]+$/i;

// Wrap bare `sketch://sketch-<uuid>` occurrences as markdown autolinks so
// react-markdown surfaces them through the link renderer, which converts
// them into <SketchChip>. The negative lookbehind avoids re-wrapping when
// the URL is already inside `[label](...)` or `[...](...)`.
const SKETCH_AUTOLINK_RE = /(?<![[(])(sketch:\/\/sketch-[0-9a-f-]+)\b/gi;
// `design://<design>` or `design://<design>/<page>.html`: a design in this
// Studio task, rendered as a chip that opens the Design panel.
const DESIGN_AUTOLINK_RE = /(?<![[(])(design:\/\/[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*\.html)?)(?![A-Za-z0-9_/-])/g;

// `grove://apps/<id>`: an App, rendered as a card with an Open button.
const APP_AUTOLINK_RE = /(?<![[(<])(grove:\/\/apps\/[0-9a-f]{12})\b/g;
const APP_REF_RE = /^grove:\/\/apps\/([0-9a-f]{12})$/;

function preprocessAppUrls(content: string): string {
  if (!content.includes("grove://apps/")) return content;
  // Odd-indexed parts are code.
  return content.split(/(```[\s\S]*?```|`[^`]+`)/g)
    .map((part, index) => (index % 2 ? part : part.replace(APP_AUTOLINK_RE, (ref) => `[${ref}](${ref})`)))
    .join("");
}

function preprocessSketchUrls(content: string): string {
  if (!content.includes("sketch://") && !content.includes("design://")) return content;
  // Split by fenced code blocks and inline code spans so we don't rewrite
  // URLs inside code. Odd-indexed parts are the code regions.
  // Note: an author-written `sketch://...` wrapped in inline backticks is
  // kept as a <code> span by design — authors opt out of chip rendering by
  // quoting it. Only non-code occurrences become clickable chips.
  const parts = content.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]
      .replace(SKETCH_AUTOLINK_RE, (m) => `[${m}](${m})`)
      // A sentence's full stop is not part of the reference.
      .replace(DESIGN_AUTOLINK_RE, (m) => {
        const ref = m.replace(/\.$/, "");
        return `[${ref}](${ref})${m.slice(ref.length)}`;
      });
  }
  return parts.join("");
}

// Match inline code spans whose content, after collapsing whitespace, is a
// bare http(s) URL or a `sketch://sketch-<uuid>` ref. Agents (notably
// claude-code ACP) often wrap links in backticks without meaning "this is
// code" — that would render as a non-clickable `<code>` span and, for
// sketch refs, suppress chip rendering downstream. We unwrap so remark-gfm
// autolinks http(s), and so preprocessSketchUrls can wrap sketch refs.
// - Single-backtick inline spans only (skip ``` fences elsewhere).
// - Allow newlines/whitespace inside the span; we strip them.
const INLINE_CODE_URL_RE = /`([^`]+?)`/g;
const SKETCH_BARE_RE = /^sketch:\/\/sketch-[0-9a-f-]+$/i;

function preprocessInlineCodeUrls(content: string): string {
  if (!content.includes("`")) return content;
  // Don't touch fenced code blocks; only rewrite inline spans outside them.
  const parts = content.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(INLINE_CODE_URL_RE, (m, inner: string) => {
      const collapsed = inner.replace(/\s+/g, "");
      if (/^https?:\/\/\S+$/.test(collapsed)) return collapsed;
      if (SKETCH_BARE_RE.test(collapsed)) return collapsed;
      if (parseDesignRef(collapsed)) return collapsed;
      if (APP_REF_RE.test(collapsed)) return collapsed;
      return m;
    });
  }
  return parts.join("");
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function isDarkColor(color: string): boolean {
  const match = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (!match) return true;
  const hex = match[1];
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.5;
}

// Drawing diagrams takes a megabyte of code: read when the first one is drawn.
const loadMermaid = () => import("mermaid").then((module) => module.default);

function getMermaidConfig() {
  const bg = cssVar("--color-bg", "#0a0a0b");
  const bgSecondary = cssVar("--color-bg-secondary", "#141416");
  const bgTertiary = cssVar("--color-bg-tertiary", "#1c1c1f");
  const border = cssVar("--color-border", "#27272a");
  const text = cssVar("--color-text", "#fafafa");
  const textMuted = cssVar("--color-text-muted", "#71717a");
  const highlight = cssVar("--color-highlight", "#10b981");
  const darkMode = isDarkColor(bg);

  return {
    startOnLoad: false,
    theme: "base" as const,
    themeVariables: {
      darkMode,
      background: "transparent",
      // Mermaid measures labels by this name; "inherit" is measured as some
      // other font, and text overflows its box.
      fontFamily: getComputedStyle(document.body).fontFamily || "sans-serif",
      primaryColor: bgSecondary,
      primaryTextColor: text,
      primaryBorderColor: border,
      secondaryColor: bgTertiary,
      secondaryTextColor: text,
      secondaryBorderColor: border,
      tertiaryColor: bg,
      tertiaryTextColor: text,
      tertiaryBorderColor: border,
      lineColor: textMuted,
      textColor: text,
      mainBkg: bgSecondary,
      nodeBkg: bgSecondary,
      nodeTextColor: text,
      clusterBkg: bg,
      clusterBorder: border,
      defaultLinkColor: textMuted,
      titleColor: text,
      edgeLabelBackground: bg,
      actorBkg: bgSecondary,
      actorBorder: border,
      actorTextColor: text,
      actorLineColor: textMuted,
      signalColor: textMuted,
      signalTextColor: text,
      labelBoxBkgColor: bg,
      labelBoxBorderColor: border,
      labelTextColor: text,
      loopTextColor: text,
      noteBkgColor: `color-mix(in srgb, ${highlight} 12%, ${bg})`,
      noteBorderColor: border,
      noteTextColor: text,
      activationBorderColor: border,
      activationBkgColor: bgTertiary,
      sequenceNumberColor: text,
    },
  };
}

// Module-level SVG caches: code → rendered SVG string.
// Survive component re-mounts so cached diagrams are shown instantly.
const mermaidSvgCache = new Map<string, string>();
const d2SvgCache = new Map<string, string>();

function SourceToggleButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="absolute top-2 right-2 z-10 p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity"
      title={active ? "Show preview" : "Show source"}
      style={{
        color: active ? "var(--color-highlight)" : "var(--color-text-muted)",
        background: active ? "color-mix(in srgb, var(--color-highlight) 12%, transparent)" : "transparent",
      }}
    >
      <Code className="w-3.5 h-3.5" />
    </button>
  );
}

export const MermaidBlock = memo(function MermaidBlock({ code, onPreviewClick }: { code: string; onPreviewClick?: (svg: string) => void }): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const uniqueId = useId();
  const { theme } = useTheme();
  const cacheKey = `${theme.id}::${code}`;
  const [svg, setSvg] = useState<string | null>(() => mermaidSvgCache.get(cacheKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const cached = mermaidSvgCache.get(cacheKey);
    if (cached) {
      setSvg(cached);
      setError(null);
      return;
    }

    // Debounce rendering so rapidly-changing streaming code doesn't fire mermaid on every token.
    // The old svg (if any) stays visible during the debounce window — no loading flash.
    const timer = window.setTimeout(() => {
      let cancelled = false;
      const id = `mermaid-${uniqueId.replace(/:/g, "")}`;
      // 即使前置 parse + .catch 兜底,异常路径下 mermaid 仍可能在 document.body
      // 留下 `#d{id}` 或 `#${id}` 临时节点。每次 effect 跑前先扫一遍清掉,
      // 避免长会话下泄漏堆积。
      const cleanupStrayNodes = () => {
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
      };
      cleanupStrayNodes();
      // Pre-validate: mermaid.render leaks a `#d{id}` temp container in document.body
      // on parse failure. parse({ suppressErrors: true }) lets us bail before render
      // ever touches the DOM — important during streaming when intermediate code
      // states are syntactically invalid.
      void loadMermaid()
        .then(async (mermaid) => {
          if (cancelled) return;
          mermaid.initialize(getMermaidConfig());
          const ok = await mermaid.parse(code, { suppressErrors: true });
          if (cancelled) return;
          if (ok === false) {
            // parse passed but returned false — try render for a detailed
            // error message. If render then throws, surface its message
            // instead of a generic "Syntax error" so the user sees the
            // actual mermaid complaint.
            return mermaid.render(id, code).then(
              () => {
                if (!cancelled) setError("Syntax error in text");
              },
              (err: unknown) => {
                if (cancelled) return;
                const m =
                  err instanceof Error
                    ? err.message
                    : typeof err === "string"
                      ? err
                      : null;
                setError(m && m.length > 0 ? m : "Syntax error in text");
              },
            );
          }
          return mermaid.render(id, code).then(({ svg: rendered }) => {
            if (!cancelled) {
              mermaidSvgCache.set(cacheKey, rendered);
              setSvg(rendered);
              setError(null);
            }
          });
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(cleanupStrayNodes);
      return () => {
        cancelled = true;
        cleanupStrayNodes();
      };
    }, 300);

    return () => window.clearTimeout(timer);
  }, [cacheKey, code, uniqueId, theme.id, theme.colors.bg, theme.colors.bgSecondary, theme.colors.bgTertiary, theme.colors.border, theme.colors.text, theme.colors.textMuted, theme.colors.highlight]);
  /* eslint-enable react-hooks/set-state-in-effect */

  if (error && showSource) {
    return (
      <div className="group relative rounded-lg border border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-bg-secondary)_72%,transparent)] my-2 overflow-hidden">
        <SourceToggleButton active={showSource} onClick={() => setShowSource(false)} />
        <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed overflow-x-auto" style={{ color: "var(--color-text)" }}>{code}</pre>
      </div>
    );
  }

  if (error) {
    return (
      <div className="group relative rounded-lg bg-[var(--color-bg-tertiary)] border border-[var(--color-border)] my-2 overflow-hidden">
        <SourceToggleButton active={showSource} onClick={() => setShowSource(true)} />
        <div className="p-3">
          <div className="text-xs font-mono text-[var(--color-danger)] whitespace-pre-wrap break-words">{error}</div>
        </div>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="rounded-lg bg-[var(--color-bg-tertiary)] border border-[var(--color-border)] p-4 my-2 flex items-center justify-center text-xs text-[var(--color-text-muted)]">
        Rendering diagram...
      </div>
    );
  }

  if (showSource) {
    return (
      <div className="group relative rounded-lg border border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-bg-secondary)_72%,transparent)] my-2 overflow-hidden">
        <SourceToggleButton active={showSource} onClick={() => setShowSource(false)} />
        <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed overflow-x-auto" style={{ color: "var(--color-text)" }}>{code}</pre>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="group relative my-2">
      <SourceToggleButton active={showSource} onClick={() => setShowSource(true)} />
      <div
        className={`rounded-lg border border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-bg-secondary)_72%,transparent)] p-3 overflow-x-auto flex justify-center [&_svg]:max-w-full ${onPreviewClick ? "cursor-pointer hover:border-[var(--color-highlight)] transition-colors" : ""}`}
        dangerouslySetInnerHTML={{ __html: svg }}
        onClick={onPreviewClick ? () => {
          const responsive = svg
            .replace(/\s*width="[^"]*"/, ' width="100%"')
            .replace(/\s*height="[^"]*"/, ' height="100%"')
            .replace(/(<svg[^>]*?)(?=\s*>)/, '$1 style="max-width:90vw;max-height:85vh;width:auto;height:auto;" preserveAspectRatio="xMidYMid meet"');
          onPreviewClick(responsive);
        } : undefined}
      />
    </div>
  );
});

export const D2Block = memo(function D2Block({
  code,
  onPreviewClick,
}: {
  code: string;
  onPreviewClick?: (svg: string) => void;
}): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'loading' | 'success' | 'not_installed' | 'error'>(
    () => d2SvgCache.has(code) ? 'success' : 'idle'
  );
  const [svg, setSvg] = useState<string>(() => d2SvgCache.get(code) ?? '');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [showSource, setShowSource] = useState(false);
  useEffect(() => {
    // If already cached, skip API call entirely
    if (d2SvgCache.has(code)) {
      const cached = d2SvgCache.get(code)!;
      setSvg(cached); // eslint-disable-line react-hooks/set-state-in-effect
      setState('success');
      return;
    }
    // Debounce: wait 800ms after code stops changing before calling API.
    // This prevents rapid re-renders while AI is streaming.
    const timer = setTimeout(() => {
      setState('loading');
      renderD2(code)
        .then((result) => { d2SvgCache.set(code, result); setSvg(result); setState('success'); })
        .catch((err: RenderD2Error) => {
          if (err.code === 'd2_not_installed') setState('not_installed');
          else { setErrorMsg(err.message || 'Render failed'); setState('error'); }
        });
    }, 800);
    return () => clearTimeout(timer);
  }, [code]);

  if (showSource) {
    return (
      <div className="group relative rounded-lg border border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-bg-secondary)_72%,transparent)] my-2 overflow-hidden">
        <SourceToggleButton active={showSource} onClick={() => setShowSource(false)} />
        <pre className="p-3 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed overflow-x-auto" style={{ color: "var(--color-text)" }}>{code}</pre>
      </div>
    );
  }

  // While debouncing: show last known SVG if available, otherwise spinner
  if (state === 'idle' || state === 'loading') {
    if (svg) {
      const responsive = svg
        .replace(/\s*width="[^"]*"/, ' width="100%"')
        .replace(/\s*height="[^"]*"/, ' height="100%"');
      return (
        <div className="group relative my-2 opacity-60">
          <SourceToggleButton active={false} onClick={() => setShowSource(true)} />
          <div
            className={`flex items-center justify-center [&_svg]:max-w-full${onPreviewClick ? ' cursor-pointer hover:opacity-80 transition-opacity' : ''}`}
            dangerouslySetInnerHTML={{ __html: responsive }}
            onClick={onPreviewClick ? () => onPreviewClick(responsive) : undefined}
          />
        </div>
      );
    }
    return (
      <div className="flex items-center justify-center py-6">
        <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--color-text-muted)' }} />
      </div>
    );
  }

  if (state === 'not_installed') {
    return (
      <div className="group relative rounded-lg px-4 py-3 my-2 text-xs"
        style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)' }}>
        <SourceToggleButton active={false} onClick={() => setShowSource(true)} />
        <p className="font-medium mb-1" style={{ color: 'var(--color-text)' }}>d2 not installed</p>
        <code className="font-mono" style={{ color: 'var(--color-text-muted)' }}>brew install d2</code>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="group relative rounded-lg px-4 py-3 my-2 text-xs"
        style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', color: 'var(--color-error)' }}>
        <SourceToggleButton active={false} onClick={() => setShowSource(true)} />
        {errorMsg || 'Render failed'}
      </div>
    );
  }

  const responsive = svg
    .replace(/\s*width="[^"]*"/, ' width="100%"')
    .replace(/\s*height="[^"]*"/, ' height="100%"');

  return (
    <div className="group relative my-2">
      <SourceToggleButton active={showSource} onClick={() => setShowSource(true)} />
      <div
        className={`flex items-center justify-center [&_svg]:max-w-full${onPreviewClick ? ' cursor-pointer hover:opacity-80 transition-opacity' : ''}`}
        dangerouslySetInnerHTML={{ __html: responsive }}
        onClick={onPreviewClick ? () => onPreviewClick(svg) : undefined}
      />
    </div>
  );
});

/** Language display metadata: friendly label + icon. */
const LANG_META: Record<string, { label: string; Icon: typeof Code }> = {
  bash: { label: "bash", Icon: Terminal },
  sh: { label: "shell", Icon: Terminal },
  shell: { label: "shell", Icon: Terminal },
  zsh: { label: "zsh", Icon: Terminal },
  powershell: { label: "powershell", Icon: Terminal },
  ps1: { label: "powershell", Icon: Terminal },
  dockerfile: { label: "dockerfile", Icon: Terminal },
  makefile: { label: "makefile", Icon: Terminal },
  javascript: { label: "javascript", Icon: Code },
  js: { label: "javascript", Icon: Code },
  jsx: { label: "jsx", Icon: Code },
  typescript: { label: "typescript", Icon: Code },
  ts: { label: "typescript", Icon: Code },
  tsx: { label: "tsx", Icon: Code },
  python: { label: "python", Icon: Code },
  py: { label: "python", Icon: Code },
  rust: { label: "rust", Icon: Code },
  rs: { label: "rust", Icon: Code },
  go: { label: "go", Icon: Code },
  java: { label: "java", Icon: Code },
  kotlin: { label: "kotlin", Icon: Code },
  swift: { label: "swift", Icon: Code },
  cpp: { label: "c++", Icon: Code },
  c: { label: "c", Icon: Code },
  ruby: { label: "ruby", Icon: Code },
  rb: { label: "ruby", Icon: Code },
  php: { label: "php", Icon: Code },
  sql: { label: "sql", Icon: Code },
  json: { label: "json", Icon: Code },
  jsonl: { label: "jsonl", Icon: Code },
  yaml: { label: "yaml", Icon: Code },
  yml: { label: "yaml", Icon: Code },
  toml: { label: "toml", Icon: Code },
  html: { label: "html", Icon: Code },
  css: { label: "css", Icon: Code },
  scss: { label: "scss", Icon: Code },
  markdown: { label: "markdown", Icon: FileText },
  md: { label: "markdown", Icon: FileText },
  diff: { label: "diff", Icon: Code },
};

function getLangMeta(lang: string | undefined): { label: string; Icon: typeof Code } {
  if (!lang) return { label: "text", Icon: FileText };
  const key = lang.toLowerCase();
  if (LANG_META[key]) return LANG_META[key];
  return { label: key, Icon: Code };
}

/** Header icon button — thin, always-visible, subtle hover. */
function HeaderButton({
  onClick,
  title,
  icon: Icon,
  active,
  hoverTone,
}: {
  onClick: () => void;
  title: string;
  icon: typeof Code;
  active?: boolean;
  hoverTone?: "default" | "accent" | "success";
}) {
  const toneColor =
    hoverTone === "accent"
      ? "var(--color-highlight)"
      : hoverTone === "success"
        ? "var(--color-success)"
        : "var(--color-text)";
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors"
      style={{
        color: active ? toneColor : "var(--color-text-muted)",
        background: active ? "color-mix(in srgb, var(--color-text-muted) 10%, transparent)" : "transparent",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.color = toneColor;
        e.currentTarget.style.background = "color-mix(in srgb, var(--color-text-muted) 12%, transparent)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.color = active ? toneColor : "var(--color-text-muted)";
        e.currentTarget.style.background = active ? "color-mix(in srgb, var(--color-text-muted) 10%, transparent)" : "transparent";
      }}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

function CodeBlock({
  code,
  language,
  enableRunCommand,
}: {
  code: string;
  language?: string;
  enableRunCommand?: boolean;
}): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [isWrapped, setIsWrapped] = useState(true); // Default: soft-wrap on
  const [showLineNumbers, setShowLineNumbers] = useState(true);

  const normalizedLanguage = normalizeLanguage(language);
  const rawLines = useMemo(() => code.split("\n"), [code]);
  // Render raw text on first paint, then upgrade to highlighted HTML when the
  // browser is idle. Large markdown docs with several big code blocks would
  // otherwise block the first frame for hundreds of ms while highlight.js
  // tokenizes everything synchronously.
  const escapedLines = useMemo(
    () => rawLines.map((l) => l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")),
    [rawLines],
  );
  // Key the cached highlight to the inputs it was computed from. When the
  // code or language changes, the stale highlight is discarded immediately
  // (line count mismatch would otherwise misalign rows in the render loop)
  // and we fall back to escaped raw text until the idle upgrade lands.
  const [highlighted, setHighlighted] = useState<{ key: string; lines: string[] } | null>(null);
  const highlightKey = `${normalizedLanguage ?? ""}\x00${code}`;
  const highlightedLines = highlighted?.key === highlightKey ? highlighted.lines : escapedLines;
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      const out = highlightLines(rawLines, normalizedLanguage);
      if (!cancelled) setHighlighted({ key: highlightKey, lines: out });
    };
    type IdleWindow = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const w = window as IdleWindow;
    if (typeof w.requestIdleCallback === "function") {
      const handle = w.requestIdleCallback(run, { timeout: 200 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback?.(handle);
      };
    }
    const handle = window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
    // `highlightKey` is derived from `code` + `normalizedLanguage` and used
    // inside the closure for cache-keying, but it MUST NOT appear in the
    // deps array on its own — it's a string identity that changes with
    // every keystroke during streaming and would re-fire the highlight
    // effect more often than needed. Tracking the underlying inputs gives
    // the same correctness with less churn.
  }, [code, normalizedLanguage]); // eslint-disable-line react-hooks/exhaustive-deps -- highlightKey/rawLines are derived

  const isRunnable =
    !!enableRunCommand &&
    RUNNABLE_SHELL_LANGS.has((normalizedLanguage || language || "").toLowerCase());
  const { label: langLabel, Icon: LangIcon } = getLangMeta(normalizedLanguage || language);
  const lineNumWidth = `${String(rawLines.length).length}ch`;

  useEffect(() => {
    if (!copied && !copyFailed) return;
    const timer = window.setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [copied, copyFailed]);

  const handleCopy = async () => {
    let success = false;
    // Clipboard API is unavailable on plain HTTP remote hosts. Use the
    // synchronous browser copy command while this click still has activation.
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(code);
        success = true;
      } catch {
        // Fall through to the selection-based copy path.
      }
    }
    if (!success) {
      const textarea = document.createElement('textarea');
      const previouslyFocused = document.activeElement as HTMLElement | null;
      textarea.value = code;
      textarea.readOnly = true;
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      document.body.appendChild(textarea);
      try {
        textarea.focus();
        textarea.select();
        success = document.execCommand('copy');
      } catch {
        success = false;
      } finally {
        textarea.remove();
        previouslyFocused?.focus({ preventScroll: true });
      }
    }
    setCopied(success);
    setCopyFailed(!success);
  };

  const handleRun = () => {
    const event = new CustomEvent<TerminalInjectDetail>(TERMINAL_INJECT_EVENT, {
      detail: { command: code },
    });
    window.dispatchEvent(event);
  };

  // Solid "gutter" color used behind sticky line numbers so code doesn't
  // scroll into them. Slightly tinted from the chat bg for visible separation.
  const gutterBg = "color-mix(in srgb, var(--color-text) 4%, var(--color-bg))";

  return (
    <div
      className="markdown-code-block my-2 overflow-hidden rounded-xl border"
      style={{
        borderColor: "color-mix(in srgb, var(--color-border) 90%, transparent)",
        background: "transparent",
      }}
    >
      {/* Header bar — subtle gray tint (visible but not overpowering) */}
      <div
        data-grove-search-skip="true"
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b"
        style={{
          borderColor: "color-mix(in srgb, var(--color-border) 80%, transparent)",
          background: "color-mix(in srgb, var(--color-text) 6%, transparent)",
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <LangIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--color-text-muted)" }} />
          <span
            className="truncate font-mono text-[11px] lowercase tracking-wide"
            style={{ color: "var(--color-text-muted)" }}
          >
            {langLabel}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <HeaderButton
            onClick={() => setIsWrapped((v) => !v)}
            title={isWrapped ? "Disable word wrap" : "Enable word wrap"}
            icon={WrapText}
            active={isWrapped}
          />
          <HeaderButton
            onClick={() => setShowLineNumbers((v) => !v)}
            title={showLineNumbers ? "Hide line numbers" : "Show line numbers"}
            icon={Hash}
            active={showLineNumbers}
          />
          {isRunnable && (
            <HeaderButton
              onClick={handleRun}
              title="Run in a new Terminal tab"
              icon={Play}
              hoverTone="accent"
            />
          )}
          {copyFailed && <span role="status" className="px-1 text-[11px] text-[var(--color-warning)]">Copy failed</span>}
          <HeaderButton
            onClick={handleCopy}
            title={copied ? "Copied" : copyFailed ? "Copy failed — select the code to copy it" : "Copy code"}
            icon={copied ? Check : Copy}
            hoverTone={copied ? "success" : copyFailed ? "accent" : "default"}
          />
        </div>
      </div>

      {/* Code body — transparent so it inherits chat bg */}
      <div className={isWrapped ? "" : "overflow-x-auto"}>
        <div
          className="font-mono text-[13px] leading-6"
          style={{ color: "var(--color-text)" }}
        >
          {rawLines.map((_, i) => {
            const isFirst = i === 0;
            const isLast = i === rawLines.length - 1;
            const edgePad = `${isFirst ? "pt-3 " : ""}${isLast ? "pb-3" : ""}`.trim();
            return (
              <div key={i} className="flex items-stretch">
                {showLineNumbers && (
                  <span
                    data-grove-search-skip="true"
                    className={`shrink-0 select-none pr-3 pl-4 text-right sticky left-0 ${edgePad}`}
                    style={{
                      color: "color-mix(in srgb, var(--color-text-muted) 60%, transparent)",
                      minWidth: `calc(${lineNumWidth} + 1.75rem)`,
                      background: gutterBg,
                    }}
                  >
                    {i + 1}
                  </span>
                )}
                <code
                  className={`block flex-1 ${showLineNumbers ? "pr-4 pl-3" : "px-4"} ${edgePad} ${isWrapped ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}
                  dangerouslySetInnerHTML={{ __html: highlightedLines[i] || "&nbsp;" }}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export interface MarkdownRendererProps {
  content: string;
  /** The text is still being written. Finished blocks are then kept as they
   * are, and only the end is rendered again as text arrives. */
  streaming?: boolean;
  /** `document` is the relaxed, long-form typography used by file previews.
   * Other surfaces (chat, comments, cards) retain the compact default. */
  renderMode?: "compact" | "document";
  /** When provided, inline code matching file path patterns become clickable.
   *  Must return whether the navigation succeeded — `false` triggers the
   *  FileChip to fall back to its original markdown rendering (raw <code>
   *  or <a>) so the user can still see / copy the path. */
  onFileClick?: (filePath: string, line?: number) => Promise<boolean>;
  /** When provided, relative image src values are resolved via this function */
  resolveImageUrl?: (src: string) => string;
  /** Storage namespace and path of the markdown file. Relative embedded
   *  resources are resolved through the matching backend adapter. */
  location?: FileLocation;
  /** When provided, clicking a rendered mermaid diagram triggers this callback with the SVG */
  onMermaidClick?: (svg: string) => void;
  /** When provided, clicking a rendered D2 diagram triggers this callback with the SVG */
  onD2Click?: (svg: string) => void;
  /** When provided, clicking an inline image triggers this callback with the resolved URL */
  onImageClick?: (url: string) => void;
  /** When true, bash/sh/shell code blocks get a Run button that pastes into the active terminal */
  enableRunCommand?: boolean;
  /** When provided, `sketch://<sketch-uuid>` references render as a clickable
   * sketch chip scoped to this Studio task. Chip labels resolve uuid → name
   * from this task's sketch index; unknown uuids render as a disabled chip. */
  sketchContext?: { projectId: string; taskId: string };
  /** How `sketch://` links render when `sketchContext` is provided.
   *  - `'chip'` (default): inline SketchChip pill (chat / agent reply UX).
   *  - `'image'`: inline `<img>` of the sketch render; falls back to plain
   *    text on 404 / unknown id / load error. Used by the file preview pane
   *    where a visual is more useful than a label.
   *  Click behavior in `'image'` mode reuses `onImageClick` (lightbox),
   *  matching how authored images behave in the same surface. */
  sketchRenderMode?: "chip" | "image";
  /** Emit GitHub-style auto-generated `id` attributes on headings. Off by
   * default: chat / notes / agent replies share one DOM, and stable global
   * heading ids would collide across messages. Opt in only on surfaces that
   * own their preview pane (file preview drawer, code review preview). */
  enableHeadingIds?: boolean;
  /** Route an internal `#fragment` to an owner that controls navigation.
   * Virtualized documents use this because the target heading may not be
   * mounted in the DOM yet. Return true when the owner handled the jump. */
  onHeadingLinkClick?: (id: string) => boolean;
  /** Shared Markdown annotation capability used by chat, artifacts, and file previews. */
  /** Explicit annotation config. Omit to auto-enable for task-scoped files;
   * pass false only when a parent annotation host owns the whole document. */
  comments?: MarkdownCommentConfig | false;
}

/** Extract filename from a full file path */
function getFileName(filePath: string): string {
  const parts = filePath.split("/");
  return parts[parts.length - 1];
}

/** Render an inline file chip with VSCode icon */
function FileChip({
  filePath,
  line,
  onClick,
  fallback,
}: {
  filePath: string;
  line?: number;
  onClick: () => Promise<boolean>;
  /** Rendered in place of the chip when navigation reports the file is
   *  missing — restores the original markdown element (raw <code> or <a>)
   *  so the full path stays visible / selectable. */
  fallback: React.ReactNode;
}) {
  // All hooks first — keep useState (and any future hooks) above the
  // early-return so the hook order stays stable across the missing
  // transition. React would otherwise throw "Rendered fewer hooks than
  // expected" the moment we add a second hook here.
  // Reset `missing` whenever the chip's target changes. Same FileChip
  // instance can be reused for a different file as parent re-renders (e.g.
  // streaming markdown re-emits the same DOM slot with new props); without
  // this reset, a once-missing path stays collapsed even after the user
  // retargets to a file that does exist. Uses the canonical React "reset
  // state on prop change" pattern (https://react.dev/learn/you-might-not-need-an-effect#resetting-all-state-when-a-prop-changes)
  // — derive in render via a tracker state, not a useEffect.
  const [missing, setMissing] = useState(false);
  const [trackedTarget, setTrackedTarget] = useState({ filePath, line });
  let effectiveMissing = missing;
  if (trackedTarget.filePath !== filePath || trackedTarget.line !== line) {
    setTrackedTarget({ filePath, line });
    setMissing(false);
    effectiveMissing = false;
  }
  const fileName = getFileName(filePath);
  const lineLabel = line ? `:${line}` : "";
  const handleClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await onClick();
    if (!ok) setMissing(true);
  };
  if (effectiveMissing) return <>{fallback}</>;
  return (
    <button
      type="button"
      onClick={handleClick}
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium cursor-pointer
        bg-[color-mix(in_srgb,var(--color-bg-secondary)_80%,var(--color-bg))]
        text-[var(--color-highlight)]
        border border-[color-mix(in_srgb,var(--color-border)_65%,transparent)]
        hover:bg-[color-mix(in_srgb,var(--color-highlight)_12%,var(--color-bg-secondary))]
        hover:border-[color-mix(in_srgb,var(--color-highlight)_30%,var(--color-border))]
        transition-colors align-middle"
      title={`Open ${filePath}${line ? ` at line ${line}` : ""}`}
    >
      <VSCodeIcon filename={fileName} size={13} />
      <span>{fileName}{lineLabel}</span>
    </button>
  );
}

/** Render a sketch reference as an inline image of its current PNG render.
 *  Falls back to plain text on any load failure (404 = thumb never uploaded,
 *  unknown id, network). The fallback intentionally mirrors what the source
 *  markdown would have shown if the autolink wrap hadn't run, so authors and
 *  readers see the same string in both states. */
function SketchImage({
  projectId,
  taskId,
  sketchId,
  fallbackText,
  onImageClick,
}: {
  projectId: string;
  taskId: string;
  sketchId: string;
  fallbackText: string;
  onImageClick?: (url: string) => void;
}) {
  const url = sketchThumbnailUrl(projectId, taskId, sketchId);
  const { url: loadedUrl, error } = useAuthenticatedFileUrl(url);
  const [failed, setFailed] = useState(false);
  if (failed || error) return <>{fallbackText}</>;
  if (!loadedUrl) return null;
  return (
    <img
      src={loadedUrl}
      alt={fallbackText}
      className={`max-w-full rounded-lg my-2 border border-[var(--color-border)]${onImageClick ? " cursor-pointer hover:opacity-80 transition-opacity" : ""}`}
      onClick={onImageClick ? () => onImageClick(loadedUrl) : undefined}
      onError={() => setFailed(true)}
    />
  );
}

function MarkdownImage({ src, alt, onImageClick }: { src: string; alt: string; onImageClick?: (url: string) => void }) {
  const internalPath = src.startsWith('/api/v1/') ? src : null;
  const { url: loadedUrl, error } = useAuthenticatedFileUrl(internalPath);
  const resolved = internalPath ? loadedUrl : src;
  if (error) return <span className="text-[var(--color-text-muted)]">{alt || 'Image unavailable'}</span>;
  if (!resolved) return null;
  return (
    <img
      src={resolved}
      alt={alt}
      className={`max-w-full rounded-lg my-2 border border-[var(--color-border)]${onImageClick ? " cursor-pointer hover:opacity-80 transition-opacity" : ""}`}
      onClick={onImageClick ? () => onImageClick(resolved) : undefined}
      onError={(e) => {
        const el = e.currentTarget;
        el.style.display = 'none';
        const placeholder = el.nextElementSibling as HTMLElement | null;
        if (placeholder) placeholder.style.display = 'inline-flex';
      }}
    />
  );
}

function MarkdownFileLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-[var(--color-highlight)] hover:underline break-words"
      onClick={(event) => {
        if (!href.startsWith('/api/v1/')) return;
        event.preventDefault();
        if (getMachineApiBase()) {
          // A paired machine's port refuses new-tab navigation, and a blob tab
          // would run its HTML as Grove. The file downloads instead.
          const name = new URL(href, window.location.origin).searchParams.get('path')?.split('/').pop() || 'download';
          void trackedDownload(href, name, getTauriInternals());
          return;
        }
        // Open synchronously so popup blockers allow the tab; sign immediately
        // before navigation so the one-use HMAC nonce has not expired.
        const tab = window.open('about:blank', '_blank');
        // Equivalent of noopener: the opened file must not be able to reach
        // back into the Grove page that opened it.
        if (tab) tab.opener = null;
        void appendHmacToUrl(href).then((signed) => {
          if (tab) tab.location.href = signed;
          else window.location.href = signed;
        }).catch(() => tab?.close());
      }}
    >
      {children}
    </a>
  );
}

/** Extract plain text from React children recursively */
function extractText(children: React.ReactNode): string {
  let text = "";
  Children.forEach(children, (child) => {
    if (typeof child === "string") {
      text += child;
    } else if (typeof child === "number") {
      text += String(child);
    } else if (isValidElement(child)) {
      const props = child.props as Record<string, unknown>;
      if (props.children) {
        text += extractText(props.children as React.ReactNode);
      }
    }
  });
  return text;
}

function parseFileHref(href: string): { filePath: string; line?: number } | null {
  if (/^(https?:\/\/|mailto:)/.test(href)) {
    return null;
  }

  let decodedHref = href;
  try {
    decodedHref = decodeURIComponent(href);
  } catch {
    // Keep the raw href when decoding fails so plain ASCII paths still work.
  }

  if (decodedHref.startsWith("file://")) {
    decodedHref = filePathFromUrl(decodedHref);
  }

  const hrefMatch = decodedHref.match(FILE_HREF_RE);
  if (!hrefMatch) {
    return null;
  }

  return {
    filePath: hrefMatch[1],
    line: hrefMatch[2] ? parseInt(hrefMatch[2], 10) : undefined,
  };
}

function sourceForMarkdownNode(node: unknown, markdown: string): string | undefined {
  const position = (node as { position?: { start?: { offset?: number }; end?: { offset?: number } } } | undefined)?.position;
  const start = position?.start?.offset;
  const end = position?.end?.offset;
  if (typeof start !== "number" || typeof end !== "number" || start < 0 || end <= start) return undefined;
  return markdown.slice(start, end);
}

function copySelectedMarkdown(event: React.ClipboardEvent<HTMLDivElement>, root: HTMLDivElement | null) {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const markdown = selectedMarkdownForRange(root, range);
  if (!markdown) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", markdown);
  event.clipboardData.setData("text/markdown", markdown);
}

const EMBEDDED_HTML_FIT_MESSAGE = "grove:embedded-html-fit";

function injectEmbeddedHtmlFitScript(html: string, frameId: string): string {
  // Local architecture diagrams are commonly authored on a fixed-size canvas.
  // An iframe cannot inspect cross-origin content, so put the measurement logic
  // inside its already-sandboxed document and communicate only the final height
  // to the parent. This keeps arbitrary HTML isolated while allowing the whole
  // diagram to fit the markdown column instead of clipping its right edge.
  const script = `<script>(function(){
    var channel=${JSON.stringify(EMBEDDED_HTML_FIT_MESSAGE)};
    var frameId=${JSON.stringify(frameId)};
    function fit(){
      var root=document.documentElement, body=document.body;
      if(!body || !window.innerWidth) return;
      body.style.transform='';
      root.style.height='';
      var width=Math.max(root.scrollWidth, body.scrollWidth, root.offsetWidth, body.offsetWidth);
      var height=Math.max(root.scrollHeight, body.scrollHeight, root.offsetHeight, body.offsetHeight);
      if(!width || !height) return;
      var scale=Math.min(1, window.innerWidth / width);
      body.style.transformOrigin='top left';
      body.style.transform='scale('+scale+')';
      var fittedHeight=Math.ceil(height * scale);
      root.style.overflow='hidden';
      root.style.height=fittedHeight+'px';
      window.parent.postMessage({channel:channel, frameId:frameId, height:fittedHeight}, '*');
    }
    window.addEventListener('load', function(){ requestAnimationFrame(fit); });
    window.addEventListener('resize', fit);
    requestAnimationFrame(fit);
  })();</script>`;
  return /<\/head\s*>/i.test(html)
    ? html.replace(/<\/head\s*>/i, `${script}</head>`)
    : `${script}${html}`;
}

interface EmbeddedHtmlIframeProps extends IframeHTMLAttributes<HTMLIFrameElement> {
  src: string;
  fitLocalHtml: boolean;
}

function EmbeddedHtmlIframe({ src, fitLocalHtml, className, height, ...props }: EmbeddedHtmlIframeProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frameId = useId();
  const internalPath = src.startsWith('/api/v1/') ? src : null;
  const [signedSource, setSignedSource] = useState<{ src: string; url: string } | null>(null);
  const [loadedDocument, setLoadedDocument] = useState<{ src: string; html: string } | null>(null);
  const [reportedHeight, setReportedHeight] = useState<{ src: string; height: number } | null>(null);
  // A paired machine's port won't serve a frame, so its documents load through the API.
  const machineDocument = Boolean(internalPath && getMachineApiBase());
  const inlineDocument = fitLocalHtml || machineDocument;
  const srcDoc = inlineDocument && loadedDocument?.src === src ? loadedDocument.html : undefined;
  const fittedHeight = reportedHeight?.src === src ? reportedHeight.height : undefined;

  useEffect(() => {
    if (!internalPath || machineDocument) return;
    let cancelled = false;
    void appendHmacToUrl(internalPath).then((url) => {
      if (!cancelled) setSignedSource({ src: internalPath, url });
    });
    return () => { cancelled = true; };
  }, [internalPath, machineDocument]);

  useEffect(() => {
    if (!inlineDocument) return;
    const controller = new AbortController();
    const content = internalPath
      ? apiClient.getText(internalPath)
      : fetch(src, { signal: controller.signal, credentials: "same-origin" })
        .then((response) => response.ok ? response.text() : Promise.reject(new Error(`Unable to load embedded HTML: ${response.status}`)));
    content
      .then((html) => {
        if (!controller.signal.aborted) setLoadedDocument({ src, html: injectEmbeddedHtmlFitScript(html, frameId) });
      })
      .catch(() => {
        // Keep the normal iframe as a resilient fallback for unavailable files
        // and documents that are not readable through the raw-file endpoint.
      });
    return () => controller.abort();
  }, [inlineDocument, frameId, src, internalPath]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== frameRef.current?.contentWindow || !event.data || typeof event.data !== "object") return;
      const data = event.data as { channel?: string; frameId?: string; height?: unknown };
      if (data.channel !== EMBEDDED_HTML_FIT_MESSAGE || data.frameId !== frameId || typeof data.height !== "number") return;
      if (Number.isFinite(data.height) && data.height > 0) setReportedHeight({ src, height: data.height });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameId, src]);

  const iframeSrc = internalPath
    ? (typeof window === 'undefined' ? internalPath : signedSource?.src === internalPath ? signedSource.url : undefined)
    : src;
  if (!srcDoc && !iframeSrc) return null;
  return (
    <iframe
      ref={frameRef}
      src={srcDoc ? undefined : iframeSrc}
      srcDoc={srcDoc}
      height={fittedHeight ?? height}
      {...props}
      className={`w-full my-2 border-0${className ? ` ${className}` : ""}`}
    />
  );
}

function markdownUrlTransform(url: string) {
  if (url.startsWith("sketch://") || url.startsWith("design://") || APP_REF_RE.test(url)) return url;
  if (/^data:image\//i.test(url)) return url;
  if (url.startsWith("file://")) return url;
  return defaultUrlTransform(url);
}

const MarkdownBlockView = memo(function MarkdownBlockView({ text, start, components }: { text: string; start: number; components: Components }) {
  const rehypePlugins = useMemo(
    () => (start === 0 ? MARKDOWN_REHYPE_PLUGINS : [...MARKDOWN_REHYPE_PLUGINS, [rehypeShiftPositions, start]] as typeof MARKDOWN_REHYPE_PLUGINS),
    [start],
  );
  return (
    <ReactMarkdown
      remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={markdownUrlTransform}
    >
      {text}
    </ReactMarkdown>
  );
});

/** The same elements as the whole text rendered at once, block by block. */
function StreamingMarkdown({ content, components }: { content: string; components: Components }) {
  const [split] = useState(createMarkdownSplitter);
  const blocks = useMemo(() => split(content), [split, content]);
  return blocks.map((block, index) => (
    <Fragment key={index}>
      {index > 0 && "\n"}
      <MarkdownBlockView text={block.text} start={block.start} components={components} />
    </Fragment>
  ));
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ content, streaming = false, renderMode = "compact", onFileClick: onFileClickProp, resolveImageUrl, location: locationProp, onMermaidClick, onImageClick, onD2Click, enableRunCommand, sketchContext: sketchContextProp, sketchRenderMode = "chip", enableHeadingIds, onHeadingLinkClick, comments }: MarkdownRendererProps) {
  const contextFileClick = useContext(FileLinkContext);
  const onFileClick = onFileClickProp ?? contextFileClick;
  // Callers often build `location` and `sketchContext` inline, so each parent
  // render hands over a new object with the same value. Keep them stable by
  // value: otherwise `components` is rebuilt, react-markdown remounts the
  // whole document, and the reader's scroll position is lost.
  const locationKey = locationProp ? JSON.stringify(locationProp) : "";
  const location = useMemo<FileLocation | undefined>(() => (locationKey ? JSON.parse(locationKey) : undefined), [locationKey]);
  const sketchContextKey = sketchContextProp ? JSON.stringify(sketchContextProp) : "";
  const sketchContext = useMemo<MarkdownRendererProps["sketchContext"]>(() => (sketchContextKey ? JSON.parse(sketchContextKey) : undefined), [sketchContextKey]);
  const markdownRootRef = useRef<HTMLDivElement>(null);
  const previewComments = useOptionalPreviewComments();
  const automaticCommentId = useId().replace(/:/g, "");
  const automaticComments = useMemo<MarkdownCommentConfig | undefined>(() => {
    if (!previewComments || !location || location.root.kind !== "task") return undefined;
    const { projectId, path } = location;
    const taskId = location.root.taskId;
    const matchingDrafts = previewComments.drafts.filter(
      (draft) => draft.projectId === projectId && draft.taskId === taskId && draft.filePath === path,
    );
    return {
      previewId: `markdown-${automaticCommentId}`,
      markers: matchingDrafts.map((draft) => ({
        id: draft.id,
        label: previewCommentTaskLabel(previewComments.drafts, draft),
        selector: draft.locator.selector,
        xpath: draft.locator.xpath,
        extraBlocks: draft.locator.extraBlocks,
        locator: draft.locator,
        comment: draft.comment,
      })),
      onAdd: (locator: PreviewCommentLocator, comment: string) => {
        previewComments.addDraft({
          source: "review",
          projectId,
          taskId,
          filePath: path,
          fileName: path.split("/").pop() || path,
          rendererId: "markdown",
          locator,
          comment,
        });
      },
      onUpdate: (id: string, comment: string) => previewComments.updateDraft(id, { comment }),
      onDelete: previewComments.removeDraft,
    };
  }, [automaticCommentId, location, previewComments]);
  const effectiveComments = comments === false ? undefined : comments ?? automaticComments;
  const processedContent = useMemo(() => {
    let out = normalizeStrongEmphasis(content);
    out = convertLatexDelimiters(out);
    out = preprocessInlineCodeUrls(out);
    out = preprocessAppUrls(out);
    if (sketchContext) out = preprocessSketchUrls(out);
    return out;
  }, [content, sketchContext]);
  // Custom renderer function identities must stay stable while markdown is
  // streaming. If `components` is rebuilt for every content chunk,
  // react-markdown treats images, code blocks, diagrams, and iframes as new
  // component types and remounts them, producing visible blank/full flashes.
  // Source annotations still need the latest markdown, so read it through a
  // render-time ref instead of closing over it in the component map.
  const processedContentRef = useRef(processedContent);
  // eslint-disable-next-line react-hooks/refs
  processedContentRef.current = processedContent;
  // Resolve file-relative resources through the adapter selected by location.
  // Without a location, references retain the browser's default behavior.
  const resourceSrcResolver = useMemo(
    () => (src: string) => resolveFileReference(location, src),
    [location],
  );
  // Slugger must reset every render: react-markdown calls heading components
  // in document order, so a per-render slugger sees each heading once and
  // produces GitHub-style `-1`, `-2` suffixes for repeats. We hold it in a
  // ref so the memoized `components` closure can read fresh state without
  // invalidating the memo. Mutating a ref during render is normally a smell;
  // here it's a documented "render cache reset" pattern.
  const sluggerRef = useRef<(text: string) => string>(createSlugger());
  // eslint-disable-next-line react-hooks/refs
  sluggerRef.current = createSlugger();
  const isDocument = renderMode === "document";
  const components = useMemo((): Components => {
    const slug = (children: React.ReactNode, fallback: string | undefined) => {
      if (fallback) return fallback;
      if (!enableHeadingIds) return undefined;
      return sluggerRef.current(extractText(children));
    };
    const source = (node: unknown) => sourceForMarkdownNode(node, processedContentRef.current);
    return ({
        h1: ({ children, node, ...props }) => (
          <h1 data-grove-markdown-source={source(node)} id={slug(children, props.id)} className={isDocument ? "text-3xl leading-tight font-bold text-[var(--color-text)] mt-10 mb-4 first:mt-0 scroll-mt-6" : "text-xl font-bold text-[var(--color-text)] mt-4 mb-2 first:mt-0 scroll-mt-4"}>{children}</h1>
        ),
        h2: ({ children, node, ...props }) => (
          <h2 data-grove-markdown-source={source(node)} id={slug(children, props.id)} className={isDocument ? "text-[28px] leading-tight font-bold text-[var(--color-text)] mt-7 mb-3 first:mt-0 scroll-mt-6" : "text-lg font-semibold text-[var(--color-text)] mt-3 mb-2 scroll-mt-4"}>{children}</h2>
        ),
        h3: ({ children, node, ...props }) => (
          <h3 data-grove-markdown-source={source(node)} id={slug(children, props.id)} className={isDocument ? "text-2xl leading-snug font-bold text-[var(--color-text)] mt-7 mb-2 scroll-mt-6" : "text-base font-semibold text-[var(--color-text)] mt-3 mb-1 scroll-mt-4"}>{children}</h3>
        ),
        h4: ({ children, node, ...props }) => (
          <h4 data-grove-markdown-source={source(node)} id={slug(children, props.id)} className={isDocument ? "text-xl leading-7 font-bold text-[var(--color-text)] mt-4 mb-2 scroll-mt-6" : "text-sm font-medium text-[var(--color-text)] mt-2 mb-1 scroll-mt-4"}>{children}</h4>
        ),
        h5: ({ children, ...props }) => (
          <h5 id={slug(children, props.id)} className="text-xs font-semibold text-[var(--color-text)] mt-2 mb-1 scroll-mt-4">{children}</h5>
        ),
        h6: ({ children, ...props }) => (
          <h6 id={slug(children, props.id)} className="text-xs font-medium text-[var(--color-text-muted)] mt-2 mb-1 scroll-mt-4">{children}</h6>
        ),
        p: ({ children, node }) => (
          <p data-grove-markdown-source={source(node)} className={isDocument ? "text-[17px] leading-7 text-[var(--color-text)] mb-4 last:mb-0 [li>&]:mb-0 [li>&:first-child]:inline break-words" : "text-sm text-[var(--color-text)] mb-2 last:mb-0 [li>&]:mb-0 [li>&:first-child]:inline break-words"}>{children}</p>
        ),
        ul: ({ children, node }) => (
          <ul data-grove-markdown-source={source(node)} className={isDocument ? "list-disc list-outside text-[17px] leading-7 text-[var(--color-text)] mb-4 ml-7 space-y-1" : "list-disc list-inside text-sm text-[var(--color-text)] mb-2 ml-2 space-y-0.5"}>{children}</ul>
        ),
        ol: ({ children, node, start }) => (
          <ol start={start} data-grove-markdown-source={source(node)} className={isDocument ? "list-decimal list-outside text-[17px] leading-7 text-[var(--color-text)] mb-4 ml-7 space-y-1" : "list-decimal list-outside text-sm text-[var(--color-text)] mb-2 ml-2 space-y-0.5"}>{children}</ol>
        ),
        li: ({ children }) => (
          <li className={isDocument ? "text-[17px] leading-8 text-[var(--color-text)] break-words" : "text-sm text-[var(--color-text)] break-words"}>{children}</li>
        ),
        a: ({ href, children }) => {
          // sketch:// chip — render first so bare sketch URLs never fall
          // through to the file-path heuristic or the plain link renderer.
          if (sketchContext && href && href.startsWith("sketch://")) {
            const id = href.slice("sketch://".length);
            if (SKETCH_ID_RE.test(id)) {
              if (sketchRenderMode === "image") {
                return (
                  <SketchImage
                    projectId={sketchContext.projectId}
                    taskId={sketchContext.taskId}
                    sketchId={id}
                    fallbackText={extractText(children) || href}
                    onImageClick={onImageClick}
                  />
                );
              }
              return (
                <SketchChip
                  projectId={sketchContext.projectId}
                  taskId={sketchContext.taskId}
                  sketchId={id}
                />
              );
            }
          }
          const appId = href?.match(APP_REF_RE)?.[1];
          if (appId) return <AppCard id={appId} />;
          const designRef = sketchContext && href ? parseDesignRef(href) : null;
          if (sketchContext && designRef) {
            return (
              <DesignChip
                projectId={sketchContext.projectId}
                taskId={sketchContext.taskId}
                design={designRef.design}
                page={designRef.page}
              />
            );
          }
          if (href?.startsWith("#")) {
            return (
              <a
                href={href}
                onClick={(event) => {
                  let targetId = href.slice(1);
                  try {
                    targetId = decodeURIComponent(targetId);
                  } catch {
                    // Keep the literal fragment when it is not valid URI encoding.
                  }
                  if (onHeadingLinkClick?.(targetId)) {
                    event.preventDefault();
                    return;
                  }
                  const target = Array.from(
                    markdownRootRef.current?.querySelectorAll<HTMLElement>("[id]") ?? [],
                  ).find((element) => element.id === targetId);
                  if (!target) return;
                  event.preventDefault();
                  target.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="text-[var(--color-highlight)] hover:underline break-words"
              >
                {children}
              </a>
            );
          }
          // Check if the link href looks like a file path (not an external URL)
          if (onFileClick && href) {
            const parsedHref = parseFileHref(href);
            if (parsedHref) {
              const { filePath, line } = parsedHref;
              // Also check the link text for "file:line" pattern
              const text = extractText(children);
              const textMatch = text.match(FILE_PATH_RE);
              const finalLine = line ?? (textMatch?.[2] ? parseInt(textMatch[2], 10) : undefined);
              const fallback = <MarkdownFileLink href={location ? resourceSrcResolver(href) : href}>{children}</MarkdownFileLink>;
              return (
                <FileChip
                  filePath={filePath}
                  line={finalLine}
                  onClick={() => onFileClick(filePath, finalLine)}
                  fallback={fallback}
                />
              );
            }
          }
          // External http(s) links are routed through the global click
          // interceptor in main.tsx (utils/openExternal.ts), which handles
          // the Tauri-vs-browser split centrally.
          return (
            <MarkdownFileLink href={href && location ? resourceSrcResolver(href) : href ?? ""}>
              {children}
            </MarkdownFileLink>
          );
        },
        strong: ({ children }) => (
          <strong className="font-semibold text-[var(--color-text)]">{children}</strong>
        ),
        em: ({ children }) => (
          <em className="italic">{children}</em>
        ),
        blockquote: ({ children }) => (
          <blockquote className={isDocument ? "border-l-2 border-[var(--color-highlight)] pl-4 my-6 text-[17px] leading-8 text-[var(--color-text-muted)]" : "border-l-2 border-[var(--color-highlight)] pl-3 my-2 text-sm text-[var(--color-text-muted)]"}>
            {children}
          </blockquote>
        ),
        code: ({ className, children }) => {
          const text = extractText(children);
          // Auto-linkify any code span whose content is a bare http(s) URL —
          // even if the agent injected whitespace/newlines inside the
          // backticks, which would otherwise push it into the block branch
          // below. We collapse internal whitespace to reconstruct the URL.
          const collapsed = text.replace(/\s+/g, "");
          if (!className?.startsWith("language-") && /^https?:\/\/\S+$/.test(collapsed)) {
            // Click handling is done by the global interceptor.
            return (
              <a
                href={collapsed}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--color-highlight)] hover:underline break-all cursor-pointer font-mono text-xs"
              >
                {collapsed}
              </a>
            );
          }
          const isBlock = className?.startsWith("language-") || text.includes("\n");
          if (isBlock) {
            if (className === "language-mermaid") {
              return <MermaidBlock code={text} onPreviewClick={onMermaidClick} />;
            }
            if (className === "language-d2") {
              return <D2Block code={text} onPreviewClick={onD2Click} />;
            }
            const language = className?.replace(/^language-/, "");
            return <CodeBlock code={text.replace(/\n$/, "")} language={language} enableRunCommand={enableRunCommand} />;
          }
          // Check if inline code looks like a file path
          if (onFileClick) {
            const match = text.match(FILE_PATH_RE);
            if (match) {
              const filePath = match[1];
              const line = match[2] ? parseInt(match[2], 10) : undefined;
              const fallback = (
                <code className="px-1 py-0.5 rounded bg-[var(--color-bg-tertiary)] text-[var(--color-highlight)] text-xs font-mono break-all">
                  {children}
                </code>
              );
              return (
                <FileChip
                  filePath={filePath}
                  line={line}
                  onClick={() => onFileClick(filePath, line)}
                  fallback={fallback}
                />
              );
            }
          }
          return (
            <code className="px-1 py-0.5 rounded bg-[var(--color-bg-tertiary)] text-[var(--color-highlight)] text-xs font-mono break-all">
              {children}
            </code>
          );
        },
        pre: ({ children }) => {
          return <>{children}</>;
        },
        img: ({ src, alt }) => {
          if (!src) return null;
          // Caller-supplied resolver wins (e.g. TaskChat uses this to keep
          // image rendering behavior stable across task scopes). When the
          // caller doesn't provide one, resolve through the file's source.
          const resolved = resolveImageUrl
            ? resolveImageUrl(src)
            : location
            ? resourceSrcResolver(src)
            : src;
          return (
            <MarkdownImage src={resolved} alt={alt ?? ""} onImageClick={onImageClick} />
          );
        },
        iframe: ({ src, sandbox, referrerPolicy, ...props }) => {
          // rehype-sanitize has already stripped non-allowlisted attributes and
          // rejected non-http(s) src schemes. The authored sandbox is only
          // honoured where it cannot grant Grove's origin (see
          // markdownIframeSandbox); file-relative src values resolve through
          // the location when one is available.
          const rawSrc = src?.trim() ?? "";
          const resolvedSrc = location ? resourceSrcResolver(rawSrc) : rawSrc;
          const unresolvedRelativeSrc =
            !isAbsoluteFileReference(rawSrc) &&
            (!location || resolvedSrc === rawSrc);
          if (!rawSrc || unresolvedRelativeSrc) {
            return (
              <div
                role="alert"
                className="my-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 text-xs text-[var(--color-text-muted)]"
              >
                Embedded resource unavailable
              </div>
            );
          }
          return (
            <EmbeddedHtmlIframe
              src={resolvedSrc}
              fitLocalHtml={Boolean(location && !isAbsoluteFileReference(rawSrc) && /\.html?(?:[?#]|$)/i.test(rawSrc))}
              sandbox={markdownIframeSandbox(resolvedSrc, sandbox)}
              referrerPolicy={referrerPolicy ?? "no-referrer"}
              {...props}
            />
          );
        },
        hr: () => (
          <hr className="border-[var(--color-border)] my-3" />
        ),
        table: ({ children }) => (
          <div className="overflow-x-auto my-2">
            <table className="w-full text-sm border-collapse border border-[var(--color-border)]">
              {children}
            </table>
          </div>
        ),
        thead: ({ children }) => (
          <thead className="bg-[var(--color-bg-tertiary)]">{children}</thead>
        ),
        th: ({ children }) => (
          <th className="border border-[var(--color-border)] px-3 py-1.5 text-left text-xs font-semibold text-[var(--color-text)]">
            {children}
          </th>
        ),
        td: ({ children }) => (
          <td className="border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text)]">
            {children}
          </td>
        ),
        input: ({ checked, ...props }) => {
          if (props.type === "checkbox") {
            return (
              <span className={`inline-block mr-1.5 ${checked ? "text-[var(--color-success)]" : "text-[var(--color-text-muted)]"}`}>
                {checked ? "✓" : "○"}
              </span>
            );
          }
          return <input {...props} />;
        },
    });
  }, [onFileClick, resolveImageUrl, location, resourceSrcResolver, onMermaidClick, onImageClick, onD2Click, enableRunCommand, sketchContext, sketchRenderMode, enableHeadingIds, onHeadingLinkClick, isDocument]);

  const rendered = (
    <div
      ref={markdownRootRef}
      className={isDocument ? "markdown-document-preview mx-auto max-w-[78rem]" : undefined}
      onCopy={(event) => copySelectedMarkdown(event, markdownRootRef.current)}
    >
      {streaming
        ? <StreamingMarkdown content={processedContent} components={components} />
        : <MarkdownBlockView text={processedContent} start={0} components={components} />}
    </div>
  );
  return effectiveComments
    ? <MarkdownCommentHost previewComment={effectiveComments}>{rendered}</MarkdownCommentHost>
    : rendered;
});
