import { useCallback, useEffect, useRef, useState } from "react";
import { archiveBuddy, createBuddy, deleteBuddy, getBuddy, listBuddies, pinBuddy, reorderBuddies, type Buddy, type BuddySummary, type CreateBuddyInput } from "../api/buddies";
import { errorMessage } from "../utils/errorMessage";
import { getApiBaseUrl } from "../api/client";
import { readBuddySnapshot } from "../components/Buddy/buddyMachineSnapshot";
import { readBuddyPreference, selectionKey, writeBuddyPreference } from "../components/Buddy/buddyStorage";
import { useBuddyAt } from "../components/Buddy/buddyMachine";
const BUDDIES_CHANGED = "grove-buddies-changed";

/** The Buddies of the machine the Buddy page reads (see `useBuddyAt`), or this window's. */
export function useBuddies() {
  const at = useBuddyAt();
  const [snapshot] = useState(() => readBuddySnapshot(at ?? getApiBaseUrl()));
  const [items, setItems] = useState<BuddySummary[]>(snapshot?.items ?? []);
  const [selectedId, setSelectedId] = useState(() => readBuddyPreference(selectionKey("selected", at)));
  const [detail, setDetail] = useState<Buddy | null>(snapshot?.detail ?? null);
  const [loading, setLoading] = useState(!snapshot);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);
  const selection = useRef(selectedId);
  const mounted = useRef(false);
  const itemRevisions = useRef(new Map<string, number>());
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const next = await listBuddies(at);
      if (!mounted.current || request !== revision.current) return;
      setItems(next);
      setSelectedId((current) => next.some((item) => item.id === current) ? current : next[0]?.id ?? "");
      setError(null);
    } catch (reason) { if (mounted.current && request === revision.current) setError(errorMessage(reason)); }
    finally { if (mounted.current && request === revision.current) setLoading(false); }
  }, [at]);

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(refresh);
    const changed = (event: Event) => { if ((event as CustomEvent).detail !== mounted) void refresh(); };
    window.addEventListener(BUDDIES_CHANGED, changed);
    return () => { mounted.current = false; window.removeEventListener(BUDDIES_CHANGED, changed); };
  }, [refresh]);
  useEffect(() => { writeBuddyPreference(selectionKey("selected", at), selectedId); }, [at, selectedId]);
  useEffect(() => {
    selection.current = selectedId;
    if (!selectedId) return;
    const request = (itemRevisions.current.get(selectedId) ?? 0) + 1;
    itemRevisions.current.set(selectedId, request);
    let active = true;
    void getBuddy(selectedId, at).then((buddy) => { if (active && itemRevisions.current.get(selectedId) === request) setDetail(buddy); })
      .catch((reason) => { if (active && itemRevisions.current.get(selectedId) === request) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [at, selectedId]);

  const accept = useCallback((buddy: Buddy) => {
    revision.current++;
    itemRevisions.current.set(buddy.id, (itemRevisions.current.get(buddy.id) ?? 0) + 1);
    setItems((current) => current.map((item) => item.id === buddy.id ? buddy : item));
    setDetail((current) => current?.id === buddy.id || selection.current === buddy.id ? buddy : current);
  }, []);
  const refreshItem = useCallback(async (id: string) => {
    const request = (itemRevisions.current.get(id) ?? 0) + 1;
    itemRevisions.current.set(id, request);
    try {
      const buddy = await getBuddy(id, at);
      if (!mounted.current || itemRevisions.current.get(id) !== request) return;
      accept(buddy);
    } catch (reason) { if (mounted.current) setError(errorMessage(reason)); }
  }, [accept, at]);
  const create = async (input: CreateBuddyInput) => {
    const buddy = await createBuddy(input, at);
    revision.current++;
    setItems((current) => [...current, buddy]);
    setDetail(buddy);
    setSelectedId(buddy.id);
    setLoading(false);
    window.dispatchEvent(new CustomEvent(BUDDIES_CHANGED, { detail: mounted }));
    return buddy;
  };
  const removed = (id: string) => {
    revision.current++;
    setItems((current) => current.filter((item) => item.id !== id));
    setSelectedId((current) => current === id ? items.find((item) => item.id !== id)?.id ?? "" : current);
    window.dispatchEvent(new CustomEvent(BUDDIES_CHANGED, { detail: mounted }));
  };
  const archive = async (id: string) => {
    await archiveBuddy(id, at);
    removed(id);
  };
  /** The list's Delete: archived like `archive`, and its Routines stop. */
  const remove = async (id: string) => {
    await deleteBuddy(id, at);
    removed(id);
  };
  // Order and pins apply at once (the drop already shows them) and roll back if saving fails.
  const reorder = async (ids: string[]) => {
    const previous = items;
    revision.current++;
    setItems((current) => [...ids.flatMap((id) => current.filter((item) => item.id === id)), ...current.filter((item) => !ids.includes(item.id))]);
    try { await reorderBuddies(ids, at); }
    catch (reason) { revision.current++; setItems(previous); throw reason; }
    window.dispatchEvent(new CustomEvent(BUDDIES_CHANGED, { detail: mounted }));
  };
  const pin = async (id: string, pinned: boolean) => {
    revision.current++;
    setItems((current) => current.map((item) => item.id === id ? { ...item, pinned } : item));
    try { await pinBuddy(id, pinned, at); }
    catch (reason) { revision.current++; setItems((current) => current.map((item) => item.id === id ? { ...item, pinned: !pinned } : item)); throw reason; }
    window.dispatchEvent(new CustomEvent(BUDDIES_CHANGED, { detail: mounted }));
  };
  return { items, selectedId, select: setSelectedId, buddy: detail?.id === selectedId ? detail : null, loading, error, refresh, refreshItem, accept, create, archive, remove, reorder, pin };
}
