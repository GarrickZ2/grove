import type { ReactNode } from "react";
import { ArrowLeft, PanelRight, Phone, PictureInPicture2 } from "lucide-react";
import { invokeQuiet, isTauriShell } from "../../utils/tauriShell";
import type { Buddy } from "../../api/buddies";
import { BuddyAvatar } from "./BuddyAvatar";
import { BuddyConnectButton } from "./BuddyConnectButton";

import { startBuddyCall } from "./useBuddyCall";
import { useCallSettings } from "../../hooks/useCallSettings";

export function BuddyConversationHeader({ buddy, panelOpen, onPanel, onBack, phone = false, leading, switcher }: { leading?: ReactNode; switcher?: ReactNode; buddy: Buddy; panelOpen: boolean; onPanel: () => void; onBack?: () => void; phone?: boolean }) {
  const running = buddy.running_delegations > 0 ? `${buddy.running_delegations} subagent${buddy.running_delegations === 1 ? "" : "s"}` : "";
  const status = buddy.status === "waiting" ? "Waiting for you" : buddy.waiting_delegations > 0 ? "A subagent needs you" : buddy.status === "working" ? running ? `Working · ${running}` : "Working" : running ? `Waiting on ${running}` : "Idle";
  const tone = buddy.status === "waiting" || buddy.waiting_delegations > 0 ? "waiting" : buddy.status;
  const call = () => startBuddyCall(buddy.id);
  /** Off until loaded, so someone who turned calls off never sees the button flash. */
  const callEnabled = useCallSettings().settings?.enabled === true;
  if (phone) {
    return <header className="buddy-conversation-header" data-tauri-drag-region="deep" data-window-drag-strip>
      {leading}
      <button type="button" className="orbit-icon-button buddy-icon-button" aria-label="Back to Buddies" onClick={onBack}><ArrowLeft /></button>
      {switcher ?? <><BuddyAvatar id={buddy.id} avatar={buddy.avatar} size={30} state={buddy.status} />
      <div className="buddy-header-copy"><h2>{buddy.name}</h2><p className={`buddy-header-status is-${tone}`}>{status}</p></div></>}
      {callEnabled && <button type="button" className="orbit-icon-button buddy-icon-button" aria-label="Call" onClick={call}><Phone /></button>}
      <BuddyConnectButton buddy={buddy} />
      <button type="button" className="orbit-icon-button buddy-icon-button" aria-label={panelOpen ? "Close Buddy panel" : "Open Buddy panel"} aria-expanded={panelOpen} onClick={onPanel}><PanelRight /></button>
    </header>;
  }
  // Desktop: who you are talking to sits in the middle; what you can do with them, on the right.
  return <header className="buddy-conversation-header is-centered" data-tauri-drag-region="deep" data-window-drag-strip>
    <div className="buddy-header-leading">{leading}</div>
    <div className="buddy-header-center">
      {switcher ?? <button type="button" className={`buddy-header-pill is-${tone}`} aria-label={`${buddy.name}, ${status}. ${panelOpen ? "Close" : "Open"} profile`} aria-expanded={panelOpen} onClick={onPanel}>
        <BuddyAvatar id={buddy.id} avatar={buddy.avatar} size={24} state={buddy.status} />
        <span className="buddy-header-pill-name">{buddy.name}</span>
        <span className="buddy-header-pill-divider" aria-hidden="true" />
        <span className={`buddy-header-pill-status is-${tone}`}>{status}</span>
      </button>}
    </div>
    <div className="buddy-header-actions">
      {callEnabled && <button type="button" className="buddy-round-button has-label" onClick={call}><Phone aria-hidden="true" /><span>Call</span></button>}
      <BuddyConnectButton buddy={buddy} />
      {/* Desktop app: keep talking in a small window that floats over other apps. */}
      {isTauriShell && <button type="button" className="buddy-round-button" aria-label="Open in mini window" title="Open in mini window" onClick={() => { void invokeQuiet("buddy_mini_open", { buddyId: buddy.id }); }}><PictureInPicture2 /></button>}
      <button type="button" className={`buddy-round-button${panelOpen ? " is-on" : ""}`} aria-label={panelOpen ? "Close Buddy panel" : "Open Buddy panel"} aria-expanded={panelOpen} onClick={onPanel}><PanelRight /></button>
    </div>
  </header>;
}
