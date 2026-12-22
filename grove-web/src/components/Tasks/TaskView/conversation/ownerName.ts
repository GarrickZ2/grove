import type { SessionOwner } from "../../../../api/tasks";

const NAMES: Record<string, string> = {
  desktop: "the Grove desktop app",
  remote: "Grove Remote",
  web: "Grove Web",
};

/** The Grove that runs a Session, e.g. "Grove Remote · port 3900"; null when it doesn't say. */
export function ownerName(owner: SessionOwner | null | undefined): string | null {
  const name = owner?.kind ? NAMES[owner.kind] : undefined;
  if (!name) return owner?.port ? `another Grove · port ${owner.port}` : null;
  return owner?.port ? `${name} · port ${owner.port}` : name;
}
