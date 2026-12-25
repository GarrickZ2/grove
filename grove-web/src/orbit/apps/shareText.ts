import type { AppRole, AppSharing, Grant } from "../../api/apps";

const REACH = { none: "", own: "their own", all: "all" } as const;

/** "See all, change their own", for one table or the files. */
export function grantText({ read, write }: Grant): string {
  if (write === "none") return `See ${REACH[read]}`;
  if (read === write) return `See and change ${REACH[read]}`;
  return `See ${REACH[read]}, change ${REACH[write]}`;
}

/** What a role can touch, a line each. */
export function roleLines(role: AppRole): { name: string; text: string }[] {
  const lines = role.tables.map((table) => ({ name: table.name, text: grantText(table) }));
  if (role.files.read !== "none") lines.push({ name: "Files", text: grantText(role.files) });
  return lines;
}

/** The roles to start from: the ones let in before, or all of them the first time. */
export function startingRoles({ roles, allowed, releasedAt }: AppSharing): string[] {
  const names = roles.map((role) => role.name);
  return releasedAt ? names.filter((name) => allowed.includes(name)) : names;
}
