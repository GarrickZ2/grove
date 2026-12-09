import { useCallback, useEffect, useRef, useState } from "react";
import { listBuddiesAt } from "../../api/buddies";
import { listBuddyGroupsAt, mergeBuddyList, type BuddyListEntry } from "../../api/buddyGroups";
import { getApiBaseUrl, getHomeApiBase } from "../../api/client";
import { reachMachine } from "../../api/machineSwitch";
import { getMachines, openMachine, type MachineProfile, type PairedMachine } from "../../api/machines";
import { useConfig } from "../../context";
import { readBuddySnapshot, writeBuddySnapshot, type BuddyMachineSnapshot } from "./buddyMachineSnapshot";
import { getBuddyScope, setBuddyScope, useBuddyAt } from "./buddyMachine";
import { selectionKey, writeBuddyPreference } from "./buddyStorage";

export interface MachineBuddies {
  machine: MachineProfile;
  /** The machine the Buddy page reads: its Buddies are the live list. */
  current: boolean;
  /** Where it's reached for listing and creating; null when out of reach. */
  base: string | null;
  /** Its Buddies and groups. Null when out of reach. */
  buddies: BuddyListEntry[] | null;
}

export type BuddyTarget = { buddyId?: string; groupId?: string };

const REFRESH_MS = 15_000;

/** The sidebar keeps its shape across opening Buddies on other machines,
 *  instead of dropping its sections until the next load. */
let remembered: MachineBuddies[] = [];

/** Set when a Buddy on another machine was opened: the page shows its conversation. */
let arriving = false;
export function takeBuddyArrival(): boolean {
  const value = arriving;
  arriving = false;
  return value;
}

/** The machine the Buddy page reads: the Buddy page's own, or this window's. */
const readingId = (windowMachine: string) => getBuddyScope()?.machineId ?? windowMachine;

const marked = (sections: MachineBuddies[], reading: string | null) =>
  sections.map((section) => ({ ...section, current: section.machine.id === reading }));

/** Everything is known about the machine in view, but its list may still be loading. */
const shownFor = (id: string, live: BuddyListEntry[]) =>
  live.length > 0 ? live : remembered.find((known) => known.machine.id === id)?.buddies ?? live;

async function reach(machine: PairedMachine): Promise<string | null> {
  if (machine.status !== "online" || !machine.url) return null;
  return openMachine(machine.id).catch(() => null);
}

async function buddiesAt(base: string): Promise<BuddyListEntry[] | null> {
  const [buddies, groups] = await Promise.all([
    listBuddiesAt(base).catch(() => null),
    // Older machines have no groups; their Buddies are still worth listing.
    listBuddyGroupsAt(base).catch(() => []),
  ]);
  return buddies && mergeBuddyList(buddies, groups, null);
}

/** Every machine's Buddies, for a sidebar that spans them. Off with the switcher. */
export function useMachineBuddies(items: BuddyListEntry[], leaving: () => BuddyMachineSnapshot) {
  const { config } = useConfig();
  const at = useBuddyAt();
  const enabled = config ? config.web?.multi_machine === true : remembered.length > 0;
  const [sections, setSections] = useState(() => remembered);
  const generation = useRef(0);
  const liveItems = useRef(items);
  useEffect(() => { liveItems.current = items; }, [items]);

  const load = useCallback(async () => {
    const request = ++generation.current;
    const overview = await getMachines().catch(() => null);
    if (!overview || request !== generation.current) return;
    const reading = readingId(overview.current);
    // How each machine is reached from this window, for listing its Buddies.
    const baseOf = async (machine: MachineProfile, paired?: PairedMachine): Promise<string | null> => {
      if (machine.id === overview.current) return getApiBaseUrl();
      if (machine.id === overview.this.id) return getHomeApiBase();
      return paired ? reach(paired) : null;
    };
    const section = async (machine: MachineProfile, paired?: PairedMachine): Promise<MachineBuddies> => {
      const current = machine.id === reading;
      const base = await baseOf(machine, paired);
      return { machine, current, base, buddies: current ? shownFor(machine.id, liveItems.current) : base !== null ? await buddiesAt(base) : null };
    };
    const next = await Promise.all([section(overview.this), ...overview.machines.map((machine) => section(machine, machine))]);
    if (request === generation.current) {
      remembered = overview.machines.length > 0 ? next : [];
      setSections(remembered);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void Promise.resolve().then(load);
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    window.addEventListener("focus", load);
    return () => {
      generation.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [enabled, load]);

  /**
   * Read that machine on the Buddy page and open one of its Buddies or groups.
   * The window stays on its machine. Throws, changing nothing, when the machine
   * doesn't answer.
   */
  const openOn = useCallback(async (section: MachineBuddies, opened: BuddyTarget) => {
    const overview = await getMachines();
    let next: string | null;
    if (section.machine.id === overview.current) next = null;
    else if (section.machine.id === overview.this.id) next = getHomeApiBase();
    else next = await reachMachine(section.machine);
    // The machine we're leaving shows its list from here on.
    remembered = remembered.map((known) => (known.current ? { ...known, buddies: liveItems.current } : known));
    writeBuddySnapshot(at ?? getApiBaseUrl(), leaving());
    // First visit: the sidebar already knows this machine's Buddies, not its groups.
    const target = next ?? getApiBaseUrl();
    if (!readBuddySnapshot(target) && section.buddies) {
      writeBuddySnapshot(target, { items: section.buddies.filter((entry) => !entry.group), groups: section.buddies.flatMap((entry) => entry.group ?? []), detail: null });
    }
    if (opened.groupId) writeBuddyPreference(selectionKey("selected-group", next), opened.groupId);
    else {
      writeBuddyPreference(selectionKey("selected", next), opened.buddyId ?? "");
      writeBuddyPreference(selectionKey("selected-group", next), "");
    }
    arriving = true;
    remembered = marked(remembered, section.machine.id);
    setBuddyScope(next === null ? null : { machineId: section.machine.id, at: next });
  }, [at, leaving]);

  return { sections: enabled && sections.length > 1 ? sections : [], openOn };
}
