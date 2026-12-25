import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSlotElement } from "../../components/Tasks/IDELayout/useSlotElement";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { ChevronDown, ChevronLeft, ChevronRight, CloudOff, Inbox } from "lucide-react";
import { Segmented, SearchField, useNow } from "../ui";
import { setBlitzGroupBy, setBlitzThenBy, setBlitzView, useBlitzSettings } from "./blitzMode";
import { connectedMachines, groupItemsThen, holds, keepOrder, selfOf, searchItems, type BlitzEntry, type BlitzGroup, type BlitzItem, SECTION_ROWS, SECTIONS_FIRST, SECTIONS_STEP, visibleEntries, visibleProjects, visibleSections, withEveryState } from "./blitzModel";
import { useBlitzData } from "./blitzContext";
import { GroupByMenu, GroupName, HeadMark, StatusGlyph } from "./blitzParts";
import { SessionMoreRow } from "../../components/Layout/SessionMoreRow";
import { SESSIONS_FIRST, SESSIONS_STEP } from "../../components/Layout/sessionPaging";
import { fitSheet, readSheetWidth, SHEET_MIN, SHEET_RESIZED } from "./blitzSheetFit";
import { BlitzAppActions, BlitzBrand, BlitzNewButton, BlitzPulse, type BlitzHeaderActions } from "./BlitzHeader";
import { keptScroll, useKept } from "./blitzStore";
import { justSwitched } from "../../context/workspaceSnapshots";
import { MORE_SECTIONS } from "./blitzText";
import { BlitzPickBar } from "./BlitzPickBar";
import { BlitzBoardEdges } from "./BlitzBoardEdges";
import { isOrdered, useBlitzOrders } from "./blitzOrder";
import { MOVE_KEY, moveHandle } from "./groupDrag";
import { readFoldedColumns, saveFoldedColumns } from "./boardPan";
import { BlitzCard, BlitzSeriesCard } from "./BlitzCard";
import { BlitzCardKids } from "./BlitzCardKids";

const EMPTY_NOTE: Record<string, string> = {
  needs: "Nothing is waiting on you",
  working: "No Agent is working",
  unread: "Nothing new to read",
  idle: "No idle Session",
};

/** Where the number of Projects shown is kept, among the cards shown per group. */
const PROJECTS = "#projects";

interface BlitzBoardProps {
  /** Side by side covers the board: its title gives way in the top bar. */
  hidden?: boolean;
  /** The Session open in the workspace over the board, and its state when it was opened. */
  sheet: { key: string; state: BlitzItem["state"] } | null;
  onOpen: (item: BlitzItem) => void;
  onCloseSheet: () => void;
  actions: BlitzHeaderActions;
}

/**
 * Every Session as a card, in the same groups as the list, one column each.
 * Cards move between columns as their Sessions change state. A card opens in
 * the workspace, floating over the board, which stays as it is.
 */
export function BlitzBoard({ hidden = false, sheet, onOpen, onCloseSheet, actions }: BlitzBoardProps) {
  const settings = useBlitzSettings();
  const { items, live, machines, loaded, togglePin, picked, togglePick, query, setQuery, baseOf } = useBlitzData();
  const now = useNow(30_000);
  // Cards listed per group once "Show more" was used, and the second groups folded away.
  const [limits, setLimits] = useKept<Record<string, number>>("board-rows", {});
  const [folded, setFolded] = useKept<Record<string, boolean>>("board-folded", {});
  const [foldedCols, setFoldedCols] = useState(readFoldedColumns);
  const foldColumn = (key: string) => {
    const next = foldedCols.includes(key) ? foldedCols.filter((k) => k !== key) : [...foldedCols, key];
    setFoldedCols(next);
    saveFoldedColumns(next);
  };
  const multiMachine = connectedMachines(machines) > 1;
  // The open Session's card keeps its place while its chat is open (reading it
  // would otherwise move it out of "Done, unread" under the pointer); it moves
  // to its new group once the chat closes.
  const frozenKey = sheet?.key;
  const frozenState = sheet?.state ?? null;
  const placed = useMemo(() => (frozenKey ? items.map((item) => (item.key === frozenKey ? { ...item, state: frozenState } : item)) : items), [items, frozenKey, frozenState]);
  const byKey = useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);
  const found = useMemo(() => {
    if (query.trim()) return searchItems(placed, query);
    const base = groupItemsThen(placed, settings.groupBy, settings.thenBy, now, multiMachine);
    return settings.groupBy === "status" ? withEveryState(base) : base;
  }, [placed, query, settings.groupBy, settings.thenBy, now, multiMachine]);
  // Project and machine columns stay where the user put them: work going on in one lights it up,
  // and never slides the others about. Status and time have a fixed order of their own.
  const orders = useBlitzOrders();
  const groupMove = !query.trim() && isOrdered(settings.groupBy) ? settings.groupBy : null;
  const sectionMove = isOrdered(settings.thenBy) ? settings.thenBy : null;
  const projectLimit = limits[PROJECTS] ?? SESSIONS_FIRST;
  const groups = groupMove ? keepOrder(groupMove === "project" ? visibleProjects(found, projectLimit, frozenKey ?? null) : found, orders[groupMove]) : found;
  // The workspace covers the board's right side. It starts in the gap after a whole column, so
  // no card is cut in half; the columns keep their size, and the board scrolls only when the open card would be covered.
  const cols = useRef<HTMLDivElement>(null);
  // The window went to another machine: the board comes back as it was, where it was.
  const [back] = useState(justSwitched);
  useLayoutEffect(() => {
    const node = cols.current;
    if (!node) return;
    if (back) node.scrollLeft = keptScroll.get("board") ?? 0;
    const keep = () => { keptScroll.set("board", node.scrollLeft); };
    node.addEventListener("scroll", keep, { passive: true });
    return () => node.removeEventListener("scroll", keep);
  }, [back]);
  const sheetKey = sheet?.key ?? null;
  useLayoutEffect(() => {
    const node = cols.current;
    if (!node || sheetKey === null) return;
    const root = document.documentElement;
    const fit = (keep: boolean) => {
      const columns = [...node.querySelectorAll<HTMLElement>(".blitz-col")];
      if (!columns.length) return;
      const spans = columns.map((column) => ({ left: column.offsetLeft, right: column.offsetLeft + column.offsetWidth }));
      node.style.setProperty("--blitz-cols-w", `${spans[spans.length - 1].right + 16}px`);
      const open = columns.findIndex((column) => column.querySelector(".blitz-card.is-open"));
      const board = node.clientWidth;
      const now = parseFloat(root.style.getPropertyValue("--blitz-sheet-snap"));
      // Going from card to card leaves it all where it is while the card's column is in full view.
      const seen = node.scrollLeft + board - 16 - now;
      if (keep && open >= 0 && spans[open].left >= node.scrollLeft && spans[open].right <= seen && spans.some((span) => Math.abs(span.right + 12 - seen) < 2)) return;
      const want = Math.min(Math.max(readSheetWidth() ?? board * 0.56, SHEET_MIN), board - 300);
      const next = fitSheet({ columns: spans, open, board, scroll: node.scrollLeft, want });
      root.style.setProperty("--blitz-sheet-snap", `${next?.width ?? want}px`);
      const over = open >= 0 ? spans[open].right + 28 + want - board : 0;
      const to = next ? next.scroll : Math.max(node.scrollLeft, over);
      if (Math.abs(to - node.scrollLeft) > 1) node.scrollTo({ left: to, behavior: "smooth" });
    };
    fit(true);
    const refit = () => fit(false);
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => { if (node.clientWidth !== width) { width = node.clientWidth; refit(); } });
    observer.observe(node);
    window.addEventListener(SHEET_RESIZED, refit);
    return () => { observer.disconnect(); window.removeEventListener(SHEET_RESIZED, refit); node.style.removeProperty("--blitz-cols-w"); };
  }, [sheetKey]);
  const offline = machines.filter((machine) => machine.status !== "this" && !machine.loaded && !machine.loading);
  const reading = machines.filter((machine) => machine.loading && !machine.loaded);
  // The window's top bar holds the board's title and tools, as it holds a Task's panels.
  const toolbar = useSlotElement("orbit-window-toolbar");
  const headInner: ReactNode = (
    <>
            <BlitzBrand />
            <Segmented size="sm" ariaLabel="Blitz view" value={settings.view} onChange={setBlitzView} options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} />
            <BlitzPulse items={items} openKey={sheet?.key ?? null} onOpen={onOpen} />
            {reading.map((machine) => <span key={machine.id} className="blitz-board-offline" role="status"><span className="blitz-reading-dot" aria-hidden="true" /><span className="orbit-truncate">Reading {machine.name}…</span></span>)}
            {offline.map((machine) => <span key={machine.id} className="blitz-board-offline" title={`${machine.name} ${machine.error ?? "is offline"}: its Sessions are not listed`}><CloudOff size={13} aria-hidden="true" /><span className="orbit-truncate">{machine.name}</span></span>)}
            <span className="blitz-board-tools">
              <SearchField className="blitz-search" label="Search every session" value={query} onChange={setQuery} onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }} />
              <GroupByMenu value={settings.groupBy} onChange={setBlitzGroupBy} thenBy={settings.thenBy} onThenBy={setBlitzThenBy} multiMachine={multiMachine} />
              <BlitzNewButton labelled />
              <BlitzAppActions {...actions} />
            </span>
    </>
  );

  const renderCards = (entries: BlitzEntry[], inProject: boolean, inTask: boolean) => (
    <AnimatePresence initial={false} mode="popLayout">
      {entries.map((entry) => entry.kind === "session"
        ? <BlitzCard key={entry.key} item={byKey.get(entry.key) ?? selfOf(entry.item)} kids={entry.item.kids && <BlitzCardKids item={entry.item} byKey={byKey} openKey={sheet?.key ?? null} live={live} baseOf={baseOf} now={now} onOpen={onOpen} onPick={(item) => togglePick(item.key)} />} live={live[entry.key]} base={baseOf(entry.item)} now={now} open={holds(entry.item, sheet?.key ?? null)} picked={picked.includes(entry.key)} compact={false} multiMachine={multiMachine && (!!query.trim() || (settings.groupBy !== "machine" && settings.thenBy !== "machine"))} inProject={inProject} inTask={inTask} onOpen={onOpen} onPick={(item) => togglePick(item.key)} onPin={togglePin} />
        : <BlitzSeriesCard key={entry.key} entry={entry} base={baseOf(entry.items[0])} now={now} compact={false} onOpen={onOpen} />)}
    </AnimatePresence>
  );

  const renderEntries = (group: BlitzGroup, inProject: boolean, first = SESSIONS_FIRST, inTask = false) => {
    const limit = limits[group.key] ?? first;
    const shown = visibleEntries(group, limit, sheet?.key ?? null);
    return <>
      {renderCards(shown, inProject, inTask)}
      <SessionMoreRow
        hidden={group.entries.length - shown.length}
        extended={limit > first && group.entries.length > first}
        onMore={() => setLimits((l) => ({ ...l, [group.key]: limit + SESSIONS_STEP }))}
        onLess={() => setLimits((l) => ({ ...l, [group.key]: first }))}
      />
    </>;
  };

  // Every state shows; of anything else, the first few and those with something going on.
  const sectionsOf = (group: BlitzGroup) => {
    if (settings.thenBy === "status") return group.sections ?? [];
    const shown = visibleSections(group.sections ?? [], limits[`${group.key}#`] ?? SECTIONS_FIRST, sheet?.key ?? null);
    return sectionMove ? keepOrder(shown, orders[sectionMove], `${group.key}/`) : shown;
  };

  const renderColumn = (group: BlitzGroup) => {
    // An empty live column stays as a slim strip: its place is kept, but it never pushes work off screen.
    if (!group.entries.length && EMPTY_NOTE[group.key]) {
      return (
        <div key={group.key} className={`blitz-col is-folded is-empty is-${group.tone}`} title={EMPTY_NOTE[group.key]} aria-label={`${group.label}: ${EMPTY_NOTE[group.key]}`}>
          <StatusGlyph tone={group.tone} />
          <span className="blitz-col-folded-label">{group.label}</span>
        </div>
      );
    }
    const closed = !query.trim() && foldedCols.includes(group.key);
    return (
      <section
        key={group.key}
        {...(groupMove && { [MOVE_KEY]: group.key })}
        className={`blitz-col is-${group.tone}${closed ? " is-closed" : ""}`}
        aria-label={group.label}
        // The open chat starts in the gap after a whole column, wherever that is now.
        onTransitionEnd={(event) => { if (event.target === event.currentTarget && event.propertyName === "min-width") window.dispatchEvent(new Event(SHEET_RESIZED)); }}
      >
        {closed ? (
          <button type="button" className="blitz-col-strip" aria-expanded={false} aria-label={`Expand ${group.label}`} title={`Expand ${group.label}`} onClick={() => foldColumn(group.key)}>
            <ChevronRight size={14} aria-hidden="true" />
            {group.tone === "attention" && settings.groupBy !== "status" && <span className="blitz-tone-dot" aria-hidden="true" />}
            <HeadMark group={group} by={query.trim() ? "project" : settings.groupBy} />
            <span className="blitz-col-folded-label">{group.label}</span>
          </button>
        ) : <>
        <header className="blitz-col-head" {...(groupMove && moveHandle(groupMove, "x", false))}>
          {group.tone === "attention" && settings.groupBy !== "status" && <span className="blitz-tone-dot" aria-hidden="true" />}
          <HeadMark group={group} by={query.trim() ? "project" : settings.groupBy} />
          <h2><GroupName group={group} /></h2>
          {!query.trim() && <button type="button" className="blitz-col-fold" aria-expanded aria-label={`Collapse ${group.label}`} title="Collapse" onClick={() => foldColumn(group.key)}><ChevronLeft size={14} aria-hidden="true" /></button>}
        </header>
        <div className="blitz-col-body oui-scroll">
          {!group.entries.length && <p className="blitz-col-empty"><Inbox size={14} aria-hidden="true" />{EMPTY_NOTE[group.key] ?? "Empty"}</p>}
          {group.sections ? sectionsOf(group).map((section) => (
            <div key={section.key} {...(sectionMove && { [MOVE_KEY]: section.key.slice(group.key.length + 1) })} className="blitz-col-section">
              <h3>
                <button type="button" className="blitz-col-subhead" {...(sectionMove && moveHandle(sectionMove, "y", false))} aria-expanded={!folded[section.key]} onClick={() => setFolded((f) => ({ ...f, [section.key]: !f[section.key] }))}>
                  {section.tone === "attention" && settings.thenBy !== "status" && <span className="blitz-tone-dot" aria-hidden="true" />}
                  {settings.thenBy !== "none" && <HeadMark group={section} by={settings.thenBy} section />}
                  <GroupName group={section} />
                  <ChevronDown size={13} className={folded[section.key] ? "is-collapsed" : ""} aria-hidden="true" />
                </button>
              </h3>
              {!folded[section.key] && renderEntries(section, !!section.projectId || !!group.projectId, SECTION_ROWS, settings.thenBy === "task")}
            </div>
          )) : renderEntries(group, !!group.projectId)}
          {group.sections && settings.thenBy !== "none" && (
            <SessionMoreRow
              label={MORE_SECTIONS[settings.thenBy]}
              hidden={group.sections.length - sectionsOf(group).length}
              extended={(limits[`${group.key}#`] ?? SECTIONS_FIRST) > SECTIONS_FIRST}
              onMore={() => setLimits((l) => ({ ...l, [`${group.key}#`]: (l[`${group.key}#`] ?? SECTIONS_FIRST) + SECTIONS_STEP }))}
              onLess={() => setLimits((l) => ({ ...l, [`${group.key}#`]: SECTIONS_FIRST }))}
            />
          )}
        </div>
        </>}
      </section>
    );
  };

  return (
    <motion.div
      className="blitz-board orbit-ui"
      initial={back ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      {toolbar ? (hidden ? null : createPortal(<div className="blitz-toolbar orbit-ui">{headInner}</div>, toolbar)) : <header className="blitz-board-head">{headInner}</header>}
      <LayoutGroup id="blitz-board">
        {/* A click on the board's empty space puts the open chat away. */}
        <div ref={cols} className={`blitz-cols${sheet ? " has-sheet" : ""}${back ? " is-back" : ""}`} onClick={(event) => { if (sheet && !(event.target as Element).closest(".blitz-card, button, a, input, .blitz-col-head, .blitz-col-subhead")) onCloseSheet(); }}>
          {!loaded && !items.length && [0, 1, 2].map((n) => <div key={n} className="blitz-col is-loading"><span className="blitz-card-skeleton"><span /><span /></span></div>)}
          {(loaded || items.length > 0) && groups.map(renderColumn)}
          {groupMove === "project" && (loaded || items.length > 0) && (
            <SessionMoreRow
              label={MORE_SECTIONS.project}
              hidden={found.length - groups.length}
              extended={projectLimit > SESSIONS_FIRST && found.length > SESSIONS_FIRST}
              onMore={() => setLimits((l) => ({ ...l, [PROJECTS]: projectLimit + SESSIONS_STEP }))}
              onLess={() => setLimits((l) => ({ ...l, [PROJECTS]: SESSIONS_FIRST }))}
            />
          )}
          {loaded && query.trim() && !groups.length && <p className="blitz-col-empty">No session matches “{query.trim()}”.</p>}
        </div>
      </LayoutGroup>
      <BlitzBoardEdges cols={cols} hidden={hidden || sheet !== null} />
      {picked.length > 0 && !hidden && <BlitzPickBar />}
    </motion.div>
  );
}
