import { useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertCircle, AlertTriangle, Check, ChevronDown, CircleCheck, Hand, Info, MessageCircleQuestion, MessageSquare, X,
  type LucideIcon,
} from "lucide-react";
import type { MachineStatus } from "../../api/machines";
import { useNotifications } from "../../context";
import {
  eventOf, filterInbox, GROUP_LABELS, groupInbox, placeOf, readView, titleOf, TYPE_LABELS, writeView,
  type InboxGroupBy, type InboxItem, type InboxType, type InboxView,
} from "../../notifications/inboxModel";
import { usePopover } from "../../orbit/ui";
import { formatTimeAgo } from "../../utils/notificationFormat";
import { useNotificationPopover } from "./useNotificationPopover";
import "./orbit-notifications.css";

interface OrbitNotificationPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate?: (page: string, data?: Record<string, unknown>) => void;
}

const KIND_ICONS: Record<string, LucideIcon> = {
  permission_required: Hand,
  elicitation_required: MessageCircleQuestion,
  turn_complete: CircleCheck,
  comment: MessageSquare,
};

/** Only what waits or went wrong carries color, like the project switcher's flags. */
function KindIcon({ item }: { item: InboxItem }) {
  const Icon = KIND_ICONS[item.kind ?? ""] ?? (item.level === "critical" ? AlertCircle : item.level === "warn" ? AlertTriangle : Info);
  const tone = item.level === "critical" ? " is-error" : item.level === "warn" || item.kind === "elicitation_required" ? " is-warning" : "";
  return <Icon size={15} strokeWidth={1.7} className={`orbit-notification-level${tone}`} aria-hidden="true" />;
}

const STATUS_LABELS: Partial<Record<MachineStatus, string>> = { offline: "Offline", signed_out: "Signed out", needs_login: "Sign-in required" };

interface Choice<T extends string> { value: T; label: string }

/** A small button that names the choice made, or what there is to choose, and a menu to change it. */
function ChoiceMenu<T extends string>({ label, unset, value, choices, set, onChange }: {
  label: string;
  /** On the button while nothing is chosen. */
  unset?: string;
  value: T;
  choices: Choice<T>[];
  /** Something other than the default is chosen. */
  set: boolean;
  onChange: (value: T) => void;
}) {
  const { open, close, toggle, rootRef } = usePopover();
  const chosen = choices.find((choice) => choice.value === value) ?? choices[0];
  return (
    <span ref={rootRef} className="orbit-inbox-choice">
      <button type="button" className={set ? "is-set" : undefined} aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${chosen.label}`} title={label} onClick={toggle}>
        <span className="orbit-truncate">{set || !unset ? chosen.label : unset}</span><ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && (
        <div className="orbit-inbox-choices" role="menu" aria-label={label}>
          {choices.map((choice) => (
            <button key={choice.value} type="button" role="menuitemradio" aria-checked={choice.value === value} onClick={() => { close(); onChange(choice.value); }}>
              <span className="orbit-truncate">{choice.label}</span>{choice.value === value && <Check size={13} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function OrbitNotificationItem({ item, place, onOpen, onRemove }: {
  item: InboxItem;
  place: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const title = titleOf(item);
  const event = eventOf(item);
  // The words of a turn that ended without any.
  const message = item.message === "Agent finished responding" ? null : item.message;
  return (
    <div className="orbit-notification-item">
      <button type="button" className="orbit-notification-main" onClick={onOpen}>
        <KindIcon item={item} />
        <span className="orbit-notification-body">
          <span className="orbit-notification-title">
            <span className="orbit-truncate">{title}</span>
            <span className="orbit-notification-time">{formatTimeAgo(item.timestamp)}</span>
          </span>
          {place && <span className="orbit-notification-project orbit-truncate" title={place}>{place}</span>}
          <span className="orbit-notification-message">{event && <b>{event}</b>}{event && message ? " · " : null}{message}</span>
        </span>
      </button>
      <button type="button" className="orbit-notification-remove" title="Clear" aria-label={`Clear: ${title}`} onClick={onRemove}><X size={14} /></button>
    </div>
  );
}

function InboxBody({ onOpen }: { onOpen: (item: InboxItem) => void }) {
  const { inbox, machines, removeNotifications } = useNotifications();
  const [view, setView] = useState<InboxView>(readView);
  const change = (next: Partial<InboxView>) => { const changed = { ...view, ...next }; setView(changed); writeView(changed); };

  const several = machines.length > 1;
  // One no longer paired filters nothing and can't be grouped by.
  const machine = several && machines.some((known) => known.id === view.machine) ? view.machine : null;
  const groupBy = !several && view.groupBy === "machine" ? "time" : view.groupBy;
  const [openedAt] = useState(() => Date.now());

  const listed = useMemo(() => filterInbox(inbox, { ...view, machine }), [inbox, view, machine]);
  const groups = useMemo(() => groupInbox(listed, groupBy, openedAt), [listed, groupBy, openedAt]);
  const filtered = view.type !== null || machine !== null;
  const unreadable = machines.filter((known) => (known.error || known.status !== "online") && (!machine || known.id === machine));

  return <>
    <div className="orbit-notification-header">
      <span>Notifications</span>
      {listed.length > 0 && <span className="orbit-inbox-count">{listed.length}</span>}

      <span className="orbit-inbox-choices-row">
        <ChoiceMenu<InboxType | ""> label="Type" unset="Type" value={view.type ?? ""} set={view.type !== null} onChange={(value) => change({ type: value || null })}
          choices={[{ value: "", label: "All types" }, ...(Object.keys(TYPE_LABELS) as InboxType[]).map((value) => ({ value, label: TYPE_LABELS[value] }))]} />
        {several && <ChoiceMenu label="Machine" unset="Machine" value={machine ?? ""} set={machine !== null} onChange={(value) => change({ machine: value || null })}
          choices={[{ value: "", label: "All machines" }, ...machines.map((known) => ({ value: known.id, label: known.name }))]} />}
        <ChoiceMenu<InboxGroupBy> label="Group by" value={groupBy} set={groupBy !== "time"} onChange={(value) => change({ groupBy: value })}
          choices={(Object.keys(GROUP_LABELS) as InboxGroupBy[]).filter((value) => several || value !== "machine").map((value) => ({ value, label: `By ${GROUP_LABELS[value].toLowerCase()}` }))} />
        {listed.length > 0 && <button type="button" className="orbit-inbox-clear" onClick={() => void removeNotifications(listed)}>Clear all</button>}
      </span>
    </div>
    <div className="orbit-notification-list">
      {groups.map((group) => (
        <section key={group.key} aria-label={group.label}>
          <div className="orbit-inbox-group">
            <span className="orbit-truncate">{group.label}</span><span>{group.items.length}</span>
            <button type="button" aria-label={`Clear: ${group.label}`} onClick={() => void removeNotifications(group.items)}>Clear</button>
          </div>
          {group.items.map((item) => (
            <OrbitNotificationItem key={item.key} item={item} place={placeOf(item, groupBy, several).join(" · ")} onOpen={() => onOpen(item)} onRemove={() => void removeNotifications([item])} />
          ))}
        </section>
      ))}
      {!listed.length && (
        <p className="orbit-notification-empty">
          No notifications
          {filtered && <button type="button" onClick={() => change({ type: null, machine: null })}>Clear filters</button>}
        </p>
      )}
      {unreadable.map((known) => <p key={known.id} className="orbit-inbox-error" title={known.error ?? undefined}><AlertTriangle size={13} aria-hidden="true" /><span className="orbit-truncate">{known.name}</span><span>{STATUS_LABELS[known.status] ?? "Unavailable"}</span></p>)}
    </div>
  </>;
}

/** Orbit's inbox: hangs from the sidebar's header on desktop, a bottom sheet on phones. */
export function OrbitNotificationPopover({ isOpen, onClose, onNavigate }: OrbitNotificationPopoverProps) {
  const { openNotification, popoverRef, isMobile } = useNotificationPopover({ isOpen, onClose, onNavigate });

  return (
    <AnimatePresence>
      {isOpen && <>
        {isMobile && <motion.div className="orbit-notification-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />}
        <motion.div ref={popoverRef} role="dialog" aria-label="Notifications" className={`orbit-ui ${isMobile ? "orbit-notification-sheet" : "orbit-notification-menu"}`}
          initial={isMobile ? { y: "100%" } : { opacity: 0, y: -4 }} animate={isMobile ? { y: 0 } : { opacity: 1, y: 0 }} exit={isMobile ? { y: "100%" } : { opacity: 0, y: -4 }}
          transition={isMobile ? { type: "spring", damping: 30, stiffness: 300 } : { duration: 0.12 }}>
          {isMobile && <div className="orbit-notification-grabber" />}
          <InboxBody onOpen={(item) => void openNotification(item)} />
        </motion.div>
      </>}
    </AnimatePresence>
  );
}
