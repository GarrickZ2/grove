import { useCallback, useState, type ReactNode } from "react";
import { apiAt } from "../../api/client";
import { ConfirmDialog } from "../../components/Dialogs";
import { DialogShell } from "../../components/ui/DialogShell";
import type { BlitzSessionAction } from "./blitzContext";
import type { BlitzItem } from "./blitzModel";
import { dropSession, reloadTask, setTitle } from "./blitzStore";

type Asked =
  | { kind: "rename"; item: BlitzItem; name: string; error: string | null }
  | { kind: "delete"; item: BlitzItem }
  | { kind: "failed"; item: BlitzItem; action: "archive" | "delete"; error: string };

const messageOf = (error: unknown, fallback: string) => (error as { message?: string })?.message || fallback;

interface SessionActionsProps {
  /** Where to reach a Session's machine; null for the one shown. */
  baseOf: (item: BlitzItem) => string | null;
  /** The Session was archived or deleted: whatever showed it moves on. */
  onGone: (item: BlitzItem) => void;
}

/** Rename, archive and delete a Session on its own machine, with the dialogs they ask in. */
export function useSessionActions({ baseOf, onGone }: SessionActionsProps): { act: (item: BlitzItem, action: BlitzSessionAction) => void; dialogs: ReactNode } {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [pending, setPending] = useState(false);

  const at = useCallback((item: BlitzItem) => ({
    client: apiAt(baseOf(item)),
    path: `/api/v1/projects/${encodeURIComponent(item.projectId)}/tasks/${encodeURIComponent(item.taskId)}/chats/${encodeURIComponent(item.chatId)}`,
  }), [baseOf]);

  // The row goes at once; the Task is read again after, for the Sessions it had spawned go with it.
  const remove = useCallback(async (item: BlitzItem, action: "archive" | "delete") => {
    const { client, path } = at(item);
    dropSession(item.key);
    try {
      await (action === "archive" ? client.post(`${path}/archive`, {}) : client.delete(`${path}?scope=grove`));
      onGone(item);
    } catch (error) {
      setAsked({ kind: "failed", item, action, error: messageOf(error, "Please try again.") });
    }
    void reloadTask(item.projectId, item.taskId, item.taskName, item.machineKey).catch(() => undefined);
  }, [at, onGone]);

  const act = useCallback((item: BlitzItem, action: BlitzSessionAction) => {
    if (action === "archive") void remove(item, "archive");
    else setAsked(action === "rename" ? { kind: "rename", item, name: item.title, error: null } : { kind: "delete", item });
  }, [remove]);

  const saveName = async () => {
    if (asked?.kind !== "rename" || pending || !asked.name.trim()) return;
    const { item } = asked;
    const title = asked.name.trim();
    const { client, path } = at(item);
    setPending(true);
    try {
      await client.patch(path, { title });
      setTitle(item.key, title);
      setAsked(null);
    } catch (error) {
      setAsked({ ...asked, error: messageOf(error, "Could not rename. Please try again.") });
    }
    setPending(false);
  };

  const close = () => setAsked(null);
  const dialogs = <>
    {asked?.kind === "rename" && <DialogShell isOpen onClose={close}>
      <form className="orbit-rename-dialog" onSubmit={(event) => { event.preventDefault(); void saveName(); }}>
        <h2>Rename session</h2>
        <input aria-label="Name" value={asked.name} onChange={(event) => setAsked({ ...asked, name: event.target.value })} onFocus={(event) => event.target.select()} autoFocus />
        {asked.error && <p role="alert" className="blitz-rename-error">{asked.error}</p>}
        <div><button type="button" onClick={close}>Cancel</button><button type="submit" disabled={!asked.name.trim() || pending}>Save</button></div>
      </form>
    </DialogShell>}
    {asked?.kind === "delete" && <ConfirmDialog isOpen title="Delete session" message={`Delete “${asked.item.title}” from Grove? This cannot be undone.`} confirmLabel="Delete" variant="danger" onCancel={close} onConfirm={() => { close(); void remove(asked.item, "delete"); }} />}
    {asked?.kind === "failed" && <ConfirmDialog isOpen title={`Could not ${asked.action} session`} message={`“${asked.item.title}”: ${asked.error}`} confirmLabel="Try again" variant="warning" onCancel={close} onConfirm={() => { close(); void remove(asked.item, asked.action); }} />}
  </>;
  return { act, dialogs };
}
