import { LOCAL_TASK_ID, ROUTINES, type BlitzGroup, type BlitzItem } from "./blitzModel";
import { BuddyAvatar } from "../../components/Buddy/BuddyAvatar";
import { Check, GitBranch, Laptop, Layers, Repeat, Sprout, type LucideIcon } from "lucide-react";
import { useTheme } from "../../context";
import { getProjectStyle } from "../../utils/projectStyle";
import { usePopover } from "../ui";
import { THEN_BY, type BlitzGroupBy, type BlitzSplitBy } from "./blitzMode";
import type { BlitzState } from "./blitzModel";
import { GROUP_NOUN, GROUP_OPTIONS, STATE_LABEL } from "./blitzText";

/** Where a Session lives at a glance: its Project's tile, or the Buddy's own face. */
export function SessionMark({ item, size = 16 }: { item: BlitzItem; size?: number }) {
  if (item.buddy) return <span className="blitz-buddy-mark" aria-hidden="true"><BuddyAvatar id={item.buddy.id} avatar={item.buddy.avatar} size={size + 2} state={item.buddy.status} /></span>;
  return <ProjectMark projectId={item.projectId} size={size} />;
}

/** A Project's own mark: the color and icon its selector uses. */
export function ProjectMark({ projectId, size = 16 }: { projectId: string; size?: number }) {
  const { theme } = useTheme();
  const style = getProjectStyle(projectId, theme.accentPalette);
  const Icon = style.Icon;
  return (
    <span className="blitz-project-mark" style={{ width: size, height: size, backgroundColor: style.color.bg }} aria-hidden="true">
      <Icon size={Math.round(size * 0.62)} style={{ color: style.color.fg }} />
    </span>
  );
}

/** The sidebar's own status marks: amber dot asks, spinner works, blue dot finished unread. */
export function StateMark({ state }: { state: BlitzState }) {
  if (!state) return null;
  const label = STATE_LABEL[state];
  const cls = state === "permission" || state === "input" ? " is-waiting" : state === "unread" ? " is-completed" : "";
  return <span className={`orbit-status${cls}`} title={label} aria-label={label} />;
}

/** What a group stands for: its Project's mark, or the Buddies' own. */
export function GroupMark({ group, size = 16 }: { group: BlitzGroup; size?: number }) {
  if (group.projectId) return <ProjectMark projectId={group.projectId} size={size} />;
  if (group.key.endsWith("|buddies")) return <span className="blitz-project-mark blitz-buddies-mark" style={{ width: size, height: size }} aria-hidden="true"><Sprout size={Math.round(size * 0.68)} /></span>;
  return null;
}

/** A group's name and, where there is more than one machine, whose it is. The machine gives way first. */
export function GroupName({ group }: { group: BlitzGroup }) {
  return (
    <span className="blitz-group-name" title={group.detail ? `${group.label} · ${group.detail}` : group.label}>
      <span className="blitz-group-label">{group.label}</span>
      {group.detail && <span className="blitz-group-detail">{group.detail}</span>}
    </span>
  );
}

/** A status heading's glyph: what each of the four states looks like at a glance. */
export function StatusGlyph({ tone, size = 14 }: { tone: BlitzGroup["tone"]; size?: number }) {
  return (
    <svg className={`blitz-glyph is-${tone}`} width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" strokeDasharray={tone === "plain" ? "2 1.6" : undefined} />
      {tone === "attention" && <path d="M7 4.2v3.2M7 9.6v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />}
      {tone === "live" && <path d="M7 3.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />}
      {tone === "done" && <path d="m4.6 7.1 1.7 1.7 3.1-3.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}

/** The mark every heading starts with, so names line up; a group's sits on a tile, a section's is plain. */
export function HeadMark({ group, by, section = false }: { group: BlitzGroup; by: BlitzSplitBy; section?: boolean }) {
  const option = GROUP_OPTIONS.find((entry) => entry.id === by);
  const Icon = by === "task" ? (group.key.endsWith(`|${LOCAL_TASK_ID}`) ? Laptop : group.key.endsWith(`|${ROUTINES}`) ? Repeat : GitBranch) : option?.icon;
  return (
    <span className={`blitz-head-mark${section ? " is-section" : ""}`} aria-hidden="true">
      {by === "status" ? <StatusGlyph tone={group.tone} size={section ? 14 : 16} />
        : by === "project" ? <GroupMark group={group} size={section ? 16 : 18} />
          : Icon && (section ? <Icon size={14} strokeWidth={1.8} /> : <span className="blitz-project-mark blitz-plain-mark"><Icon size={12} strokeWidth={2} /></span>)}
    </span>
  );
}

/** Picks how Sessions are grouped; the list and the board share it. Machine is offered once there is more than one. */
export function GroupByMenu({ value, onChange, thenBy, onThenBy, multiMachine, compact = false }: { value: BlitzGroupBy; onChange: (value: BlitzGroupBy) => void; thenBy: BlitzSplitBy | "none"; onThenBy: (value: BlitzSplitBy | "none") => void; multiMachine: boolean; compact?: boolean }) {
  const { open, close, toggle, rootRef } = usePopover();
  const current = GROUP_OPTIONS.find((option) => option.id === value) ?? GROUP_OPTIONS[0];
  const Icon = current.icon;
  const second = GROUP_OPTIONS.find((option) => option.id === thenBy);
  const offered = GROUP_OPTIONS.filter((option) => option.id !== "machine" || multiMachine || value === "machine");
  const groupings = offered.filter((option): option is typeof option & { id: BlitzGroupBy } => option.id !== "task");
  const splits = THEN_BY[value].flatMap((id) => offered.filter((option) => option.id === id));
  const row = (id: string, title: string, OptionIcon: LucideIcon | null, selected: boolean, pick: () => void) => (
    <button key={id} type="button" role="menuitemradio" aria-checked={selected} className={`blitz-menu-row${selected ? " is-selected" : ""}`} onClick={pick}>
      <span className="blitz-menu-row-ic" aria-hidden="true">{OptionIcon && <OptionIcon size={14} strokeWidth={1.8} />}</span>
      <span>{title}</span>
      {selected && <Check size={13} className="blitz-menu-row-check" aria-hidden="true" />}
    </button>
  );
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <button type="button" className={`blitz-groupby${compact ? " is-compact" : ""}${open ? " is-open" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={`Group by ${current.title}${second ? `, then ${second.title}` : ""}`} title={`Group by ${current.title}${second ? `, then ${second.title}` : ""}`} onClick={toggle}>
        {compact ? <Icon size={14} strokeWidth={1.8} aria-hidden="true" /> : <><Layers size={14} strokeWidth={1.8} aria-hidden="true" /><span>{current.title}{second ? <span className="blitz-groupby-then"> › {second.title}</span> : null}</span></>}
      </button>
      {open && (
        <div className="oui-pop blitz-groupby-menu" role="menu" aria-label="Group by">
          <div className="blitz-menu-label" aria-hidden="true">Group by</div>
          {/* Stays open: the split under it follows the choice. */}
          {groupings.map((option) => row(option.id, option.title, option.icon, option.id === value, () => onChange(option.id)))}
          <div className="blitz-menu-sep" role="separator" />
          <div className="blitz-menu-label" aria-hidden="true">Split each {GROUP_NOUN[value]} by</div>
          {row("none", "Nothing", null, thenBy === "none", () => { close(); onThenBy("none"); })}
          {splits.map((option) => row(`then-${option.id}`, option.title, option.icon, thenBy === option.id, () => { close(); onThenBy(option.id); }))}
        </div>
      )}
    </span>
  );
}
