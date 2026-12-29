import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { getApiBaseUrl, getHomeApiBase, getMachineApiBase } from "../api/client";
import type { HookEntryResponse } from "../api/hooks";
import { listenAtHome } from "../api/homeEvents";
import { getInbox, removeFromInbox, type InboxMachine } from "../api/inbox";
import { getMachines } from "../api/machines";
import type { RadioEvent } from "../api/walkieTalkie";
import { useRadioEvents } from "../hooks/useRadioEvents";
import { renderHookNotification, type HookAddedEvent } from "../notifications/desktopNotifier";
import { sameNotification, toItems, type InboxItem } from "../notifications/inboxModel";
import { useBanner } from "./BannerContext";

interface NotificationContextType {
  /** Every machine's notifications, newest first. */
  inbox: InboxItem[];
  machines: InboxMachine[];
  /** The machine this window shows; null until known. */
  shownMachine: string | null;
  unreadCount: number;
  /** Take them out of the inbox: seen, or waved away. */
  removeNotifications: (items: InboxItem[]) => Promise<void>;
  /** Those of the machine this window shows. */
  notifications: HookEntryResponse[];
  /** Take a Session's out, on the machine this window shows. */
  dismissNotification: (projectId: string, taskId: string, chatId: string | null) => Promise<void>;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

const ALL = "";

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [machines, setMachines] = useState<InboxMachine[]>([]);
  // The app is rebuilt when the window goes to another machine, so this holds.
  const [away] = useState(() => getMachineApiBase() !== null);
  const [shownAway, setShownAway] = useState<{ id: string; name: string } | null>(null);
  const [home, setHome] = useState<string | null>(null);
  const { showBanner } = useBanner();

  // One read at a time for each machine; asked again meanwhile, once more after.
  const reading = useRef(new Map<string, boolean>());
  const refresh = useCallback(async (machine: string = ALL) => {
    const busy = reading.current;
    if (busy.has(machine)) { busy.set(machine, true); return; }
    do {
      busy.set(machine, false);
      try {
        const answer = await getInbox(machine || undefined);
        setHome(answer.this);
        // What changed while it was being read is not in the answer.
        if (!busy.get(machine)) {
          setMachines((current) => {
            if (!machine) return answer.machines;
            const [fresh] = answer.machines;
            if (!fresh) return current.filter((known) => known.id !== machine);
            return current.some((known) => known.id === machine)
              ? current.map((known) => (known.id === machine ? fresh : known))
              : [...current, fresh];
          });
        }
      } catch {
        // The next event or reconnect reads it again.
      }
    } while (busy.get(machine));
    busy.delete(machine);
  }, []);

  const shownMachine = away ? shownAway?.id ?? null : home;

  useEffect(() => {
    if (!away) return;
    let gone = false;
    void getMachines().then((overview) => {
      const shown = overview.machines.find((machine) => machine.id === overview.current);
      if (!gone && shown) setShownAway({ id: shown.id, name: shown.name });
    }).catch(() => undefined);
    return () => { gone = true; };
  }, [away]);

  const homeRef = useRef(home);
  useEffect(() => { homeRef.current = home; }, [home]);

  const announce = useCallback((event: HookAddedEvent, base: string) => {
    renderHookNotification(event, base);
    // Someone on a share link commented or replied: say so in the app
    // too, on whatever page is open — a system banner doesn't show
    // while Grove is in front.
    if (event.kind === "comment" && event.message) {
      showBanner([event.machine_name, event.chat_title ?? event.task_name, event.message].filter(Boolean).join(" · "), "info", 6000);
    }
  }, [showBanner]);

  // Pure push, no polling: this window's own server passes on what happens on
  // every machine, whichever of them the window shows.
  const onHomeEvent = useCallback((event: RadioEvent) => {
    if (event.type === "hook_added") {
      void refresh(homeRef.current ?? ALL);
      announce(event, getHomeApiBase());
    } else if (event.type === "machine_hook_added") {
      void refresh(event.machine_id);
      announce({ ...event, type: "hook_added" }, getHomeApiBase());
    } else if (event.type === "notifications_changed") {
      void refresh(event.machine_id ?? homeRef.current ?? ALL);
    }
  }, [announce, refresh]);
  const onHomeConnected = useCallback(() => { void refresh(); }, [refresh]);

  useEffect(() => (away ? listenAtHome(onHomeEvent, onHomeConnected) : undefined), [away, onHomeEvent, onHomeConnected]);

  // An older Grove passes nothing on: it is heard only while the window shows it.
  const heardHere = away && shownAway !== null && machines.some((machine) => machine.id === shownAway.id && !machine.live);
  useRadioEvents({
    onEvent: (event) => {
      const radio = event as RadioEvent;
      if (!away) onHomeEvent(radio);
      else if (heardHere && radio.type === "hook_added") {
        void refresh(shownAway.id);
        announce({ ...radio, machine_id: shownAway.id, machine_name: shownAway.name }, getApiBaseUrl());
      }
    },
    onConnected: () => { if (!away) onHomeConnected(); else if (heardHere) void refresh(shownAway.id); },
  });

  const inbox = useMemo(() => toItems(machines), [machines]);

  const removeNotifications = useCallback(async (items: InboxItem[]) => {
    if (!items.length) return;
    const touched = (machine: string, hook: HookEntryResponse) => items.some((item) => item.machineId === machine && sameNotification(item, hook));
    setMachines((current) => current.map((machine) => ({
      ...machine,
      hooks: machine.hooks.filter((hook) => !touched(machine.id, hook)),
    })));
    await Promise.all([...new Set(items.map((item) => item.machineId))].map(async (machine) => {
      try {
        await removeFromInbox(machine, items.filter((item) => item.machineId === machine));
      } catch (error) {
        const name = items.find((item) => item.machineId === machine)?.machineName;
        showBanner(`${name}: ${(error as { message?: string })?.message || "couldn't update its notifications"}`, "error");
      }
      // Also a read under way from before the change, which would undo it here.
      void refresh(machine);
    }));
  }, [refresh, showBanner]);

  const shown = useMemo(() => inbox.filter((item) => item.machineId === shownMachine), [inbox, shownMachine]);
  const dismissNotification = useCallback(
    (projectId: string, taskId: string, chatId: string | null) => removeNotifications(shown.filter((item) => item.project_id === projectId && item.task_id === taskId && (item.chat_id ?? null) === chatId)),
    [removeNotifications, shown],
  );

  const value = useMemo(() => ({
    inbox, machines, shownMachine, removeNotifications, dismissNotification,
    unreadCount: inbox.length,
    notifications: shown,
  }), [inbox, machines, shownMachine, removeNotifications, dismissNotification, shown]);

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error("useNotifications must be used within a NotificationProvider");
  }
  return context;
}
