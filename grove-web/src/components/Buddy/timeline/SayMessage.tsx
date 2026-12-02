import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Plus, Reply, SmilePlus } from "lucide-react";
import { MarkdownRenderer } from "../../ui/MarkdownRenderer";
import { splitBubbles } from "./messageBubbles";
import type { SayRow } from "./buddyTimelineState";
import { EmojiPicker } from "./EmojiPicker";
import "./say.css";

/** One bubble's words; a message of "✓ Thing → result" lines reads as a receipt. */
function SayText({ text, children }: { text: string; children?: ReactNode }) {
  const bubbles = useMemo(() => splitBubbles(text), [text]);
  if (bubbles.length === 1 && bubbles[0].kind === "receipt") {
    return <ul className="buddy-bubble buddy-receipt">{bubbles[0].items.map((item, line) => <li key={line}><Check size={13} aria-hidden /><span><strong>{item.label}</strong>{item.result && <> → {item.result}</>}</span></li>)}{children && <li className="buddy-receipt-choices">{children}</li>}</ul>;
  }
  return <div className="buddy-bubble"><MarkdownRenderer content={text} />{children}</div>;
}

const CARD_MAX_HEIGHT = 720;

/** The page's theme attribute, re-read whenever the user switches theme. */
function subscribeTheme(change: () => void) {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
  return () => observer.disconnect();
}
const themeSnapshot = () => `${document.documentElement.dataset.theme ?? ""}|${document.documentElement.getAttribute("style") ?? ""}|${document.documentElement.className}`;

/** The theme as card variables, read from the page so cards follow light and dark. */
function cardTheme(): string {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const fg = read("--color-text", "#18181b"), bg = read("--color-bg", "#ffffff");
  const muted = read("--color-text-muted", "#71717a"), line = read("--color-border", "#e4e4e7");
  return `--card-fg:${fg};--card-bg:${bg};--card-muted:${muted};--card-line:${line};--card-soft:color-mix(in oklab,${fg} 6%,${bg});--card-accent:${read("--color-highlight", "#d97706")};`;
}

/** The card's page: its HTML in a frame with no network, sized to its content. */
function cardDocument(html: string, theme: string, id: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:"><style>:root{${theme}color-scheme:light dark}html,body{margin:0;overflow:hidden;background:var(--card-bg);color:var(--card-fg);font:14px/1.5 Inter,-apple-system,"PingFang SC",system-ui,sans-serif}svg{fill:currentColor}</style></head><body>${html}<script>(function(){var post=function(){parent.postMessage({groveCard:${JSON.stringify(id)},height:Math.ceil(document.documentElement.getBoundingClientRect().height)},"*")};new ResizeObserver(post).observe(document.documentElement);addEventListener("load",post);post()})()</script></body></html>`;
}

/** A card the Buddy drew. It runs sandboxed, with an opaque origin and no network. */
export function SayCard({ id, html, title }: { id: string; html: string; title?: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const themeKey = useSyncExternalStore(subscribeTheme, themeSnapshot);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the theme attributes are what change the variables
  const doc = useMemo(() => cardDocument(html, cardTheme(), id), [html, id, themeKey]);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data as { groveCard?: string; height?: unknown } | null;
      if (data?.groveCard === id && typeof data.height === "number") setHeight(Math.min(CARD_MAX_HEIGHT, Math.max(40, data.height)));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [id]);
  return <figure className="buddy-say-card">
    {title && <figcaption className="buddy-say-card-title">{title}</figcaption>}
    <iframe ref={frame} title={title || "Card"} sandbox="allow-scripts" srcDoc={doc} style={{ height }} />
  </figure>;
}

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "✅"];

/** Hovering a message offers a reaction and a reply. The smile opens a quick row; its + opens every emoji. */
function MessageTools({ reacted, onReact, onReply }: { reacted?: string; onReact?: (emoji: string | null) => void; onReply?: () => void }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<HTMLElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const smile = useRef<HTMLButtonElement>(null);
  const pick = (emoji: string) => { onReact?.(emoji === reacted ? null : emoji); setOpen(false); setFull(null); };
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("pointerdown", outside); };
  }, [open]);
  return <div ref={box} className={`buddy-message-tools${open || full ? " is-open" : ""}`}>
    {onReact && <button ref={smile} type="button" aria-label="React" title="React" aria-expanded={open || !!full} onClick={() => { setFull(null); setOpen(!open); }}><SmilePlus aria-hidden="true" /></button>}
    {onReply && <button type="button" aria-label="Reply" title="Reply" onClick={onReply}><Reply aria-hidden="true" /></button>}
    {open && <div className="buddy-reaction-picker" role="menu" aria-label="Reactions">
      {QUICK_REACTIONS.map(emoji => <button key={emoji} type="button" role="menuitem" className={emoji === reacted ? "is-picked" : undefined} aria-label={emoji} onClick={() => pick(emoji)}>{emoji}</button>)}
      <button type="button" className="is-more" aria-label="All reactions" onClick={() => { setOpen(false); setFull(smile.current); }}><Plus aria-hidden="true" /></button>
    </div>}
    {full && <EmojiPicker anchor={full} onPick={pick} onClose={() => setFull(null)} />}
  </div>;
}

/**
 * A message the Buddy sent with `say`. Its choices answer for the user with a
 * tap while nothing has been said since; the one picked stays marked.
 */
export function SayMessage({ row, active, picked, onChoose, reacted, onReact, onReply }: { row: SayRow; active: boolean; picked?: string; onChoose?: (choice: string) => void; reacted?: string; onReact?: (emoji: string | null) => void; onReply?: () => void }) {
  if (!row.text && !row.card) return null;
  // Choices sit in the bubble they answer, as a person's message with buttons would.
  const choices = row.choices.length > 0 ? <div className="buddy-choices" role="group" aria-label="Replies">
    {row.choices.map(choice => <button key={choice} type="button" className={`buddy-choice${picked === choice ? " is-picked" : ""}`} disabled={!active || !onChoose} onClick={() => onChoose?.(choice)}>{choice}</button>)}
  </div> : null;
  return <div className="buddy-assistant-message buddy-say">
    <div className="buddy-bubbles">
      {row.text && <div className={`buddy-say-line${reacted ? " is-reacted" : ""}`}>
        <div className={`buddy-say-bubble${choices ? " has-choices" : ""}`}><SayText text={row.text}>{choices}</SayText>
          {reacted && <button type="button" className="buddy-reaction is-mine" aria-label={`You reacted ${reacted}. Remove`} onClick={() => onReact?.(null)}>{reacted}</button>}</div>
        {(onReact || onReply) && <MessageTools reacted={reacted} onReact={onReact} onReply={onReply} />}
      </div>}
      {row.card && <SayCard id={row.id} html={row.card.html} title={row.card.title} />}
      {!row.text && choices}
    </div>
  </div>;
}
