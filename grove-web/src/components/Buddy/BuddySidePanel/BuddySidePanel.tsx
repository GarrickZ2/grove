import { useRef, useState, type ReactNode } from "react";
import { HostFileView } from "../../ui/HostFileView";
import { Bookmark, Clock, List, Phone, SlidersHorizontal, X } from "lucide-react";
import { CallsPanel } from "../../Tasks/TaskView/call/CallsPanel";
import { BuddyAvatar } from "../BuddyAvatar";
import type { Buddy } from "../../../api/buddies";
import { BuddySettings } from "./BuddySettings";
import { BuddyRoutines } from "./BuddyRoutines";
import { BuddyDelegations } from "./BuddyDelegations";
import { useBuddyDelegationsContext } from "../delegations/buddyDelegationsContext";
import { MemoryPage } from "../../Memory/MemoryPage";
import { readBuddyPreference, writeBuddyPreference } from "../buddyStorage";

export type BuddyPanelTab = "delegations" | "calls" | "routines" | "memory" | "settings";
/** What the Buddy handed off comes first. */
const TABS: { id: BuddyPanelTab; label: string; Icon: typeof List }[] = [
  { id: "delegations", label: "Delegations", Icon: List },
  { id: "calls", label: "Calls", Icon: Phone },
  { id: "routines", label: "Routines", Icon: Clock },
  { id: "memory", label: "Memory", Icon: Bookmark },
  { id: "settings", label: "Settings", Icon: SlidersHorizontal },
];
/** The Buddy panel's column: its width (dragged, kept under widthKey) and resize handle. */
function BuddyPanelFrame({ label, widthKey, defaultWidth, children }: { label: string; widthKey: string; defaultWidth: number; children: ReactNode }) {
  const [width, setWidth] = useState(() => Math.max(320, Math.min(Math.max(320, window.innerWidth - 600), Number(readBuddyPreference(widthKey, String(defaultWidth))) || defaultWidth)));
  const drag = useRef<{ x: number; width: number } | null>(null);
  const resize = (next: number) => { const value = Math.round(Math.max(320, Math.min(Math.max(320, window.innerWidth - 600), next))); setWidth(value); writeBuddyPreference(widthKey, String(value)); };
  return <aside className="buddy-side-panel" style={{ width }} aria-label={label}>
    <button type="button" role="separator" aria-label="Resize Buddy panel" aria-orientation="vertical" aria-valuenow={width} aria-valuemin={320} className="buddy-panel-resizer" onPointerDown={(event) => { drag.current = { x: event.clientX, width }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={(event) => { if (drag.current) resize(drag.current.width + drag.current.x - event.clientX); }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onKeyDown={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); resize(width + (event.key === "ArrowLeft" ? 20 : -20)); } }} />
    {children}
  </aside>;
}

/** A file a link in the conversation points to, read-only, in the Buddy panel's place. Its × goes back to what the panel showed.
 *  Pages and documents need more room than the panel's tabs, so it keeps a width of its own. */
export function BuddyFilePanel({ path, onClose }: { path: string; onClose: () => void }) {
  return <BuddyPanelFrame label="File" widthKey="file-panel-width" defaultWidth={Math.round(window.innerWidth * 0.4)}><HostFileView key={path} path={path} onClose={onClose} /></BuddyPanelFrame>;
}

/** On desktop the header toggle opens and closes the panel; only the phone sheet needs its own close button. */
export function BuddySidePanel({ buddy, tab, onTab, onChanged, onArchive, onClose, closable = false }: { buddy: Buddy; tab: BuddyPanelTab; onTab: (tab: BuddyPanelTab) => void; onChanged: (buddy: Buddy) => void; onArchive: () => void; onClose: () => void; closable?: boolean }) {
  const needsYou = useBuddyDelegationsContext().items.filter((item) => item.status === "waiting").length;
  return <BuddyPanelFrame label="Buddy panel" widthKey="panel-width" defaultWidth={340}>
    {closable && <button type="button" className="buddy-icon-button buddy-panel-close" aria-label="Close panel" onClick={onClose}><X /></button>}
    <div className="buddy-profile">
      <span className="buddy-profile-avatar"><BuddyAvatar id={buddy.id} avatar={buddy.avatar} size={84} state={buddy.status} /></span>
      <h2>{buddy.name}</h2>
      {(buddy.role || buddy.description) && <p>{buddy.role || buddy.description}</p>}
    </div>
    <div className="buddy-panel-tabs is-segmented" role="tablist" aria-label="Buddy panel tabs">{TABS.map(({ id, label, Icon }) => <button type="button" role="tab" key={id} id={`buddy-tab-${id}`} aria-controls="buddy-panel-content" aria-selected={id === tab} aria-label={id === "delegations" && needsYou > 0 ? `${label}, ${needsYou} need you` : label} title={label} onClick={() => onTab(id)}><Icon aria-hidden="true" />{id === "delegations" && needsYou > 0 && <span className="buddy-tab-dot" aria-hidden="true" />}</button>)}</div>
    <div id="buddy-panel-content" className="buddy-panel-content" role="tabpanel" aria-labelledby={`buddy-tab-${tab}`} key={`${buddy.id}-${tab}`}>
      {tab === "settings" ? <BuddySettings buddy={buddy} onChanged={onChanged} onArchive={onArchive} /> : tab === "memory" ? <MemoryPage buddy={buddy} /> : tab === "delegations" ? <BuddyDelegations buddy={buddy} /> : tab === "calls" ? <CallsPanel projectId={buddy.project_hash} taskId={buddy.local_task_id} turns={false} /> : <BuddyRoutines buddy={buddy} onMemory={() => onTab("memory")} />}
    </div>
  </BuddyPanelFrame>;
}
