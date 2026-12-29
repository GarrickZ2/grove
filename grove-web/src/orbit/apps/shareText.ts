import type { AppAccessItem, AppRole, AppSharing, Grant, SharedAccess } from "../../api/apps";

const REACH = { none: "", own: "their own", all: "all" } as const;

/** "See all, change their own", for one table or the files. */
export function grantText({ read, write }: Grant): string {
  if (write === "none") return `See ${REACH[read]}`;
  if (read === write) return `See and change ${REACH[read]}`;
  return `See ${REACH[read]}, change ${REACH[write]}`;
}

/** What a role can touch, a line each, with the folders the user shares. */
export function roleLines(role: AppRole, shared: SharedAccess[] = []): { name: string; text: string }[] {
  const lines = role.tables.map((table) => ({ name: table.name, text: grantText(table) }));
  if (role.files.read !== "none") lines.push({ name: "Files", text: grantText(role.files) });
  for (const { kind, name } of shared) {
    const level = kind === "folder" ? role.folders[name] : undefined;
    if (level) lines.push({ name, text: grantText({ read: "all", write: level === "write" ? "all" : "none" }) });
  }
  return lines;
}

const isSame = (a: Pick<SharedAccess, "kind" | "name" | "value">, b: SharedAccess) => a.kind === b.kind && a.name === b.name && a.value === b.value;

/** Whether the user can share this item now. */
export const canShare = (item: AppAccessItem) => item.share !== null && item.state === "allowed";

/** What stays shared from the release before: the same folder or host, for no more than the user agreed to. */
export function startingAccess(access: AppAccessItem[], { access: before }: AppSharing): SharedAccess[] {
  return access.flatMap(({ kind, name, value, share, state }) => {
    const agreed = before.find((item) => isSame({ kind, name, value }, item));
    if (!agreed || !share || state !== "allowed" || (share === "write" && agreed.level === "read")) return [];
    return [{ kind, name, value, level: share }];
  });
}

/** The roles to start from: the ones let in before, or all of them the first time or when none of those is left. */
export function startingRoles({ roles, allowed, releasedAt }: AppSharing): string[] {
  const names = roles.map((role) => role.name);
  const before = releasedAt ? names.filter((name) => allowed.includes(name)) : [];
  return before.length ? before : names;
}
