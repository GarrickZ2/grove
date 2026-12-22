import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSlotElement } from "../../components/Tasks/IDELayout/useSlotElement";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { ChevronDown, CloudOff, Inbox } from "lucide-react";
import { Segmented, SearchField, useNow } from "../ui";
import { setBlitzGroupBy, setBlitzThenBy, setBlitzView, useBlitzSettings } from "./blitzMode";
import { groupItemsThen, keepOrder, searchItems, type BlitzEntry, type BlitzGroup, type BlitzItem, visibleEntries, withEveryState } from "./blitzModel";
import { useBlitzData } from "./blitzContext";
import { GroupByMenu, ProjectMark, StatusGlyph } from "./blitzParts";
import { SessionMoreRow } from "../../components/Layout/SessionMoreRow";
import { SESSIONS_FIRST, SESSIONS_STEP } from "../../components/Layout/sessionPaging";
import { fitSheet, readSheetWidth, SHEET_MIN, SHEET_RESIZED } from "./blitzSheetFit";
import { BlitzAppActions, BlitzBrand, BlitzPulse, type BlitzHeaderActions } from "./BlitzHeader";
import { BlitzPickBar } from "./BlitzPickBar";
import { BlitzCard, BlitzSeriesCard } from "./BlitzCard";

const EMPTY_NOTE: Record<string, string> = {
  needs: "Nothing is waiting on you",
  working: "No Agent is working",
  unread: "Nothing new to read",
  idle: "No idle Session",
};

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
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const multiMachine = machines.length > 1;
  // The open Session's card keeps its place while its chat is open (reading it
  // would otherwise move it out of "Done, unread" under the pointer); it moves
  // to its new group once the chat closes.
  const frozenKey = sheet?.key;
  const frozenState = sheet?.state ?? null;
  const placed = useMemo(() => (frozenKey ? items.map((item) => (item.key === frozenKey ? { ...item, state: frozenState } : item)) : items), [items, frozenKey, frozenState]);
  const byKey = useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);
  const sorted = useMemo(() => {
    if (query.trim()) return searchItems(placed, query);
    const base = groupItemsThen(placed, settings.groupBy, settings.thenBy, now, multiMachine);
    return settings.groupBy === "status" ? withEveryState(base) : base;
  }, [placed, query, settings.groupBy, settings.thenBy, now, multiMachine]);
  // Project and machine columns keep the order they came up in: work going on in
  // one lights it up, and never slides the others about. Status and time have a fixed order of their own.
  const pinnedOrder = loaded && !query.trim() && (settings.groupBy === "project" || settings.groupBy === "machine");
  const [order, setOrder] = useState<{ by: string; keys: string[] }>({ by: "", keys: [] });
  const known = order.by === settings.groupBy ? order.keys : [];
  if (pinnedOrder && sorted.some((group) => !known.includes(group.key))) setOrder({ by: settings.groupBy, keys: [...known, ...sorted.map((g) => g.key).filter((key) => !known.includes(key))] });
  const groups = pinnedOrder ? keepOrder(sorted, known) : sorted;
  // The workspace covers the board's right side. It starts in the gap after a whole column, so
  // no card is cut in half; the columns keep their size, and the board scrolls only when the open card would be covered.
  const cols = useRef<HTMLDivElement>(null);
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
  const offline = machines.filter((machine) => machine.status !== "this" && !machine.loaded);
  // The window's top bar holds the board's title and tools, as it holds a Task's panels.
  const toolbar = useSlotElement("orbit-window-toolbar");
  const headInner: ReactNode = (
    <>
            <BlitzBrand />
            <Segmented size="sm" ariaLabel="Blitz view" value={settings.view} onChange={setBlitzView} options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} />
            <BlitzPulse items={items} openKey={sheet?.key ?? null} onOpen={onOpen} />
            {offline.map((machine) => <span key={machine.id} className="blitz-board-offline" title={`${machine.name} ${machine.error ?? "is offline"}: its Sessions are not listed`}><CloudOff size={13} aria-hidden="true" /><span className="orbit-truncate">{machine.name}</span></span>)}
            <span className="blitz-board-tools">
              <SearchField className="blitz-search" label="Search every session" value={query} onChange={setQuery} onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }} />
              <GroupByMenu value={settings.groupBy} onChange={setBlitzGroupBy} thenBy={settings.thenBy} onThenBy={setBlitzThenBy} multiMachine={multiMachine} />
              <BlitzAppActions {...actions} />
            </span>
    </>
  );

  const renderCards = (entries: BlitzEntry[], inProject: boolean) => (
    <AnimatePresence initial={false} mode="popLayout">
      {entries.map((entry) => entry.kind === "session"
        ? <BlitzCard key={entry.key} item={byKey.get(entry.key) ?? entry.item} live={live[entry.key]} base={baseOf(entry.item)} now={now} open={entry.key === sheet?.key} picked={picked.includes(entry.key)} compact={false} multiMachine={multiMachine} inProject={inProject} onOpen={onOpen} onPick={(item) => togglePick(item.key)} onPin={togglePin} />
        : <BlitzSeriesCard key={entry.key} entry={entry} base={baseOf(entry.items[0])} now={now} compact={false} onOpen={onOpen} />)}
    </AnimatePresence>
  );

  const renderEntries = (group: BlitzGroup, inProject: boolean) => {
    const limit = limits[group.key] ?? SESSIONS_FIRST;
    const shown = visibleEntries(group, limit, sheet?.key ?? null);
    return <>
      {renderCards(shown, inProject)}
      <SessionMoreRow
        hidden={group.entries.length - shown.length}
        extended={limit > SESSIONS_FIRST && group.entries.length > SESSIONS_FIRST}
        onMore={() => setLimits((l) => ({ ...l, [group.key]: limit + SESSIONS_STEP }))}
        onLess={() => setLimits((l) => ({ ...l, [group.key]: SESSIONS_FIRST }))}
      />
    </>;
  };

  const renderColumn = (group: BlitzGroup) => {
    // An empty live column stays as a slim strip: its place is kept, but it never pushes work off screen.
    if (!group.entries.length && EMPTY_NOTE[group.key]) {
      return (
        <div key={group.key} className={`blitz-col is-folded is-empty is-${group.tone}`} title={EMPTY_NOTE[group.key]} aria-label={`${group.label}: ${EMPTY_NOTE[group.key]}`}>
          <StatusGlyph tone={group.tone} />
          <span className="blitz-col-folded-label">{group.label}</span>
          <span className="blitz-col-count">0</span>
        </div>
      );
    }
    return (
      <section key={group.key} className={`blitz-col is-${group.tone}`} aria-label={group.label}>
        <header className="blitz-col-head">
          {settings.groupBy === "status" ? <StatusGlyph tone={group.tone} /> : group.tone === "attention" && <span className="blitz-tone-dot" aria-hidden="true" />}
          {group.projectId && <ProjectMark projectId={group.projectId} size={18} />}
          <h2>{group.label}{group.detail && <span className="blitz-group-detail">{group.detail}</span>}</h2>
          <span className="blitz-col-count">{group.entries.length}</span>
        </header>
        <div className="blitz-col-body oui-scroll">
          {!group.entries.length && <p className="blitz-col-empty"><Inbox size={14} aria-hidden="true" />{EMPTY_NOTE[group.key] ?? "Empty"}</p>}
          {group.sections ? group.sections.map((section) => (
            <div key={section.key} className="blitz-col-section">
              <h3>
                <button type="button" className="blitz-col-subhead" aria-expanded={!folded[section.key]} onClick={() => setFolded((f) => ({ ...f, [section.key]: !f[section.key] }))}>
                  {settings.thenBy === "status" ? <StatusGlyph tone={section.tone} size={13} /> : section.tone === "attention" && <span className="blitz-tone-dot" aria-hidden="true" />}
                  {section.projectId && <ProjectMark projectId={section.projectId} size={14} />}
                  <span className="orbit-truncate">{section.label}{section.detail && <span className="blitz-group-detail">{section.detail}</span>}</span>
                  <span className="blitz-col-count">{section.entries.length}</span>
                  <ChevronDown size={13} className={folded[section.key] ? "is-collapsed" : ""} aria-hidden="true" />
                </button>
              </h3>
              {!folded[section.key] && renderEntries(section, !!section.projectId || !!group.projectId)}
            </div>
          )) : renderEntries(group, !!group.projectId)}
        </div>
      </section>
    );
  };

  return (
    <motion.div
      className="blitz-board orbit-ui"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      {toolbar ? (hidden ? null : createPortal(<div className="blitz-toolbar orbit-ui">{headInner}</div>, toolbar)) : <header className="blitz-board-head">{headInner}</header>}
      <LayoutGroup id="blitz-board">
        {/* A click on the board's empty space puts the open chat away. */}
        <div ref={cols} className={`blitz-cols${sheet ? " has-sheet" : ""}`} onClick={(event) => { if (sheet && !(event.target as Element).closest(".blitz-card, button, a, input, .blitz-col-head, .blitz-col-subhead")) onCloseSheet(); }}>
          {!loaded && [0, 1, 2].map((n) => <div key={n} className="blitz-col is-loading"><span className="blitz-card-skeleton"><span /><span /></span></div>)}
          {loaded && groups.map(renderColumn)}
          {loaded && query.trim() && !groups.length && <p className="blitz-col-empty">No session matches “{query.trim()}”.</p>}
        </div>
      </LayoutGroup>
      {picked.length > 0 && !hidden && <BlitzPickBar />}
    </motion.div>
  );
}
