import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useSlotElement } from "../../components/Tasks/IDELayout/useSlotElement";
import { AnimatePresence, motion } from "framer-motion";
import { Columns2, Maximize2, X } from "lucide-react";
import { BuddyApp } from "../../components/Buddy/BuddyApp";
import { BUDDY_NAVIGATE_EVENT, BuddyNavigationContext, type BuddyNavigationTarget } from "../../components/Buddy/buddyNavigation";
import { BlitzSheet } from "./BlitzSheet";
import { TaskChat } from "../../components/Tasks/TaskView/TaskChat";
import { resolveAgentIcon } from "../../utils/agentIcon";
import { useBlitzSettings } from "./blitzMode";
import { HOME_MACHINE, type BlitzItem } from "./blitzModel";
import { useBlitzData } from "./blitzContext";
import { ProjectMark, StateMark } from "./blitzParts";
import { whereText } from "./blitzText";
import { BlitzBrand, type BlitzHeaderActions } from "./BlitzHeader";
import { BlitzBoard } from "./BlitzBoard";
import { useShownBuddy } from "./blitzBuddy";
import { useKept } from "./blitzStore";
import { justSwitched } from "../../context/workspaceSnapshots";
import { useShownNewSession } from "../../components/Orbit/newSessionDrafts";
import "./blitz.css";

const ROOT_BOARD = "orbit-blitz-board";
const ROOT_SHEET = "orbit-blitz-sheet";
const ROOT_WIDE = "orbit-blitz-wide";
const ROOT_BUDDY = "orbit-blitz-buddy";
const ROOT_SPLIT = "orbit-blitz-split";
/** The sheet shows a page no card stands for. */
const PAGE_SHEET = { key: "", state: null };
/** A Session the workspace never reports as open (its chat is gone, say) is shown as it is after this long. */
const ARRIVE_MS = 1500;

/**
 * Blitz in the main area. In the board view the workspace itself, the same
 * page every Session opens in, floats over the board's right side: a card
 * brings it in, another card swaps what it shows, Esc puts it away, and the
 * board under it never moves. Picked Sessions open side by side over either
 * view, each a live chat.
 */
export function BlitzStage({ actions, pageAsks, pageTitle }: { actions: BlitzHeaderActions; /** Grows each time the user asks for a page. */ pageAsks: number; /** The page behind the board when it is not a workspace. */ pageTitle: string }) {
  const settings = useBlitzSettings();
  const { open, openKey, items, picked, setPicked, split, setSplit, sheet, setSheet } = useBlitzData();
  const [unreachable, setUnreachable] = useState<string | null>(null);
  // The sheet's Session, once the workspace has come up with it.
  const [settled, setSettled] = useState<string | null>(null);
  const board = settings.on && settings.view === "board";
  const sheetItem = board && sheet ? items.find((item) => item.key === sheet.key) ?? null : null;
  const sheetKey = sheetItem?.key ?? null;
  // A page asked for from elsewhere (New, the command palette, a notification) comes up in the sheet too:
  // under the board it would look as if nothing happened.
  const [seenAsks, setSeenAsks] = useState(pageAsks);
  // Kept over a change of machine: the New page goes there with the choice.
  const [page, setPage] = useKept("page", false);
  const [back] = useState(justSwitched);
  if (seenAsks !== pageAsks) {
    setSeenAsks(pageAsks);
    if (board && !sheet) setPage(true);
  }
  if (page && (sheet || !board)) setPage(false);
  const close = useCallback(() => { setSheet(null); setPage(false); }, [setSheet, setPage]);
  const [wide, setWide] = useState(false);
  const shown = sheetItem !== null || page;

  const pickedItems = picked.map((key) => items.find((item) => item.key === key)).filter((item): item is BlitzItem => !!item);
  const splitItems = pickedItems.filter((item) => item.machineId === HOME_MACHINE);
  const showSplit = settings.on && split && splitItems.length >= 2;

  // The workspace is shown once it holds the Session asked for, never the one before it.
  const here = sheetItem !== null && !sheetItem.buddy && sheetItem.machineId === HOME_MACHINE;
  if (here && openKey === sheetKey && settled !== sheetKey) setSettled(sheetKey);
  if (!sheetKey && settled) setSettled(null);
  const arrived = page || (here && settled === sheetKey);
  useEffect(() => {
    if (!here || arrived) return;
    const timer = window.setTimeout(() => setSettled(sheetKey), ARRIVE_MS);
    return () => window.clearTimeout(timer);
  }, [here, sheetKey, arrived]);
  // Inside the sheet the workspace can go to another Session (its title menu, a new one): the board follows it.
  const wentTo = arrived && sheetKey && openKey && openKey !== sheetKey ? items.find((item) => item.key === openKey) ?? null : null;
  const followed = useRef<string | null>(null);
  useEffect(() => {
    // Only from a Session it did hold: while one is being fetched the workspace still names the last one.
    if (openKey === sheetKey) followed.current = sheetKey;
    else if (wentTo && followed.current === sheetKey) { setSettled(wentTo.key); setSheet({ key: wentTo.key, state: wentTo.state }); }
  }, [openKey, sheetKey, wentTo, setSheet]);
  // A page that has come to a Session (the first message made one) goes on as that Session's sheet.
  const writing = useShownNewSession() !== null;
  const became = board && page && !sheet && !writing && openKey ? openKey : null;
  useEffect(() => {
    if (became) setSheet({ key: became, state: null });
  }, [became, setSheet]);
  // The list has the workspace beside it: coming back to the board starts from the board.
  useEffect(() => { if (!board && sheet) setSheet(null); }, [board, sheet, setSheet]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle(ROOT_BOARD, board);
    root.classList.toggle(ROOT_SHEET, arrived && !showSplit);
    root.classList.toggle(ROOT_WIDE, shown && wide);
    return () => { root.classList.remove(ROOT_BOARD); root.classList.remove(ROOT_SHEET); root.classList.remove(ROOT_WIDE); };
  }, [board, arrived, showSplit, shown, wide]);

  // Esc puts the sheet away, unless the workspace handles Esc first (a draft, a menu, an editor).
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[role='dialog'], [role='menu'], [role='listbox'], .monaco-editor, .xterm") || document.querySelector(".oui-pop, [role='menu'], [role='dialog']")) return;
      // The composer has focus: Esc closes the sheet while nothing is typed, and leaves a draft alone.
      const field = target?.closest("input, textarea, [contenteditable='true']");
      if (field && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.textContent ?? "").trim()) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, close]);

  const openCard = useCallback((item: BlitzItem) => {
    setUnreachable(null);
    setSheet({ key: item.key, state: item.state });
    // The workspace still holds it from last time: nothing to load.
    if (item.key === openKey && !pageTitle) return;
    void open(item).then((reached) => { if (!reached) setUnreachable(item.key); });
  }, [open, openKey, pageTitle, setSheet]);

  // A Buddy's own page, without its list, in place of the workspace.
  const shownBuddy = useShownBuddy();
  const inPlace = settings.on && !board ? shownBuddy : null;
  const buddyId = inPlace ?? (sheetItem?.machineId === HOME_MACHINE ? sheetItem.buddy?.id ?? null : null);
  useEffect(() => {
    document.documentElement.classList.toggle(ROOT_BUDDY, inPlace !== null);
    return () => document.documentElement.classList.remove(ROOT_BUDDY);
  }, [inPlace]);
  const buddyRequest = useMemo(() => (buddyId ? { id: buddyId, revision: 0 } : undefined), [buddyId]);
  // A Session a Buddy points to opens where the Buddy was.
  const navigation = useMemo(() => ({
    interfaceName: "Grove",
    navigate: async (target: BuddyNavigationTarget) => {
      const item = items.find((entry) => entry.machineId === HOME_MACHINE && !entry.buddy && entry.projectId === target.projectId && entry.chatId === target.chatId);
      setSheet(item ? { key: item.key, state: item.state } : null);
      window.dispatchEvent(new CustomEvent(BUDDY_NAVIGATE_EVENT, { detail: { page: "tasks", data: { projectId: target.projectId, taskId: target.taskId, chatId: target.chatId, taskKnown: true, viewMode: target.review ? "review" : "terminal" } } }));
    },
  }), [items, setSheet]);

  useEffect(() => {
    document.documentElement.classList.toggle(ROOT_SPLIT, showSplit);
    return () => document.documentElement.classList.remove(ROOT_SPLIT);
  }, [showSplit]);
  const toolbar = useSlotElement("orbit-window-toolbar");
  const away = pickedItems.length - splitItems.length;

  return (
    <>
      <AnimatePresence>
        {board && <BlitzBoard key="board" hidden={showSplit} sheet={sheetItem ? sheet : page ? PAGE_SHEET : null} onOpen={openCard} onCloseSheet={close} actions={actions} />}
      </AnimatePresence>
      {/* In the list a Buddy is where any other Session would be. */}
      {inPlace && buddyRequest && <div className="blitz-buddy orbit-ui"><BuddyNavigationContext.Provider value={navigation}><BuddyApp embedded request={buddyRequest} /></BuddyNavigationContext.Provider></div>}
      <AnimatePresence initial={!back}>
        {shown && !showSplit && <BlitzSheet key="sheet" item={arrived && pageTitle ? null : sheetItem} title={pageTitle} arrived={arrived} unreachable={sheetKey !== null && unreachable === sheetKey} wide={wide} onWide={() => setWide(!wide)} onClose={close}>
          {buddyRequest && <BuddyNavigationContext.Provider value={navigation}><BuddyApp embedded onExit={close} request={buddyRequest} /></BuddyNavigationContext.Provider>}
        </BlitzSheet>}
      </AnimatePresence>
      {showSplit && toolbar && createPortal(
        <div className="blitz-toolbar orbit-ui">
          {board && <BlitzBrand />}
          <span className="blitz-split-mark" aria-hidden="true"><Columns2 size={14} /></span>
          <h1 className="blitz-board-title">Side by side</h1>
          <span className="blitz-board-stats">{away > 0 && <span>Those on another machine are left out</span>}</span>
          <span className="blitz-board-tools">
            <button type="button" className="blitz-board-back" onClick={() => setSplit(false)} title="Close side by side (the picks stay)"><X size={14} aria-hidden="true" />Close</button>
          </span>
        </div>,
        toolbar,
      )}
      <AnimatePresence>
        {showSplit && (
          <motion.div
            key="split"
            className="blitz-split orbit-ui"
            initial={{ opacity: 0, scale: 0.985 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.985 }}
            transition={{ duration: 0.22, ease: [0.25, 1, 0.5, 1] }}
            style={{ gridTemplateColumns: `repeat(${Math.min(splitItems.length, 2)}, minmax(0, 1fr))` }}
          >
            {splitItems.map((item) => {
              const agent = resolveAgentIcon(item.agent);
              const AgentMark = agent.Component;
              return (
                <motion.section key={item.key} layout className={`blitz-pane${item.state ? ` is-${item.state}` : ""}`} aria-label={item.title}>
                  <header className="blitz-pane-head">
                    <ProjectMark projectId={item.projectId} size={18} />
                    <span className="blitz-pane-title">{item.title}</span>
                    <span className="blitz-pane-where">{whereText(item, false)}</span>
                    <StateMark state={item.state} />
                    <span className="blitz-pane-agent" title={agent.label}><AgentMark size={13} /></span>
                    <button type="button" className="orbit-section-add" title="Open with every panel" aria-label={`Open ${item.title} with every panel`} onClick={() => { setSplit(false); if (board) openCard(item); else void open(item); }}><Maximize2 size={13} /></button>
                    <button type="button" className="orbit-section-add" title="Remove from side by side" aria-label={`Remove ${item.title}`} onClick={() => setPicked(picked.filter((key) => key !== item.key))}><X size={14} /></button>
                  </header>
                  <div className="blitz-pane-chat">
                    <TaskChat projectId={item.projectId} taskId={item.taskId} fixedChatId={item.chatId} sessionManagement={false} hideHeader pageActive />
                  </div>
                </motion.section>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
