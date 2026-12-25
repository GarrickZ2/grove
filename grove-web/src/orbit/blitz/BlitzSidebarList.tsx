import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, useLayoutEffect } from "react";
import { ChevronDown, ChevronRight, CloudOff, History, Pin, PinOff, Repeat } from "lucide-react";
import { useIsMobile } from "../../hooks/useIsMobile";
import { resolveAgentIcon } from "../../utils/agentIcon";
import { Segmented, SearchField, shortAgo, useNow } from "../ui";
import { setBlitzGroupBy, setBlitzThenBy, setBlitzView, useBlitzSettings, blitzOpenedByUser } from "./blitzMode";
import { connectedMachines, groupItemsThen, holds, isLive, keepOrder, peekingKids, searchItems, selfOf, SECTION_ROWS, SECTIONS_FIRST, SECTIONS_STEP, visibleEntries, visibleProjects, visibleSections, type BlitzEntry, type BlitzGroup, type BlitzItem } from "./blitzModel";
import { isOrdered, useBlitzOrders } from "./blitzOrder";
import { MOVE_KEY, moveHandle } from "./groupDrag";
import { useBlitzData } from "./blitzContext";
import { keptScroll, useKept } from "./blitzStore";
import { justSwitched } from "../../context/workspaceSnapshots";
import { newSessionShown } from "../../components/Orbit/newSessionDrafts";
import { SessionMoreRow } from "../../components/Layout/SessionMoreRow";
import { pageRows, SESSIONS_FIRST, SESSIONS_STEP } from "../../components/Layout/sessionPaging";
import { BlitzSessionMenu } from "./BlitzSessionMenu";
import { BlitzPickBar } from "./BlitzPickBar";
import { GroupByMenu, GroupName, HeadMark, SessionMark, StateMark } from "./blitzParts";
import { MORE_SECTIONS, whereText } from "./blitzText";
import "./blitz.css";

/** Where the number of Projects shown is kept, among the rows shown per group. */
const PROJECTS = "#projects";

interface BlitzSidebarListProps {
  /** Replays the swap-in motion when Blitz was just switched on. */
  animate: boolean;
}

/**
 * The Orbit sidebar's middle in Blitz: every Session on every machine, with
 * the sidebar's own rows and marks. The header picks the view (the list keeps
 * the workspace beside it, the board shows cards) and the grouping; search
 * reaches every Session, folded or not.
 */
export function BlitzSidebarList({ animate }: BlitzSidebarListProps) {
  const settings = useBlitzSettings();
  const { isMobile } = useIsMobile();
  const { items, machines, loaded, openKey: onScreen, opening, open, togglePin, picked, togglePick, query, setQuery } = useBlitzData();
  const now = useNow(30_000);
  // The row asked for is marked at once, before its content is there.
  const openKey = opening ?? onScreen;
  const [expanded, setExpanded] = useKept<Record<string, boolean>>("list-runs", {});
  // Rows listed per group, once "Show more" was used.
  const [limits, setLimits] = useKept<Record<string, number>>("list-rows", {});
  const [collapsed, setCollapsed] = useKept<Record<string, boolean>>("list-folded", {});
  const [openSeries, setOpenSeries] = useKept<Record<string, boolean>>("list-series", {});
  // Parents opened or folded by hand; the others open while the Session on screen is below them.
  const [openKids, setOpenKids] = useKept<Record<string, boolean>>("list-kids", {});
  const listRef = useRef<HTMLDivElement>(null);
  // The window went to another machine: the list comes back as it was, where it was, without coming in anew.
  const [back] = useState(justSwitched);
  useLayoutEffect(() => {
    const scroller = listRef.current;
    if (!scroller) return;
    if (back) scroller.scrollTop = keptScroll.get("list") ?? 0;
    const keep = () => { keptScroll.set("list", scroller.scrollTop); };
    scroller.addEventListener("scroll", keep, { passive: true });
    return () => scroller.removeEventListener("scroll", keep);
  }, [back]);

  const multiMachine = connectedMachines(machines) > 1;
  const orders = useBlitzOrders();
  const found = useMemo(() => (query.trim() ? searchItems(items, query) : groupItemsThen(items, settings.groupBy, settings.thenBy, now, multiMachine)), [items, query, settings.groupBy, settings.thenBy, now, multiMachine]);
  const projectLimit = limits[PROJECTS] ?? SESSIONS_FIRST;
  const groups = useMemo(() => {
    if (query.trim() || !isOrdered(settings.groupBy)) return found;
    return keepOrder(settings.groupBy === "project" ? visibleProjects(found, projectLimit, openKey) : found, orders[settings.groupBy]);
  }, [found, query, settings.groupBy, projectLimit, openKey, orders]);
  const offline = machines.filter((machine) => machine.status !== "this" && !machine.loaded && !machine.loading);
  const reading = machines.filter((machine) => machine.loading && !machine.loaded && (loaded || machine.status !== "this"));

  // Entering Blitz with nothing open, it opens the Session at the top so there is work in front of the user.
  // Never after the user opened one themselves: the list would take over what they asked for.
  const openedFirst = useRef(back);
  // Never an unread one: opening it for the user would mark it read.
  const first = groups.flatMap((group) => group.entries).find((entry): entry is Extract<BlitzEntry, { kind: "session" }> => entry.kind === "session" && !entry.item.buddy && entry.item.state !== "unread" && selfOf(entry.item).state !== "unread")?.item;
  const firstNow = useRef(first && selfOf(first));
  useEffect(() => { firstNow.current = first && selfOf(first); });
  useEffect(() => {
    if (openedFirst.current || !loaded) return;
    if (openKey || settings.view !== "list" || blitzOpenedByUser()) { openedFirst.current = true; return; }
    // The list is there before the workspace is: what was open last gets time to come back.
    const timer = window.setTimeout(() => {
      openedFirst.current = true;
      // A new Session being written stays on screen.
      if (firstNow.current && !blitzOpenedByUser() && !newSessionShown()) void open(firstNow.current);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [loaded, openKey, open, settings.view]);

  // Coming in with a Session open (from the board, say), its row is in view.
  const revealed = useRef(back);
  useEffect(() => {
    if (revealed.current || !loaded) return;
    revealed.current = true;
    listRef.current?.querySelector("[aria-current='true']")?.scrollIntoView({ block: "center" });
  }, [loaded]);

  const onRowClick = (event: MouseEvent, item: BlitzItem) => {
    if (event.metaKey || event.ctrlKey) { togglePick(item.key); return; }
    void open(item);
  };

  // Up and Down walk the rows, Enter opens, Space picks.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-blitz-row]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
    if (next) { event.preventDefault(); next.focus(); }
  };

  // A folded parent shows the state and time of all it stands for; `row` is that, `item` the Session.
  const renderSession = (item: BlitzItem, nested = false, inTask = false, row = item, fold?: { open: boolean; onToggle: () => void }) => {
    const agent = resolveAgentIcon(item.agent);
    const AgentMark = agent.Component;
    const byProject = (settings.groupBy === "project" || settings.thenBy === "project") && !query;
    const isPicked = picked.includes(item.key);
    const age = row.updatedAt ? shortAgo(row.updatedAt, now) : "";
    return (
      <div key={item.key} className={`orbit-session-row blitz-row${item.buddy ? "" : " has-menu"}${item.key === openKey ? " is-selected" : ""}${item.pinned ? " is-pinned" : ""}${isPicked ? " is-picked" : ""}${row.state ? ` is-${row.state}` : ""}`}>
        {fold && <button type="button" className="blitz-kids-toggle" aria-expanded={fold.open} aria-label={fold.open ? `Collapse ${item.title}` : `Expand ${item.title}`} onClick={fold.onToggle}><ChevronRight size={11} strokeWidth={2} className={fold.open ? "is-open" : undefined} aria-hidden="true" /></button>}
        <button
          type="button"
          data-blitz-row
          className={`orbit-row orbit-session${nested ? " blitz-nested" : ""}`}
          title={`${item.title}\n${whereText(item, multiMachine)}${row.updatedAt ? ` · ${age} ago` : ""}\n⌘-click to pick for side by side`}
          aria-current={item.key === openKey ? "true" : undefined}
          onClick={(event) => onRowClick(event, item)}
          onKeyDown={(event) => { if (event.key === " ") { event.preventDefault(); togglePick(item.key); } }}
        >
          {byProject || nested
            ? <span className="orbit-session-agent" title={agent.label} aria-hidden="true"><AgentMark size={14} /></span>
            : <SessionMark item={item} />}
          <span className="blitz-row-text">
            <span className="orbit-truncate blitz-row-title">{item.title}</span>
            {!nested && !inTask && <span className="orbit-truncate blitz-row-where">{whereText(item, multiMachine && settings.groupBy !== "machine" && settings.thenBy !== "machine" && !byProject, !byProject)}</span>}
          </span>
          {item.readonly && <History size={13} strokeWidth={1.7} className="orbit-session-readonly" aria-label="Read-only history" />}
          {row.state ? <StateMark state={row.state} /> : <span className="blitz-row-age">{age}</span>}
        </button>
        <button type="button" className="orbit-session-pin" title={item.pinned ? "Unpin" : "Pin"} aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`} aria-pressed={item.pinned} onClick={() => togglePin(item)}>
          <Pin size={14} strokeWidth={1.7} className="orbit-pin-icon" /><PinOff size={14} strokeWidth={1.7} className="orbit-unpin-icon" />
        </button>
        {!item.buddy && <div className="orbit-row-menu"><BlitzSessionMenu item={item} triggerClassName="orbit-more-button" /></div>}
      </div>
    );
  };

  // As in the workspace's own list: Sessions an Agent spawned sit under the one that spawned them.
  const renderNode = (item: BlitzItem, nested = false, inTask = false): ReactNode => {
    const { kids } = item;
    const self = selfOf(item);
    if (!kids?.length) return renderSession(self, nested, inTask);
    const isOpen = openKids[item.key] ?? (openKey !== item.key && holds(item, openKey));
    const limit = limits[`${item.key}#kids`] ?? SESSIONS_FIRST;
    const shown = isOpen ? pageRows(kids, limit, (kid) => isLive(kid) || holds(kid, openKey)) : peekingKids(item, openKey);
    return (
      <div key={item.key} className="blitz-branch">
        {renderSession(self, nested, inTask, isOpen ? self : item, { open: isOpen, onToggle: () => setOpenKids((o) => ({ ...o, [item.key]: !isOpen })) })}
        {shown.length > 0 && <div className="blitz-kids">
          {shown.map((kid) => (isOpen ? renderNode(kid, true) : renderSession(kid, true)))}
          {isOpen && <SessionMoreRow
            nested
            hidden={kids.length - shown.length}
            extended={limit > SESSIONS_FIRST && kids.length > SESSIONS_FIRST}
            onMore={() => setLimits((l) => ({ ...l, [`${item.key}#kids`]: limit + SESSIONS_STEP }))}
            onLess={() => setLimits((l) => ({ ...l, [`${item.key}#kids`]: SESSIONS_FIRST }))}
          />}
        </div>}
      </div>
    );
  };

  const renderSeries = (entry: Extract<BlitzEntry, { kind: "series" }>) => {
    const isOpen = !!openSeries[entry.key];
    const latest = entry.items[0];
    const age = latest.updatedAt ? shortAgo(latest.updatedAt, now) : "";
    return (
      <div key={entry.key} className="blitz-series">
        <div className={`orbit-session-row blitz-row${entry.items.some((i) => holds(i, openKey)) && !isOpen ? " is-selected" : ""}`}>
          <button type="button" data-blitz-row className="orbit-row orbit-session" aria-expanded={isOpen} title={`${entry.routine.name} in ${entry.projectName}\nClick to open the latest run`} onClick={() => open(selfOf(latest))}>
            <span className="blitz-series-mark" aria-hidden="true"><Repeat size={11} strokeWidth={2} /></span>
            <span className="blitz-row-text">
              <span className="orbit-truncate blitz-row-title">{entry.routine.name}</span>
              <span className="orbit-truncate blitz-row-where">Routine · {entry.projectName}</span>
            </span>
            <span className="blitz-row-age">{age}</span>
          </button>
          <button type="button" className="orbit-session-pin blitz-series-toggle" title={isOpen ? "Hide runs" : "Show runs"} aria-label={isOpen ? "Hide runs" : "Show runs"} onClick={() => setOpenSeries((s) => ({ ...s, [entry.key]: !isOpen }))}>
            <ChevronDown size={14} className={isOpen ? "" : "is-collapsed"} />
          </button>
        </div>
        {isOpen && <div className="blitz-series-runs">{entry.items.slice(0, expanded[entry.key] ? undefined : 8).map((item) => renderNode(item, true))}
          {entry.items.length > 8 && !expanded[entry.key] && (
            <button type="button" className="orbit-row orbit-session blitz-more blitz-nested" onClick={() => setExpanded((e) => ({ ...e, [entry.key]: true }))}>Show more runs</button>
          )}
        </div>}
      </div>
    );
  };

  const renderEntries = (group: BlitzGroup, rows = SESSIONS_FIRST, inTask = false) => {
    // Search results are one long list to look through, not a group to keep short.
    const first = query.trim() ? 50 : rows;
    const limit = limits[group.key] ?? first;
    const shown = visibleEntries(group, limit, openKey);
    return <>
      {shown.map((entry) => (entry.kind === "session" ? renderNode(entry.item, false, inTask) : renderSeries(entry)))}
      <SessionMoreRow
        hidden={group.entries.length - shown.length}
        extended={limit > first && group.entries.length > first}
        onMore={() => setLimits((l) => ({ ...l, [group.key]: limit + SESSIONS_STEP }))}
        onLess={() => setLimits((l) => ({ ...l, [group.key]: first }))}
      />
    </>;
  };

  // Every state shows; of anything else there may be dozens, and the next group must stay in reach.
  // Those last worked in are the ones shown, each in its set place.
  const sectionsOf = (group: BlitzGroup) => {
    if (settings.thenBy === "status") return group.sections ?? [];
    const shown = visibleSections(group.sections ?? [], limits[`${group.key}#`] ?? SECTIONS_FIRST, openKey);
    return isOrdered(settings.thenBy) ? keepOrder(shown, orders[settings.thenBy], `${group.key}/`) : shown;
  };
  const groupMove = !query.trim() && isOrdered(settings.groupBy) ? settings.groupBy : null;
  const sectionMove = isOrdered(settings.thenBy) ? settings.thenBy : null;

  const renderGroup = (group: BlitzGroup) => {
    const isCollapsed = collapsed[group.key] ?? false;
    return (
      <div key={group.key} {...(groupMove && { [MOVE_KEY]: group.key })} className={`orbit-section blitz-group is-${group.tone}${settings.thenBy !== "none" && !query.trim() ? " is-split" : ""}`}>
        <div className="orbit-task-section-heading">
          <button type="button" className="orbit-task-section-toggle" {...(groupMove && moveHandle(groupMove))} aria-expanded={!isCollapsed} onClick={() => setCollapsed((c) => ({ ...c, [group.key]: !isCollapsed }))}>
            <HeadMark group={group} by={query.trim() ? "project" : settings.groupBy} />
            <GroupName group={group} />
            {group.tone === "attention" && settings.groupBy !== "status" && <span className="blitz-tone-dot" aria-hidden="true" />}
            <ChevronDown size={13} className={isCollapsed ? "is-collapsed" : ""} />
          </button>
        </div>
        {!isCollapsed && <div className="blitz-group-rows">
          {group.sections ? sectionsOf(group).map((section) => (
            <div key={section.key} {...(sectionMove && { [MOVE_KEY]: section.key.slice(group.key.length + 1) })} className="blitz-section">
              <button type="button" className="blitz-subhead" {...(sectionMove && moveHandle(sectionMove))} aria-expanded={!collapsed[section.key]} onClick={() => setCollapsed((c) => ({ ...c, [section.key]: !c[section.key] }))}>
                {settings.thenBy !== "none" && <HeadMark group={section} by={settings.thenBy} section />}
                <GroupName group={section} />
                {section.tone === "attention" && settings.thenBy !== "status" && <span className="blitz-tone-dot" aria-hidden="true" />}
                <ChevronDown size={12} className={collapsed[section.key] ? "is-collapsed" : ""} aria-hidden="true" />
              </button>
              {!collapsed[section.key] && renderEntries(section, SECTION_ROWS, settings.thenBy === "task")}
            </div>
          )) : renderEntries(group)}
          {group.sections && settings.thenBy !== "none" && (
            <SessionMoreRow
              label={MORE_SECTIONS[settings.thenBy]}
              hidden={group.sections.length - sectionsOf(group).length}
              extended={(limits[`${group.key}#`] ?? SECTIONS_FIRST) > SECTIONS_FIRST}
              onMore={() => setLimits((l) => ({ ...l, [`${group.key}#`]: (l[`${group.key}#`] ?? SECTIONS_FIRST) + SECTIONS_STEP }))}
              onLess={() => setLimits((l) => ({ ...l, [`${group.key}#`]: SECTIONS_FIRST }))}
            />
          )}
        </div>}
      </div>
    );
  };

  const motion = animate ? " orbit-blitz-in" : "";
  return (
    <>
      <div className={`orbit-project blitz-head orbit-ui${motion}`}>
        {!isMobile && <Segmented size="sm" block ariaLabel="Blitz view" value={settings.view} onChange={setBlitzView} options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} />}
        <div className="blitz-head-row">
          <SearchField className="blitz-search" label="Search every session" value={query} onChange={setQuery} onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }} />
          <GroupByMenu value={settings.groupBy} onChange={setBlitzGroupBy} thenBy={settings.thenBy} onThenBy={setBlitzThenBy} multiMachine={multiMachine} compact />
        </div>
      </div>
      <div className={`orbit-scroll${motion}`}>
        <section ref={listRef} className={`orbit-session-area blitz-list${back ? " is-back" : ""}`} aria-label="Sessions everywhere" onKeyDown={onKeyDown}>
          {!loaded && (
            <div className="orbit-section">
              {[0, 1, 2, 3].map((n) => <div key={n} className="orbit-row orbit-session orbit-session-status" role="status" aria-label="Loading sessions"><span className="orbit-session-placeholder" /></div>)}
            </div>
          )}
          {loaded && query.trim() && !groups.length && <p className="orbit-section-label">No session matches “{query.trim()}”.</p>}
          {loaded && !query.trim() && !items.length && <p className="orbit-section-label">No session yet in any project.</p>}
          {groups.map(renderGroup)}
          {groupMove === "project" && (
            <SessionMoreRow
              label={MORE_SECTIONS.project}
              hidden={found.length - groups.length}
              extended={projectLimit > SESSIONS_FIRST && found.length > SESSIONS_FIRST}
              onMore={() => setLimits((l) => ({ ...l, [PROJECTS]: projectLimit + SESSIONS_STEP }))}
              onLess={() => setLimits((l) => ({ ...l, [PROJECTS]: SESSIONS_FIRST }))}
            />
          )}
          {reading.map((machine) => (
            <p key={machine.id} className="blitz-offline is-reading" role="status"><span className="blitz-reading-dot" aria-hidden="true" />Reading {machine.name}…</p>
          ))}
          {offline.map((machine) => (
            <p key={machine.id} className="blitz-offline" title={machine.error ?? undefined}><CloudOff size={13} aria-hidden="true" />{machine.name} {machine.error ? "couldn't be read" : "is offline"}</p>
          ))}
        </section>
      </div>
      {picked.length > 0 && <BlitzPickBar />}
    </>
  );
}
