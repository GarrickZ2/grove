import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSlotElement } from "../../components/Tasks/IDELayout/useSlotElement";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { ChevronsLeft, Inbox } from "lucide-react";
import { Segmented, SearchField, useNow } from "../ui";
import { setBlitzGroupBy, setBlitzThenBy, setBlitzView, useBlitzSettings } from "./blitzMode";
import { groupItemsThen, keepOrder, searchItems, type BlitzEntry, type BlitzGroup, type BlitzItem } from "./blitzModel";
import { useBlitzData } from "./blitzContext";
import { GroupByMenu, ProjectMark } from "./blitzParts";
import { BlitzPickBar } from "./BlitzPickBar";
import { BlitzCard, BlitzSeriesCard } from "./BlitzCard";

const EMPTY_NOTE: Record<string, string> = {
  needs: "Nothing is waiting on you",
  working: "No Agent is working",
  unread: "Nothing new to read",
};

/** In Status, the three live columns stay put even when empty, so the board's shape never jumps. */
function withLiveColumns(groups: BlitzGroup[]): BlitzGroup[] {
  const live: BlitzGroup[] = [
    { key: "needs", label: "Needs you", tone: "attention", entries: [], limit: 50 },
    { key: "working", label: "Working", tone: "live", entries: [], limit: 50 },
    { key: "unread", label: "Done, unread", tone: "done", entries: [], limit: 50 },
  ];
  return [...live.map((column) => groups.find((g) => g.key === column.key) ?? column), ...groups.filter((g) => !live.some((c) => c.key === g.key))];
}

interface BlitzBoardProps {
  /** Side by side covers the board: its title gives way in the top bar. */
  hidden?: boolean;
  /** The Session open in the workspace over the board, and its state when it was opened. */
  sheet: { key: string; state: BlitzItem["state"] } | null;
  onOpen: (item: BlitzItem) => void;
  onCloseSheet: () => void;
}

/**
 * Every Session as a card, in the same groups as the list, one column each.
 * Cards move between columns as their Sessions change state. A card opens in
 * the workspace, floating over the board, which stays as it is.
 */
export function BlitzBoard({ hidden = false, sheet, onOpen, onCloseSheet }: BlitzBoardProps) {
  const settings = useBlitzSettings();
  const { items, live, machines, loaded, togglePin, picked, togglePick, query, setQuery, baseOf } = useBlitzData();
  const now = useNow(30_000);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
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
    const base = groupItemsThen(placed, settings.groupBy, settings.thenBy, now);
    return settings.groupBy === "status" ? withLiveColumns(base) : base;
  }, [placed, query, settings.groupBy, settings.thenBy, now]);
  // Project and machine columns keep the order they came up in: work going on in
  // one lights it up, and never slides the others about. Status and time have a fixed order of their own.
  const pinnedOrder = loaded && !query.trim() && (settings.groupBy === "project" || settings.groupBy === "machine");
  const [order, setOrder] = useState<{ by: string; keys: string[] }>({ by: "", keys: [] });
  const known = order.by === settings.groupBy ? order.keys : [];
  if (pinnedOrder && sorted.some((group) => !known.includes(group.key))) setOrder({ by: settings.groupBy, keys: [...known, ...sorted.map((g) => g.key).filter((key) => !known.includes(key))] });
  const groups = pinnedOrder ? keepOrder(sorted, known) : sorted;
  // The sheet covers the board's right side. The columns keep their place and size;
  // the board only gains room to scroll, and brings a card the sheet would cover into view.
  const cols = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = cols.current;
    if (!node || !sheet) return;
    node.style.setProperty("--blitz-cols-w", `${node.scrollWidth}px`);
    const column = node.querySelector(".blitz-card.is-open")?.closest(".blitz-col");
    const cover = document.querySelector(".blitz-sheet");
    if (!column || !cover) return;
    const over = column.getBoundingClientRect().right + 12 - (node.getBoundingClientRect().right - 10 - (cover as HTMLElement).offsetWidth);
    if (over > 0) node.scrollTo({ left: node.scrollLeft + over, behavior: "smooth" });
    return () => { node.style.removeProperty("--blitz-cols-w"); };
  }, [sheet]);
  const total = items.length;
  const waiting = items.filter((i) => i.state === "permission" || i.state === "input").length;
  const working = items.filter((i) => i.state === "working").length;

  // The window's top bar holds the board's title and tools, as it holds a Task's panels.
  const toolbar = useSlotElement("orbit-window-toolbar");
  const headInner: ReactNode = (
    <>
            <h1 className="blitz-board-title">Blitz</h1>
            <Segmented size="sm" ariaLabel="Blitz view" value={settings.view} onChange={setBlitzView} options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} />
            <span className="blitz-board-stats">
              {waiting > 0 && <span className="is-attention">{waiting} need you</span>}
              {working > 0 && <span className="is-live">{working} working</span>}
              <span>{total} in all</span>
            </span>
            <span className="blitz-board-tools">
              <SearchField className="blitz-search" label="Search every session" value={query} onChange={setQuery} onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }} />
              <GroupByMenu value={settings.groupBy} onChange={setBlitzGroupBy} thenBy={settings.thenBy} onThenBy={setBlitzThenBy} multiMachine={multiMachine} />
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

  const renderColumn = (group: BlitzGroup) => {
    const isFolded = folded[group.key] ?? !!group.folded;
    const limit = expanded[group.key] ? group.entries.length : 24;
    const shown = group.entries.slice(0, limit);
    // An empty live column stays as a slim strip: its place is kept, but it never pushes work off screen.
    if (!group.entries.length && EMPTY_NOTE[group.key]) {
      return (
        <div key={group.key} className={`blitz-col is-folded is-empty is-${group.tone}`} title={EMPTY_NOTE[group.key]} aria-label={`${group.label}: ${EMPTY_NOTE[group.key]}`}>
          <span className="blitz-col-folded-label">{group.label}</span>
          <span className="blitz-col-count">0</span>
        </div>
      );
    }
    if (isFolded) {
      return (
        <button key={group.key} type="button" className={`blitz-col is-folded is-${group.tone}`} title={`Show ${group.label}`} onClick={() => setFolded((f) => ({ ...f, [group.key]: false }))}>
          <span className="blitz-col-folded-label">{group.label}</span>
          <span className="blitz-col-count">{group.entries.length}</span>
        </button>
      );
    }
    return (
      <section key={group.key} className={`blitz-col is-${group.tone}`} aria-label={group.label}>
        <header className="blitz-col-head">
          {group.tone === "attention" && <span className="blitz-tone-dot" aria-hidden="true" />}
          {group.tone === "live" && group.entries.length > 0 && <span className="orbit-status" aria-hidden="true" />}
          {group.projectId && <ProjectMark projectId={group.projectId} size={18} />}
          <h2>{group.label}{group.detail && <span className="blitz-group-detail">{group.detail}</span>}</h2>
          <span className="blitz-col-count">{group.entries.length}</span>
          {group.folded && <button type="button" className="blitz-col-fold" title="Fold" aria-label={`Fold ${group.label}`} onClick={() => setFolded((f) => ({ ...f, [group.key]: true }))}><ChevronsLeft size={13} /></button>}
        </header>
        <div className="blitz-col-body oui-scroll">
          {!group.entries.length && <p className="blitz-col-empty"><Inbox size={14} aria-hidden="true" />{EMPTY_NOTE[group.key] ?? "Empty"}</p>}
          {group.sections ? group.sections.map((section) => {
            const sectionLimit = expanded[section.key] ? section.entries.length : section.limit;
            return (
              <div key={section.key} className="blitz-col-section">
                <h3 className="blitz-col-subhead">
                  {section.tone === "attention" && <span className="blitz-tone-dot" aria-hidden="true" />}
                  {section.projectId && <ProjectMark projectId={section.projectId} size={14} />}
                  <span className="orbit-truncate">{section.label}{section.detail && <span className="blitz-group-detail">{section.detail}</span>}</span>
                  <span className="blitz-col-count">{section.entries.length}</span>
                </h3>
                {renderCards(section.entries.slice(0, sectionLimit), !!section.projectId || !!group.projectId)}
                {section.entries.length > sectionLimit && (
                  <button type="button" className="blitz-col-more" onClick={() => setExpanded((e) => ({ ...e, [section.key]: true }))}>Show {section.entries.length - sectionLimit} more</button>
                )}
              </div>
            );
          }) : <>
            {renderCards(shown, !!group.projectId)}
            {group.entries.length > limit && (
              <button type="button" className="blitz-col-more" onClick={() => setExpanded((e) => ({ ...e, [group.key]: true }))}>Show {group.entries.length - limit} more</button>
            )}
          </>}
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
