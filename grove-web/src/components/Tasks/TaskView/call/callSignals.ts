// What the Session tells the voice line during a call. Pure, so it's testable:
// the hook diffs two snapshots and sends what comes out.

export interface CallPermission {
  id: string;
  description: string;
  options: { option_id: string; name: string; kind: string }[];
}

export interface CallSnapshot {
  busy: boolean;
  /** The newest tool call's title while the Agent works. */
  activity: string | null;
  /** The newest unanswered permission request. */
  permission: CallPermission | null;
  /** The Agent's newest reply text. */
  reply: string;
}

/** `context`: the voice line knows it, says nothing. `speak`: it tells the user. */
export type CallSignal = { kind: "context" | "speak"; text: string };

const REPLY_LIMIT = 1500;

export function clip(text: string, limit = REPLY_LIMIT): string {
  const flat = text.replace(/```[\s\S]*?```/g, " [code] ").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/**
 * The voice line and the agent are one assistant to the user, so the news is
 * worded as the line's own work. Progress stays out: each update makes the
 * line think again, and it can read the latest whenever it is asked.
 */
export function callSignals(prev: CallSnapshot, next: CallSnapshot): CallSignal[] {
  const out: CallSignal[] = [];
  if (!prev.busy && next.busy) out.push({ kind: "context", text: "Work on the user's request has started." });
  if (next.permission && next.permission.id !== prev.permission?.id) {
    out.push({
      kind: "speak",
      text: `[Grove] Permission needed before going on: ${clip(next.permission.description, 400)}. Ask the user, then call answer_permission.`,
    });
  }
  if (prev.busy && !next.busy) {
    const reply = clip(next.reply);
    out.push({
      kind: "speak",
      text: reply
        ? `[Grove] Done. Result: ${reply}`
        : "[Grove] Done, with no written result.",
    });
  }
  return out;
}

export type PermissionChoice = "allow_once" | "allow_always" | "deny";

/** The permission option the user's spoken choice stands for. */
export function permissionOption(permission: CallPermission, choice: PermissionChoice) {
  const kinds = choice === "allow_once" ? ["allow_once"] : choice === "allow_always" ? ["allow_always", "allow_once"] : ["reject_once", "reject_always"];
  for (const kind of kinds) {
    const option = permission.options.find((item) => item.kind === kind);
    if (option) return option;
  }
  return null;
}
