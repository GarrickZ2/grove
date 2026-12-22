import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ChevronDown, CloudOff, History, Pin, PinOff, Repeat, Zap } from "lucide-react";
import { resolveAgentIcon } from "../../utils/agentIcon";
import { Segmented, SearchField, shortAgo, useNow } from "../ui";
import { setBlitzGroupBy, setBlitzThenBy, setBlitzView, useBlitzSettings, blitzOpenedByUser } from "./blitzMode";
import { groupItemsThen, HOME_MACHINE, needsYou, searchItems, visibleEntries, withEveryState, type BlitzEntry, type BlitzGroup, type BlitzItem } from "./blitzModel";
import { useBlitzData } from "./blitzContext";
import { SessionMoreRow } from "../../components/Layout/SessionMoreRow";
import { SESSIONS_FIRST, SESSIONS_STEP } from "../../components/Layout/sessionPaging";
import { BlitzPickBar } from "./BlitzPickBar";
import { GroupByMenu, ProjectMark, SessionMark, StateMark } from "./blitzParts";
import { whereText } from "./blitzText";
import "./blitz.css";

/** Status always lists its states, empty ones too: "0 need you" is worth seeing. */
function grouped(...args: Parameters<typeof groupItemsThen>): BlitzGroup[] {
  const groups = groupItemsThen(...args);
  return args[1] === "status" && args[0].length > 0 ? withEveryState(groups) : groups;
}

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
  const { items, machines, loaded, openKey, open, togglePin, picked, togglePick, query, setQuery } = useBlitzData();
  const now = useNow(30_000);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Rows listed per group, once "Show more" was used.
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [openSeries, setOpenSeries] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement>(null);

  const multiMachine = machines.length > 1;
  const groups = useMemo(() => (query.trim() ? searchItems(items, query) : grouped(items, settings.groupBy, settings.thenBy, now, multiMachine)), [items, query, settings.groupBy, settings.thenBy, now, multiMachine]);
  const waiting = items.filter(needsYou).length;
  const offline = machines.filter((machine) => machine.status !== "this" && !machine.loaded);

  // Entering Blitz with nothing open, it opens the Session at the top so there is work in front of the user.
  // Never after the user opened one themselves: the list would take over what they asked for.
  // A Buddy is never opened for the user: it would leave Blitz for the Buddy page.
  const openedFirst = useRef(false);
  const first = groups.flatMap((group) => group.entries).find((entry): entry is Extract<BlitzEntry, { kind: "session" }> => entry.kind === "session" && !entry.item.buddy)?.item;
  useEffect(() => {
    if (openedFirst.current || !loaded) return;
    openedFirst.current = true;
    if (!openKey && first && settings.view === "list" && !blitzOpenedByUser()) void open(first);
  }, [loaded, openKey, first, open, settings.view]);

  // Coming in with a Session open (from the board, say), its row is in view.
  const revealed = useRef(false);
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

  const renderSession = (item: BlitzItem, nested = false) => {
    const agent = resolveAgentIcon(item.agent);
    const AgentMark = agent.Component;
    const byProject = settings.groupBy === "project" && !query;
    const isPicked = picked.includes(item.key);
    const age = item.updatedAt ? shortAgo(item.updatedAt, now) : "";
    return (
      <div key={item.key} className={`orbit-session-row blitz-row${item.key === openKey ? " is-selected" : ""}${item.pinned ? " is-pinned" : ""}${isPicked ? " is-picked" : ""}${item.state ? ` is-${item.state}` : ""}`}>
        <button
          type="button"
          data-blitz-row
          className={`orbit-row orbit-session${nested ? " blitz-nested" : ""}`}
          title={`${item.title}\n${whereText(item, multiMachine)}${item.updatedAt ? ` · ${age} ago` : ""}\n⌘-click to pick for side by side`}
          aria-current={item.key === openKey ? "true" : undefined}
          onClick={(event) => onRowClick(event, item)}
          onKeyDown={(event) => { if (event.key === " ") { event.preventDefault(); togglePick(item.key); } }}
        >
          {byProject || nested
            ? <span className="orbit-session-agent" title={agent.label} aria-hidden="true"><AgentMark size={14} /></span>
            : <SessionMark item={item} />}
          <span className="blitz-row-text">
            <span className="orbit-truncate blitz-row-title">{item.title}</span>
            {!nested && <span className="orbit-truncate blitz-row-where">{whereText(item, item.machineId !== HOME_MACHINE && settings.groupBy !== "machine" && !byProject, !byProject)}</span>}
          </span>
          {item.readonly && <History size={13} strokeWidth={1.7} className="orbit-session-readonly" aria-label="Read-only history" />}
          {item.state ? <StateMark state={item.state} /> : <span className="blitz-row-age">{age}</span>}
        </button>
        <button type="button" className="orbit-session-pin" title={item.pinned ? "Unpin" : "Pin"} aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`} aria-pressed={item.pinned} onClick={() => togglePin(item)}>
          <Pin size={14} strokeWidth={1.7} className="orbit-pin-icon" /><PinOff size={14} strokeWidth={1.7} className="orbit-unpin-icon" />
        </button>
      </div>
    );
  };

  const renderSeries = (entry: Extract<BlitzEntry, { kind: "series" }>) => {
    const isOpen = !!openSeries[entry.key];
    const latest = entry.items[0];
    const age = latest.updatedAt ? shortAgo(latest.updatedAt, now) : "";
    return (
      <div key={entry.key} className="blitz-series">
        <div className={`orbit-session-row blitz-row${entry.items.some((i) => i.key === openKey) && !isOpen ? " is-selected" : ""}`}>
          <button type="button" data-blitz-row className="orbit-row orbit-session" aria-expanded={isOpen} title={`${entry.routine.name} · ${entry.items.length} runs in ${entry.projectName}\nClick to open the latest run`} onClick={() => open(latest)}>
            <span className="blitz-series-mark" aria-hidden="true"><Repeat size={11} strokeWidth={2} /></span>
            <span className="blitz-row-text">
              <span className="orbit-truncate blitz-row-title">{entry.routine.name}</span>
              <span className="orbit-truncate blitz-row-where">Routine · {entry.projectName}</span>
            </span>
            <span className="blitz-row-count">{entry.items.length}</span>
            <span className="blitz-row-age">{age}</span>
          </button>
          <button type="button" className="orbit-session-pin blitz-series-toggle" title={isOpen ? "Hide runs" : "Show runs"} aria-label={isOpen ? "Hide runs" : "Show runs"} onClick={() => setOpenSeries((s) => ({ ...s, [entry.key]: !isOpen }))}>
            <ChevronDown size={14} className={isOpen ? "" : "is-collapsed"} />
          </button>
        </div>
        {isOpen && <div className="blitz-series-runs">{entry.items.slice(0, expanded[entry.key] ? undefined : 8).map((item) => renderSession(item, true))}
          {entry.items.length > 8 && !expanded[entry.key] && (
            <button type="button" className="orbit-row orbit-session blitz-more blitz-nested" onClick={() => setExpanded((e) => ({ ...e, [entry.key]: true }))}>Show {entry.items.length - 8} more runs</button>
          )}
        </div>}
      </div>
    );
  };

  const renderEntries = (group: BlitzGroup) => {
    // Search results are one long list to look through, not a group to keep short.
    const first = query.trim() ? 50 : SESSIONS_FIRST;
    const limit = limits[group.key] ?? first;
    const shown = visibleEntries(group, limit, openKey);
    return <>
      {shown.map((entry) => (entry.kind === "session" ? renderSession(entry.item) : renderSeries(entry)))}
      <SessionMoreRow
        hidden={group.entries.length - shown.length}
        extended={limit > first && group.entries.length > first}
        onMore={() => setLimits((l) => ({ ...l, [group.key]: limit + SESSIONS_STEP }))}
        onLess={() => setLimits((l) => ({ ...l, [group.key]: first }))}
      />
    </>;
  };

  const renderGroup = (group: BlitzGroup) => {
    const isCollapsed = collapsed[group.key] ?? false;
    const empty = group.entries.length === 0;
    return (
      <div key={group.key} className={`orbit-section blitz-group is-${group.tone}${empty ? " is-empty" : ""}`}>
        <div className="orbit-task-section-heading">
          <button type="button" className="orbit-task-section-toggle" aria-expanded={!isCollapsed && !empty} disabled={empty} onClick={() => setCollapsed((c) => ({ ...c, [group.key]: !isCollapsed }))}>
            {group.tone === "attention" && !empty && <span className="blitz-tone-dot" aria-hidden="true" />}
            {group.projectId && <ProjectMark projectId={group.projectId} size={14} />}
            <span>{group.label}</span>
            {group.detail && <span className="blitz-group-detail">{group.detail}</span>}
            <span className="blitz-group-count">{group.entries.length}</span>
            {!empty && <ChevronDown size={13} className={isCollapsed ? "is-collapsed" : ""} />}
          </button>
        </div>
        {!isCollapsed && !empty && <div className="blitz-group-rows">
          {group.sections ? group.sections.map((section) => (
            <div key={section.key} className="blitz-section">
              <button type="button" className="blitz-subhead" aria-expanded={!collapsed[section.key]} onClick={() => setCollapsed((c) => ({ ...c, [section.key]: !c[section.key] }))}>
                {section.tone === "attention" && <span className="blitz-tone-dot" aria-hidden="true" />}
                {section.projectId && <ProjectMark projectId={section.projectId} size={12} />}
                <span className="orbit-truncate">{section.label}{section.detail && <span className="blitz-group-detail">{section.detail}</span>}</span>
                <span className="blitz-group-count">{section.entries.length}</span>
                <ChevronDown size={12} className={collapsed[section.key] ? "is-collapsed" : ""} aria-hidden="true" />
              </button>
              {!collapsed[section.key] && renderEntries(section)}
            </div>
          )) : renderEntries(group)}
        </div>}
      </div>
    );
  };

  const motion = animate ? " orbit-blitz-in" : "";
  return (
    <>
      <div className={`orbit-project blitz-head orbit-ui${motion}`}>
        <div className="blitz-head-row">
          <span className="orbit-project-icon blitz-head-icon"><Zap size={12} /></span>
          <span className="blitz-head-title">Blitz</span>
          {waiting > 0 && <span className="blitz-head-waiting" title={`${waiting} need you`}>{waiting}</span>}
          <Segmented size="sm" ariaLabel="Blitz view" value={settings.view} onChange={setBlitzView} options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} />
        </div>
        <div className="blitz-head-row">
          <SearchField className="blitz-search" label="Search every session" value={query} onChange={setQuery} onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }} />
          <GroupByMenu value={settings.groupBy} onChange={setBlitzGroupBy} thenBy={settings.thenBy} onThenBy={setBlitzThenBy} multiMachine={machines.length > 1} compact />
        </div>
      </div>
      <div className={`orbit-scroll${motion}`}>
        <section ref={listRef} className="orbit-session-area blitz-list" aria-label="Sessions everywhere" onKeyDown={onKeyDown}>
          {!loaded && (
            <div className="orbit-section">
              {[0, 1, 2, 3].map((n) => <div key={n} className="orbit-row orbit-session orbit-session-status" role="status" aria-label="Loading sessions"><span className="orbit-session-placeholder" /></div>)}
            </div>
          )}
          {loaded && query.trim() && !groups.length && <p className="orbit-section-label">No session matches “{query.trim()}”.</p>}
          {loaded && !query.trim() && !items.length && <p className="orbit-section-label">No session yet in any project.</p>}
          {groups.map(renderGroup)}
          {offline.map((machine) => (
            <p key={machine.id} className="blitz-offline" title={machine.error ?? undefined}><CloudOff size={13} aria-hidden="true" />{machine.name} {machine.error ? "couldn't be read" : "is offline"}</p>
          ))}
        </section>
      </div>
      {picked.length > 0 && <BlitzPickBar />}
    </>
  );
}
