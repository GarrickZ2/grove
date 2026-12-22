import { useState } from "react";
import { Bell, Settings, SquarePen, X, Zap } from "lucide-react";
import { useNotifications, useTheme } from "../../context";
import { appIconAssetUrl } from "../../data/appIcons";
import { LogoBrand } from "../../components/Layout/LogoBrand";
import { OrbitNotificationPopover } from "../../components/Layout/OrbitNotificationPopover";
import { OrbitUpdateEntry } from "../../components/Layout/OrbitUpdateEntry";
import { useBlitzData } from "./blitzContext";
import { setBlitzMode } from "./blitzMode";
import type { BlitzItem } from "./blitzModel";

export interface BlitzHeaderActions {
  onSettings: () => void;
  onNavigate: (page: string, data?: Record<string, unknown>) => void;
}

/** The mode Grove is in, and the way out of it: under the pointer the bolt turns into a cross. */
export function BlitzModeButton() {
  return <button type="button" className="blitz-mode" title="Leave Blitz (⇧⌘A)" aria-label="Leave Blitz" onClick={() => setBlitzMode(false)}><Zap size={13} aria-hidden="true" /><X size={13} aria-hidden="true" />Blitz</button>;
}

/** Starts a Session: the New page, where its machine, Project, Task and Agent are chosen. */
export function BlitzNewButton({ labelled = false }: { labelled?: boolean }) {
  const { newSession } = useBlitzData();
  return (
    <button type="button" className={labelled ? "blitz-new" : "orbit-icon-button"} title="New session" aria-label="New session" onClick={() => void newSession()}>
      <SquarePen size={labelled ? 14 : 17} aria-hidden="true" />{labelled && <span>New session</span>}
    </button>
  );
}

/** The board's top left, where the sidebar's head is otherwise: Grove, and the mode it is in. */
export function BlitzBrand() {
  const { appIcon, theme } = useTheme();
  return (
    <span className="blitz-brand">
      <span className="orbit-brand" aria-label="Grove"><LogoBrand icon={appIcon === "classic" ? undefined : <img src={appIconAssetUrl(appIcon, theme.isLight)} width={35} height={35} alt="" />} /></span>
      <span className="blitz-bar-rule" aria-hidden="true" />
      <BlitzModeButton />
    </span>
  );
}

const PULSE = [
  { id: "needs", label: "Needs you", has: (item: BlitzItem) => item.state === "permission" || item.state === "input" },
  { id: "working", label: "Working", has: (item: BlitzItem) => item.state === "working" },
  { id: "unread", label: "Unread", has: (item: BlitzItem) => item.state === "unread" },
];

/** What Sessions are up to: a state shows while any is in it, and opens the next one. */
export function BlitzPulse({ items, openKey, onOpen }: { items: BlitzItem[]; openKey: string | null; onOpen: (item: BlitzItem) => void }) {
  return (
    <span className="blitz-pulse" role="group" aria-label="Sessions by state">
      {PULSE.map(({ id, label, has }) => {
        const found = items.filter(has);
        if (!found.length) return null;
        const next = found[(found.findIndex((item) => item.key === openKey) + 1) % found.length];
        return (
          <button key={id} type="button" className={`blitz-pulse-item is-${id}`} title={`Open the next: ${next.title}`} onClick={() => onOpen(next)}>
            <span className="blitz-pulse-dot" aria-hidden="true" /><span className="blitz-pulse-label">{label}</span>
          </button>
        );
      })}
    </span>
  );
}

/** What the sidebar's head and foot offer, while the board has no sidebar. */
export function BlitzAppActions({ onSettings, onNavigate }: BlitzHeaderActions) {
  const { unreadCount } = useNotifications();
  const [open, setOpen] = useState(false);
  return (
    <span className="blitz-app-actions">
      <span className="blitz-bar-rule" aria-hidden="true" />
      <OrbitUpdateEntry compact />
      <button className="orbit-icon-button" type="button" title="Notifications" aria-label="Notifications" aria-expanded={open} onMouseDown={(event) => event.stopPropagation()} onClick={() => setOpen(!open)}><Bell size={16} />{unreadCount > 0 && <span className="orbit-unread" />}</button>
      <button className="orbit-icon-button" type="button" title="Settings" aria-label="Settings" onClick={onSettings}><Settings size={16} /></button>
      <OrbitNotificationPopover isOpen={open} onClose={() => setOpen(false)} onNavigate={onNavigate} />
    </span>
  );
}
