import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { CommandPaletteProvider, useCommandPalette } from "../../context/CommandPaletteContext";
import { useProject } from "../../context";
import { getProject } from "../../api/projects";
import { BUDDY_NAVIGATE_EVENT, BuddyNavigationContext, setPendingBuddyNavigation, takePendingBuddyNavigation, type BuddyNavigationTarget } from "./buddyNavigation";
import { BuddyMachineContext, useBuddyScope } from "./buddyMachine";
import { getMachines } from "../../api/machines";
import { switchMachine } from "../../api/machineSwitch";
import { useBuddies } from "../../hooks/useBuddies";
import { useRadioEvents } from "../../hooks/useRadioEvents";
import { buildCommands } from "../../hooks/useCommands";
import { useCommand } from "../../keyboard";
import { InteractionContext } from "../../keyboard/InteractionContext";
import { CommandPalette } from "../ui/CommandPalette";
import { DialogLayerContext } from "../ui/dialogLayerContext";
import { BuddyLaunchContext } from "./buddyLaunchContext";
import { BuddyApp } from "./BuddyApp";
import { writeBuddyPreference } from "./buddyStorage";
import { OrbitInterfaceContext, useOrbitLook } from "../../orbit/ui/interfaceContext";
import "../../orbit/tokens.css";

function BuddyCommands({ onExit, open, items }: { onExit: () => void; open: (id?: string, create?: boolean) => void; items: ReturnType<typeof useBuddies>["items"] }) {
  const palette = useCommandPalette();
  useCommand("palette.legacy.command.open", palette.toggle);
  useCommand("palette.command.open", palette.toggle);
  useEffect(() => { palette.registerGlobalCommands(() => buildCommands({ buddies: { open, leave: onExit, items } })); }, [palette, open, onExit, items]);
  return <CommandPalette />;
}
export function BuddyOverlay({ open, onOpen, onExit, children }: { open: boolean; onOpen: () => void; onExit: () => void; children: ReactNode }) {
  const data = useBuddies();
  // Under Orbit the overlay carries .orbit-ui so Buddy reads the Orbit tokens (see the end of buddy.css).
  // The remembered look, so a machine switch doesn't redraw it while the config reloads.
  const orbit = useOrbitLook();
  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    overlay.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [open]);
  const { applySelectedProject } = useProject();
  const interfaceName = "Grove";
  const scope = useBuddyScope();
  const navigate = async (target: BuddyNavigationTarget) => {
    if (scope) {
      // The session is on the Buddy's machine: the window goes there, and says so if it can't.
      const machine = (await getMachines()).machines.find((entry) => entry.id === scope.machineId);
      setPendingBuddyNavigation(target);
      try { await switchMachine(machine ?? { id: scope.machineId, name: "that machine" }); }
      catch (reason) { setPendingBuddyNavigation(null); throw reason; }
      return;
    }
    const project = await getProject(target.projectId);
    applySelectedProject(project);
    // The shell's project list has no Tasks loaded yet, so say here whether the
    // Task exists; otherwise Orbit treats it as unknown and lands on the New page.
    const taskKnown = target.taskId === "_local" || project.local_task?.id === target.taskId || project.tasks.some(task => task.id === target.taskId);
    window.dispatchEvent(new CustomEvent(BUDDY_NAVIGATE_EVENT, { detail: { page: "tasks", data: { projectId: target.projectId, taskId: target.taskId, chatId: target.chatId, taskKnown, viewMode: target.review ? "review" : "terminal" } } }));
    onExit();
  };
  // Arrived from a Buddy on this machine's page: go on to the session it opened.
  const arrived = useRef(navigate);
  useEffect(() => { arrived.current = navigate; });
  useEffect(() => { const target = takePendingBuddyNavigation(); if (target) void arrived.current(target).catch(() => undefined); }, []);
  const [request, setRequest] = useState<{ id?: string; create?: boolean; revision: number }>({ revision: 0 });
  const launch = useCallback((id?: string, create?: boolean) => { if (id) writeBuddyPreference("selected", id); setRequest(previous => ({ id, create, revision: previous.revision + 1 })); onOpen(); }, [onOpen]);
  useRadioEvents({ onConnected: () => { void data.refresh(); }, onChatStatus: () => { void data.refresh(); }, onPromptSent: () => { void data.refresh(); } });
  return <BuddyLaunchContext.Provider value={{ items: data.items, open: launch }}>
    <InteractionContext.Provider value={!open}><div inert={open || undefined} aria-hidden={open || undefined} style={{ height: "100%" }}>{children}</div></InteractionContext.Provider>
    <AnimatePresence initial={false}>{open && <motion.div ref={overlay} tabIndex={-1} role="dialog" aria-label="Buddies" aria-modal="true" className={orbit ? "buddy-overlay orbit-ui" : "buddy-overlay"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
      <OrbitInterfaceContext.Provider value={orbit}><DialogLayerContext.Provider value={80}><BuddyNavigationContext.Provider value={{ interfaceName, navigate }}><CommandPaletteProvider><BuddyMachineContext.Provider value={scope?.at ?? null}><BuddyApp key={scope?.machineId ?? "window"} onExit={onExit} request={request} /></BuddyMachineContext.Provider><BuddyCommands onExit={onExit} open={launch} items={data.items} /></CommandPaletteProvider></BuddyNavigationContext.Provider></DialogLayerContext.Provider></OrbitInterfaceContext.Provider>
    </motion.div>}</AnimatePresence>
  </BuddyLaunchContext.Provider>;
}
