import type { GroveMetaEnvelope } from "../../../utils/groveMeta";
import { buildGroveMetaTag } from "../../../utils/groveMeta";
import { resolveAgentIcon } from "../../../utils/agentIcon";

/*
 * What an inline chip shows. The composer, a sent message and a prompt loaded
 * back for editing all describe their chips with a `ChipSpec` and draw them
 * with `ChipContent`, so a chip looks the same before and after sending.
 */

export type ChipIcon =
  | { kind: "agent"; agent: string }
  | { kind: "file"; name: string; isDir: boolean; favIconUrl?: string }
  | { kind: "favicon"; url: string }
  | { kind: "project"; id: string }
  | { kind: "task" }
  | { kind: "sketch" }
  | { kind: "attachment" };

export interface ChipSpec {
  icon?: ChipIcon;
  /** What the chip does with its target, e.g. "Send To". */
  verb?: string;
  label: string;
  title?: string;
  /** Opened when the chip is clicked in a sent message. */
  url?: string;
}

const MAX_LABEL = 40;

/** A long page title or path must not stretch the bubble. */
export function clipChipLabel(label: string): string {
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL).trimEnd()}…` : label;
}

/** A mentioned file, folder, project, Task or Sketch. */
export interface FileMention {
  path: string;
  label?: string;
  category?: string;
  isDir?: boolean;
  projectId?: string;
  favIconUrl?: string;
}

export const MENTION_FILE = "mention_file";

export function fileChipSpec(file: FileMention): ChipSpec {
  const { path, label, category, isDir = false, projectId, favIconUrl } = file;
  const name = path.split("/").filter(Boolean).pop() || path;
  const icon: ChipIcon =
    category === "Project Root" && projectId ? { kind: "project", id: projectId }
    : category === "Task" ? { kind: "task" }
    : category === "Sketch" ? { kind: "sketch" }
    // `.link.json` is Grove's link sentinel: a linked file, not any JSON.
    : { kind: "file", name: name.toLowerCase().endsWith(".link.json") ? "link.json" : name, isDir, favIconUrl };
  return { icon, label: label || (isDir ? path : name), title: path };
}

/** The envelope a file chip is sent as. The Agent reads the same words as before: `Name(path)` or the path. */
export function fileMentionTag({ path, label, category, isDir, projectId, favIconUrl }: FileMention): string {
  return buildGroveMetaTag(MENTION_FILE, {
    path,
    ...(label && label !== path ? { label } : {}),
    ...(category ? { category } : {}),
    ...(isDir ? { is_dir: true } : {}),
    ...(projectId ? { project_id: projectId } : {}),
    ...(favIconUrl ? { fav_icon: favIconUrl } : {}),
  }, label && label !== path ? `${label}(${path})` : path);
}

const text = (value: unknown): string => typeof value === "string" ? value : "";

/** A short name for an envelope nothing else describes; never the text written for the Agent. */
export function envelopeLabel({ type, data }: GroveMetaEnvelope): string {
  const named = [data.name, data.title, data.label, data.path, data.sender_name].map(text).find(Boolean);
  if (named) return named;
  const words = type.replace(/^plugin:[^/]+\//, "").replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Attached context";
}

/** The chip an inline mention envelope is drawn as; null for any other envelope. */
export function mentionChipSpec(envelope: GroveMetaEnvelope): ChipSpec | null {
  if (envelope.v !== 1) return null;
  const { data } = envelope;
  const agent = text(data.agent);
  const icon: ChipIcon | undefined = agent ? { kind: "agent", agent } : undefined;
  switch (envelope.type) {
    case MENTION_FILE: {
      const path = text(data.path);
      return path ? fileChipSpec({
        path,
        label: text(data.label),
        category: text(data.category),
        isDir: data.is_dir === true,
        projectId: text(data.project_id),
        favIconUrl: text(data.fav_icon) || undefined,
      }) : null;
    }
    case "mention_spawn":
      return { icon, verb: "Spawn", label: resolveAgentIcon(agent).label || agent };
    case "mention_send": {
      const name = envelopeLabel(envelope);
      return { icon, verb: "Send To", label: name, title: text(data.duty) ? `${name} — ${text(data.duty)}` : undefined };
    }
    case "mention_reply":
      return { icon, verb: "Reply To", label: envelopeLabel(envelope) };
    case "mention_chat_history":
      return { icon, verb: "Share History", label: envelopeLabel(envelope), title: text(data.file) || undefined };
    case "browser_tab": {
      const url = text(data.url);
      const title = text(data.title) || url;
      return { icon: { kind: "favicon", url }, label: title, title: `${title} (${url})`, url };
    }
    default:
      return null;
  }
}

export interface PromptTokens {
  /** Slash commands the Agent offers. */
  commands?: ReadonlySet<string>;
  /** Labels of the message's attachments, referred to as `[label]`. */
  attachments?: ReadonlySet<string>;
}

export type PromptPiece =
  | { kind: "text"; text: string }
  | { kind: "command"; name: string; raw: string }
  | { kind: "attachment"; label: string; raw: string };

/** Find the `/commands` and `[attachment]` references a chip was typed as. */
export function promptPieces(value: string, { commands, attachments }: PromptTokens): PromptPiece[] {
  const pieces: PromptPiece[] = [];
  let from = 0;
  for (const match of value.matchAll(/(^|\s)(\/([^\s/]+))(?=\s|$)|\[([^[\]\n]+)\]/g)) {
    const [whole, before = "", typed, command, reference] = match;
    const raw = typed ?? whole;
    const piece: PromptPiece | null =
      command && commands?.has(command) ? { kind: "command", name: command, raw }
      : reference && attachments?.has(reference) ? { kind: "attachment", label: reference, raw }
      : null;
    if (!piece) continue;
    const start = match.index + before.length;
    if (start > from) pieces.push({ kind: "text", text: value.slice(from, start) });
    pieces.push(piece);
    from = start + raw.length;
  }
  if (from < value.length) pieces.push({ kind: "text", text: value.slice(from) });
  return pieces;
}

export function promptPieceSpec(piece: Exclude<PromptPiece, { kind: "text" }>): ChipSpec {
  return piece.kind === "command"
    ? { label: `/${piece.name}` }
    : { icon: { kind: "attachment" }, label: piece.label };
}
