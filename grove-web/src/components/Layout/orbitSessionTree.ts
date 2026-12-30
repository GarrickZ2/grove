// Sessions an Agent spawned live under the Session that spawned them; the ones
// the user started stay at the top of their task. Pure helpers so the sidebar
// stays a renderer.

export interface TreeSession {
  id: string;
  parent_id?: string;
}

export interface SessionTree<T extends TreeSession> {
  roots: T[];
  children: Map<string, T[]>;
}

/** Group a task's Sessions under their parents, keeping the list's order at every level. */
export function buildSessionTree<T extends TreeSession>(sessions: T[]): SessionTree<T> {
  const ids = new Set(sessions.map((s) => s.id));
  const roots: T[] = [];
  const children = new Map<string, T[]>();
  for (const session of sessions) {
    const parent = session.parent_id;
    // A Session whose parent is gone (archived elsewhere, older data) shows at the top.
    if (parent && parent !== session.id && ids.has(parent)) {
      const list = children.get(parent) ?? [];
      list.push(session);
      children.set(parent, list);
    } else {
      roots.push(session);
    }
  }
  return { roots, children };
}

/** Every Session below `id`, depth first. */
export function descendantsOf<T extends TreeSession>(tree: SessionTree<T>, id: string): T[] {
  const out: T[] = [];
  const seen = new Set<string>([id]);
  const walk = (parent: string) => {
    for (const child of tree.children.get(parent) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      walk(child.id);
    }
  };
  walk(id);
  return out;
}

export interface RoutineSession extends TreeSession {
  pinned?: boolean;
  updated_at?: string;
  created_at: string;
  routine?: { id: string; name: string };
}

export type SessionEntry<T> =
  | { kind: "session"; session: T }
  /** The runs of one Routine, the latest first. */
  | { kind: "routine"; routine: { id: string; name: string }; runs: T[] };

/**
 * One entry per Routine for the Sessions its runs created, where its first one
 * is listed. Runs that are pinned, or have something going on, stay on their own.
 */
export function foldRoutines<T extends RoutineSession>(sessions: T[], isLive: (session: T) => boolean): SessionEntry<T>[] {
  const activeAt = (session: T) => Date.parse(session.updated_at ?? session.created_at) || 0;
  const routines = new Map<string, Extract<SessionEntry<T>, { kind: "routine" }>>();
  const entries: SessionEntry<T>[] = [];
  for (const session of sessions) {
    const { routine } = session;
    if (!routine || session.pinned || isLive(session)) {
      entries.push({ kind: "session", session });
      continue;
    }
    const known = routines.get(routine.id);
    if (known) { known.runs.push(session); continue; }
    const entry = { kind: "routine" as const, routine, runs: [session] };
    routines.set(routine.id, entry);
    entries.push(entry);
  }
  for (const entry of routines.values()) entry.runs.sort((a, b) => activeAt(b) - activeAt(a));
  return entries;
}

export type SessionIndicator = "waiting" | "busy" | "connecting" | "completed" | null;

const RANK: Record<Exclude<SessionIndicator, null>, number> = { waiting: 4, busy: 3, connecting: 2, completed: 1 };

/** The indicator a collapsed parent shows for everything below it: the most urgent one. */
export function strongestIndicator(indicators: SessionIndicator[]): SessionIndicator {
  let best: SessionIndicator = null;
  for (const indicator of indicators) {
    if (indicator && (!best || RANK[indicator] > RANK[best])) best = indicator;
  }
  return best;
}

