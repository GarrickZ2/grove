// The call bar is built from the composer's parts; their styles load first so the call's own win.
import "../Tasks/TaskView/composer/orbit-composer.css";
import { updateBuddy } from "../../api/buddies";
import { BUDDY_SEND_EVENT, type BuddySendDetail } from "./buddySend";
import { useEffect, useRef, useState } from "react";
import type { QuotedMessage } from "./buddyReplies";
import { AlertCircle } from "lucide-react";
import "./buddy-status.css";
import { useReachableBuddies } from "./useReachableBuddies";
import { useBuddySession } from "../../hooks/useBuddySession";
import { useBuddyComposer } from "../../hooks/useBuddyComposer";
import type { Buddy, BuddySummary } from "../../api/buddies";
import { requestHandlers } from "./timeline/requestHandlers";
import { BuddyComposer } from "./BuddyComposer";
import { AuthRequiredPanel } from "../Tasks/TaskView/AuthRequiredPanel";
import { BuddyTimeline } from "./timeline/BuddyTimeline";
import type { BuddyTimelineState } from "./timeline/buddyTimelineState";
import { SentPopContext, sentPops } from "../Tasks/TaskView/conversation/sentPop";
import { useBuddyCall } from "./useBuddyCall";
import { CallBar } from "../Tasks/TaskView/call/CallBar";
import { CallConnect } from "../Tasks/TaskView/call/CallConnect";
import { openCalls } from "../Tasks/TaskView/call/callStore";
import { BuddyUsageRing } from "./BuddyUsageRing";

const LOCAL_TASK_ID = "_local";


/** The latest error the session reported, if nothing has happened since. */
function lastFailure(state: BuddyTimelineState): string | null {
  const last = state.rows?.at(-1);
  return last?.kind === "event" && last.failed ? last.id : null;
}

export function BuddyConversation({ buddy, onChanged, arriving = false, others = [], open = true, callPanel = true }: { buddy: Buddy; onChanged: () => void; arriving?: boolean;
  /** False where there is no Calls tab (the mini window): no Transcript button, cards don't open. */
  callPanel?: boolean;
  /** The user's other Buddies, for @-mentions. */
  others?: BuddySummary[];
  /** False while kept alive out of sight (the collapsed mini window). */
  open?: boolean }) {
  const session = useBuddySession(buddy);
  const [quote, setQuote] = useState<QuotedMessage | null>(null);
  // When the Agent loses this conversation, Grove carries the Buddy on in a
  // fresh one. Look the Buddy up again on any failure so the view follows.
  const failure = session.error ?? lastFailure(session.state);
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; });
  useEffect(() => { if (failure) changed.current(); }, [failure]);
  // The Buddy changed how it looks: show the new look everywhere.
  const looks = session.state.looksChanged?.length ?? 0;
  useEffect(() => { if (looks) changed.current(); }, [looks]);
  const everyone = useReachableBuddies(others);
  // A connection lost out of sight (the Mac slept) comes back when it is reopened.
  const { error, reconnect } = session;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && error) reconnect();
    wasOpen.current = open;
  }, [open, error, reconnect]);
  const current = { ...buddy, status: session.state.busy ? "working" as const : buddy.status };
  const sent = () => { session.refreshMock(); onChanged(); };
  const composer = useBuddyComposer(current, onChanged, session.promptCaps);
  // Asked from outside the conversation, such as "Let it redesign" in its settings.
  const send = useRef(composer.send);
  useEffect(() => { send.current = composer.send; });
  useEffect(() => {
    const ask = (event: Event) => { const { buddyId, text } = (event as CustomEvent<BuddySendDetail>).detail; if (buddyId === buddy.id) void send.current(text, []); };
    window.addEventListener(BUDDY_SEND_EVENT, ask);
    return () => window.removeEventListener(BUDDY_SEND_EVENT, ask);
  }, [buddy.id]);
  // The ring's Compact: `/compact` goes like any Buddy message, stopping a running turn first (as in a Session).
  const compact = () => { if (composer.connected) void composer.send("/compact", []).then(sent, (reason) => console.error("Couldn't compact the Buddy's context", reason)); };
  const handlers = requestHandlers({ sendEvent: session.sendEvent, dispatch: session.dispatch, sendText: text => composer.send(text, []) });
  const call = useBuddyCall({
    buddy: current,
    state: session.state,
    send: (text) => {
      if (!composer.connected) return false;
      void composer.send(text, []).then(sent, (reason) => console.error("The call couldn't reach the Buddy", reason));
      return true;
    },
    stop: () => { try { composer.stop(); } catch { /* the alert above already says the session is away */ } },
    respond: handlers.respond,
  });
  return <SentPopContext.Provider value={sentPops}><div className="buddy-conversation">
    {session.error && <div role="alert" className="buddy-alert"><AlertCircle size={14} aria-hidden="true" /><span>{session.error}</span><button type="button" onClick={session.reconnect}>Reconnect</button></div>}
    <BuddyTimeline others={everyone} arriving={arriving} hasEarlier={session.hasEarlier} loadingEarlier={session.loadingEarlier} onLoadEarlier={() => { void session.loadEarlier(); }} buddy={current} state={session.state} connected={session.connected} loading={session.loading}
      onRespond={handlers.respond} onAnswer={handlers.answer} onSkip={handlers.skip} onOpenQuestion={handlers.open} onSendText={text => { void composer.send(text, []); }}
      onLook={async avatar => { await updateBuddy(buddy.id, { avatar }, buddy.at); onChanged(); }}
      onReact={(messageId, emoji) => { try { session.sendEvent({ type: "react", message_id: messageId, emoji }); } catch { /* the alert above already says the session is away */ } }} onReply={setQuote} callsOpenable={callPanel} />
    {session.state.auth && <div className="buddy-sign-in"><AuthRequiredPanel message={session.state.auth} index={0} agentLabel={buddy.name} projectId={buddy.project_hash} taskId={LOCAL_TASK_ID} chatId={buddy.active_session_id ?? undefined}
      onAuthLogin={(_, methodId) => {
        session.dispatch({ type: "buddy_auth_progress", method_id: methodId });
        if (session.state.auth?.methods.find((method) => method.id === methodId)?.type !== "terminal") session.sendEvent({ type: "authenticate", method_id: methodId });
      }}
      onAuthRetry={() => { session.dispatch({ type: "buddy_auth_progress" }); session.sendEvent({ type: "retry_authentication" }); }}
      onTerminalEnd={(_, message) => session.dispatch({ type: "buddy_auth_cancelled", message })} /></div>}
    {call.error && <div className="buddy-call-notice"><CallConnect error={call.error} onRetry={() => void call.start()} onDismiss={call.clearError} /></div>}
    {call.call
      ? <div className="buddy-composer-wrap buddy-call"><div className="oc-shell"><CallBar call={call.call} busy={session.state.busy} activity={call.snapshot.activity} permissionPending={!!call.snapshot.permission} transcriptOpen={call.transcriptShown}
          onTranscript={callPanel ? () => openCalls(buddy.project_hash, buddy.local_task_id, { kind: "live" }) : undefined}
          onStopAgent={() => { try { composer.stop(); } catch { /* the alert above already says the session is away */ } }} onToggleMute={call.toggleMute} onSay={call.say} onHangUp={call.end} /></div></div>
      : <BuddyComposer buddy={current} onSent={sent} promptCaps={session.promptCaps} mentionable={everyone} quote={quote} onClearQuote={() => setQuote(null)}
          usage={<BuddyUsageRing buddy={buddy} sessionModel={session.state.model} context={session.state.context ?? null} onCompact={session.state.canCompact ? compact : undefined} ready={session.connected && !session.loading} busy={session.state.busy} open={open} />} />}
  </div></SentPopContext.Provider>;
}
