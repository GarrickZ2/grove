import type { BlitzItem } from "./blitzModel";
import { BuddyAvatar } from "../../components/Buddy/BuddyAvatar";
import { Check, Layers, type LucideIcon } from "lucide-react";
import { useTheme } from "../../context";
import { getProjectStyle } from "../../utils/projectStyle";
import { usePopover } from "../ui";
import { THEN_BY, type BlitzGroupBy } from "./blitzMode";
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

/** Picks how Sessions are grouped; the list and the board share it. Machine is offered once there is more than one. */
export function GroupByMenu({ value, onChange, thenBy, onThenBy, multiMachine, compact = false }: { value: BlitzGroupBy; onChange: (value: BlitzGroupBy) => void; thenBy: BlitzGroupBy | "none"; onThenBy: (value: BlitzGroupBy | "none") => void; multiMachine: boolean; compact?: boolean }) {
  const { open, close, toggle, rootRef } = usePopover();
  const current = GROUP_OPTIONS.find((option) => option.id === value) ?? GROUP_OPTIONS[0];
  const Icon = current.icon;
  const second = GROUP_OPTIONS.find((option) => option.id === thenBy);
  const offered = GROUP_OPTIONS.filter((option) => option.id !== "machine" || multiMachine || value === "machine");
  const splits = offered.filter((option) => THEN_BY[value].includes(option.id));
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
          {offered.map((option) => row(option.id, option.title, option.icon, option.id === value, () => onChange(option.id)))}
          <div className="blitz-menu-sep" role="separator" />
          <div className="blitz-menu-label" aria-hidden="true">Split each {GROUP_NOUN[value]} by</div>
          {row("none", "Nothing", null, thenBy === "none", () => { close(); onThenBy("none"); })}
          {splits.map((option) => row(`then-${option.id}`, option.title, option.icon, thenBy === option.id, () => { close(); onThenBy(option.id); }))}
        </div>
      )}
    </span>
  );
}
