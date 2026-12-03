// The Calls panel: every call in the Session on screen, the one on now first.
// Opening one shows its transcript, with the work it asked for in place; a
// finished call also plays back, the transcript following along.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Pause, Phone, Play, Search } from "lucide-react";
import { getCallAudioUrl } from "../../../../api/call";
import { clock, requestSummary, type CallRecord } from "./callLogs";
import { CallLevel } from "./CallBar";
import { CallRequestCard, SpeechBars } from "./callParts";
import { callTitle, useCallSummary } from "./callView";
import { callsKey, showCallTurn, updateCalls, useCalls, type CallsFocus, type LiveCall } from "./callStore";
import type { CallLine, CallRequest } from "./useAgentCall";
import "./call.css";

const LIVE_ID = "live";

function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

function dayLabel(ms: number, now: number) {
  const day = (t: number) => new Date(t).toDateString();
  if (day(ms) === day(now)) return "Today";
  if (day(ms) === day(now - 86_400_000)) return "Yesterday";
  return new Date(ms).toLocaleDateString([], { month: "short", day: "numeric", year: new Date(ms).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function CallsPanel({ projectId, taskId, turns = true }: { projectId: string; taskId: string;
  /** False where the chat can't be scrolled to a request's turn (a Buddy's side panel). */
  turns?: boolean }) {
  const key = callsKey(projectId, taskId);
  const view = useCalls(key);
  const [focus, setFocus] = useState<CallsFocus>(view.focus);
  // Whatever opened the panel (the call bar, a card, a chip) says what to show.
  const [seenSeq, setSeenSeq] = useState(view.focusSeq);
  if (seenSeq !== view.focusSeq) {
    setSeenSeq(view.focusSeq);
    setFocus(view.focus);
  }
  const call = focus.kind === "call" ? view.calls.find((c) => c.id === focus.id) : undefined;
  const showLive = focus.kind === "live" && view.live;
  const liveOpen = !!(focus.kind === "live" && view.live);
  useEffect(() => {
    updateCalls(key, { liveShown: liveOpen });
    return () => updateCalls(key, { liveShown: false });
  }, [key, liveOpen]);
  const turn = (callId: string) => (turns ? (number: number) => showCallTurn({ projectId, taskId, callId, number }) : undefined);

  if (showLive && view.live) {
    return <LiveCallView agentLabel={view.agentLabel} live={view.live} onBack={() => setFocus({ kind: "list" })} onTurn={turn(String(view.live.startedAt))} />;
  }
  if (call) {
    return <CallView key={call.id} agentLabel={view.agentLabel} call={call} onBack={() => setFocus({ kind: "list" })} onTurn={turn(call.id)} />;
  }
  return <CallsList live={view.live} calls={view.calls} onOpen={(id) => setFocus(id === LIVE_ID ? { kind: "live" } : { kind: "call", id })} />;
}

// ─── The list ───────────────────────────────────────────────────────────────

function CallsList({ live, calls, onOpen }: { live: LiveCall | null; calls: CallRecord[]; onOpen: (id: string) => void }) {
  const now = useNow(!!live);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const newest = [...calls].sort((a, b) => b.startedAt - a.startedAt);
    if (!q) return newest;
    return newest.filter((c) => c.lines.some((l) => l.text.toLowerCase().includes(q)) || c.requests.some((r) => r.text.toLowerCase().includes(q)));
  }, [calls, q]);
  const groups: { label: string; calls: CallRecord[] }[] = [];
  for (const c of shown) {
    const label = dayLabel(c.startedAt, now);
    const group = groups.at(-1);
    if (group?.label === label) group.calls.push(c);
    else groups.push({ label, calls: [c] });
  }
  const empty = !live && calls.length === 0;
  return (
    <div className="ocalls">
      {!empty && (
        <div className="ocalls-tools">
          <label className="ocalls-search">
            <Search aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search all calls" />
          </label>
        </div>
      )}
      <div className="ocalls-scroll">
        {empty && <div className="ocalls-empty">No calls in this Session yet.</div>}
        {live && !q && (
          <>
            <div className="ocalls-group">Now</div>
            <button type="button" className="ocalls-row" onClick={() => onOpen(LIVE_ID)}>
              <span className="ocalls-row-icon is-live"><CallLevel active={live.phase === "live" && !live.muted} speaking={live.speaking} /></span>
              <span className="ocalls-row-body">
                <span className="ocalls-row-top">
                  <span className="ocalls-row-title">On a call</span>
                  <span className="ocalls-row-time is-live">{live.phase === "live" ? clock(now - live.startedAt) : "Connecting"}</span>
                </span>
                <span className="ocalls-row-sub">{requestSummary(live.requests, true)}</span>
              </span>
            </button>
          </>
        )}
        {groups.map((group) => (
          <div key={group.label}>
            <div className="ocalls-group">{group.label}</div>
            {group.calls.map((c) => <CallRow key={c.id} call={c} onOpen={() => onOpen(c.id)} />)}
          </div>
        ))}
        {q && shown.length === 0 && <div className="ocalls-empty">Nothing said on a call matches.</div>}
      </div>
    </div>
  );
}

function CallRow({ call, onOpen }: { call: CallRecord; onOpen: () => void }) {
  const summary = useCallSummary(call.conversationId);
  return (
    <button type="button" className="ocalls-row" onClick={onOpen}>
      <span className="ocalls-row-icon"><Phone aria-hidden="true" /></span>
      <span className="ocalls-row-body">
        <span className="ocalls-row-top">
          <span className="ocalls-row-title">{callTitle(call, summary)}</span>
          <span className="ocalls-row-time">{clock(call.endedAt - call.startedAt)}</span>
        </span>
        <span className="ocalls-row-sub">{timeOf(call.startedAt)} · {requestSummary(call.requests)}</span>
        <SpeechBars call={call} count={70} className="is-row" />
      </span>
    </button>
  );
}

// ─── One call ───────────────────────────────────────────────────────────────

type Entry = { kind: "line"; line: CallLine; index: number } | { kind: "request"; request: CallRequest; number: number };

function entriesOf(lines: readonly CallLine[], requests: readonly CallRequest[]): Entry[] {
  const out: Entry[] = lines.map((line, index) => ({ kind: "line", line, index }));
  requests.forEach((request, i) => {
    // A request sits after the last line said before it was made.
    let at = out.length;
    while (at > 0 && (out[at - 1].kind === "line" ? (out[at - 1] as { line: CallLine }).line.at : (out[at - 1] as { request: CallRequest }).request.at) > request.at) at--;
    out.splice(at, 0, { kind: "request", request, number: i + 1 });
  });
  return out;
}

function Transcript({ agentLabel, lines, requests, startedAt, current, live, activity, query, requestsOnly, onLine, onTurn }: {
  agentLabel: string;
  lines: readonly CallLine[];
  requests: readonly CallRequest[];
  startedAt: number;
  /** The line being said or played, highlighted and kept in view. */
  current: number;
  live: boolean;
  activity?: string | null;
  query: string;
  requestsOnly: boolean;
  onLine?: (line: CallLine) => void;
  onTurn?: (number: number) => void;
}) {
  const q = query.trim().toLowerCase();
  const entries = useMemo(() => entriesOf(lines, requests).filter((e) =>
    e.kind === "request" ? (!q || e.request.text.toLowerCase().includes(q)) : !requestsOnly && (!q || e.line.text.toLowerCase().includes(q)),
  ), [lines, requests, q, requestsOnly]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  useLayoutEffect(() => {
    if (!following) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(".is-current");
    if (el) el.scrollIntoView({ block: "nearest" });
    else if (live && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [current, entries.length, following, live]);
  return (
    <>
      <div
        ref={scrollRef}
        className="ocalls-scroll ocalls-transcript"
        onWheel={() => setFollowing(false)}
        onTouchMove={() => setFollowing(false)}
      >
        {entries.length === 0 && <div className="ocalls-empty">{q ? "Nothing on this call matches." : requestsOnly ? "Nothing was asked for on this call." : "Nothing said yet."}</div>}
        {entries.map((entry) => entry.kind === "request" ? (
          <div key={`r${entry.number}`} className="ocalls-line is-request">
            <span className="ocalls-at">{clock(entry.request.at - startedAt)}</span>
            <CallRequestCard request={entry.request} number={entry.number} live={live} activity={activity} onTurn={onTurn ? () => onTurn(entry.number) : undefined} />
          </div>
        ) : (
          <div
            key={`l${entry.index}`}
            className={`ocalls-line${entry.index === current ? " is-current" : ""}${onLine ? " is-seekable" : ""}`}
            onClick={onLine ? () => onLine(entry.line) : undefined}
          >
            <span className="ocalls-at">{clock(entry.line.at - startedAt)}</span>
            <span className={`ocalls-who is-${entry.line.role}`}>{entry.line.role === "user" ? "You" : (agentLabel.trim()[0] ?? "A").toUpperCase()}</span>
            <span className="ocalls-text">{entry.line.text}</span>
          </div>
        ))}
      </div>
      {!following && (
        <button type="button" className="ocalls-follow" onClick={() => setFollowing(true)}>{live ? "Follow live" : "Follow playback"}</button>
      )}
      {following && live && <div className="ocalls-following"><i />Following live</div>}
    </>
  );
}

function SearchRow({ query, setQuery, requestsOnly, setRequestsOnly }: { query: string; setQuery: (q: string) => void; requestsOnly: boolean; setRequestsOnly: (v: boolean) => void }) {
  return (
    <div className="ocalls-tools">
      <label className="ocalls-search">
        <Search aria-hidden="true" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this call" />
      </label>
      <button type="button" className={`ocalls-toggle${requestsOnly ? " is-on" : ""}`} aria-pressed={requestsOnly} onClick={() => setRequestsOnly(!requestsOnly)}>Requests only</button>
    </div>
  );
}

function LiveCallView({ agentLabel, live, onBack, onTurn }: { agentLabel: string; live: LiveCall; onBack: () => void; onTurn?: (n: number) => void }) {
  const now = useNow(true);
  const [query, setQuery] = useState("");
  const [requestsOnly, setRequestsOnly] = useState(false);
  return (
    <div className="ocalls">
      <div className="ocalls-head">
        <button type="button" className="ocalls-back" onClick={onBack}><ChevronLeft aria-hidden="true" />All calls</button>
        <span className="ocalls-live"><i />Live</span>
        <span className="ocalls-clock">{live.phase === "live" ? clock(now - live.startedAt) : "Connecting"}</span>
      </div>
      <SearchRow query={query} setQuery={setQuery} requestsOnly={requestsOnly} setRequestsOnly={setRequestsOnly} />
      <Transcript agentLabel={agentLabel} lines={live.lines} requests={live.requests} startedAt={live.startedAt} current={live.lines.length - 1} live activity={live.activity} query={query} requestsOnly={requestsOnly} onTurn={onTurn} />
    </div>
  );
}

const RATES = [1, 1.5, 2];

function CallView({ agentLabel, call, onBack, onTurn }: { agentLabel: string; call: CallRecord; onBack: () => void; onTurn?: (n: number) => void }) {
  const summary = useCallSummary(call.conversationId);
  const today = useNow(false);
  const [tab, setTab] = useState<"transcript" | "requests" | "summary">("transcript");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const duration = call.endedAt - call.startedAt;

  // The recording loads the first time it's played.
  const audioRef = useRef<HTMLAudioElement>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [rate, setRate] = useState(1);
  const pendingSeekRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);
  const canPlay = !!call.conversationId && summary?.hasAudio !== false;

  const load = async () => {
    if (audioUrl || loading) return;
    setLoading(true);
    setAudioError(null);
    try {
      setAudioUrl(await getCallAudioUrl(call.conversationId));
    } catch {
      setAudioError("The recording isn't available.");
    } finally {
      setLoading(false);
    }
  };
  const seekTo = (ms: number) => {
    const seconds = Math.max(0, ms / 1000);
    setPosition(ms);
    const audio = audioRef.current;
    if (audio && audioUrl) {
      audio.currentTime = seconds;
      void audio.play();
    } else {
      pendingSeekRef.current = seconds;
      void load();
    }
  };
  const toggle = () => {
    const audio = audioRef.current;
    if (!audioUrl) {
      pendingSeekRef.current = position / 1000;
      void load();
      return;
    }
    if (audio?.paused) void audio.play();
    else audio?.pause();
  };

  let current = -1;
  for (let i = 0; i < call.lines.length; i++) if (call.lines[i].at - call.startedAt <= position) current = i;
  const played = position > 0 || playing ? position / Math.max(1, duration) : undefined;

  return (
    <div className="ocalls">
      <div className="ocalls-head">
        <button type="button" className="ocalls-back" onClick={onBack}><ChevronLeft aria-hidden="true" />All calls</button>
      </div>
      <div className="ocalls-call">
        <div className="ocalls-meta">{dayLabel(call.startedAt, today)} · {timeOf(call.startedAt)} · <span className="ocall-mono">{clock(duration)}</span></div>
        <div className="ocalls-title">{callTitle(call, summary)}</div>
        {canPlay && (
          <div className="ocalls-player">
            <SpeechBars call={call} count={120} played={played ?? 0} markers={call.requests.length > 0} onSeek={(f) => seekTo(f * duration)} className="is-player" />
            <div className="ocalls-player-bar">
              <button type="button" className="ocalls-play" onClick={toggle} aria-label={playing ? "Pause" : "Play"} disabled={loading}>
                {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              </button>
              <span className="ocall-mono">{clock(position)} <span className="ocalls-dim">/ {clock(duration)}</span></span>
              <span className="ocalls-fill" />
              {loading && <span className="ocalls-dim">Loading…</span>}
              {audioError && <span className="ocalls-dim">{audioError}</span>}
              <button type="button" className="ocalls-rate" onClick={() => {
                const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
                setRate(next);
                if (audioRef.current) audioRef.current.playbackRate = next;
              }}>{rate}×</button>
            </div>
            {audioUrl && (
              <audio
                ref={audioRef}
                src={audioUrl}
                autoPlay
                onLoadedMetadata={(e) => {
                  e.currentTarget.playbackRate = rate;
                  if (pendingSeekRef.current !== null) e.currentTarget.currentTime = pendingSeekRef.current;
                  pendingSeekRef.current = null;
                }}
                onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime * 1000)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
              />
            )}
          </div>
        )}
        <div className="ocalls-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "transcript"} className={tab === "transcript" ? "is-on" : ""} onClick={() => setTab("transcript")}>Transcript</button>
          <button type="button" role="tab" aria-selected={tab === "requests"} className={tab === "requests" ? "is-on" : ""} onClick={() => setTab("requests")}>Requests <span className="ocalls-dim">{call.requests.length}</span></button>
          {summary?.summary && <button type="button" role="tab" aria-selected={tab === "summary"} className={tab === "summary" ? "is-on" : ""} onClick={() => setTab("summary")}>Summary</button>}
          <span className="ocalls-fill" />
          {tab === "transcript" && (
            <button type="button" className={`ocalls-tab-icon${searching ? " is-on" : ""}`} aria-label="Search this call" aria-pressed={searching} onClick={() => { setSearching(!searching); setQuery(""); }}>
              <Search aria-hidden="true" />
            </button>
          )}
        </div>
        {tab === "transcript" && searching && (
          <div className="ocalls-tools">
            <label className="ocalls-search">
              <Search aria-hidden="true" />
              <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this call" />
            </label>
          </div>
        )}
      </div>
      {tab === "transcript" && (
        <Transcript
          agentLabel={agentLabel}
          lines={call.lines}
          requests={call.requests}
          startedAt={call.startedAt}
          current={playing || position > 0 ? current : -1}
          live={false}
          query={query}
          requestsOnly={false}
          onLine={canPlay ? (line) => seekTo(line.at - call.startedAt) : undefined}
          onTurn={onTurn}
        />
      )}
      {tab === "requests" && (
        <div className="ocalls-scroll ocalls-transcript">
          {call.requests.length === 0 && <div className="ocalls-empty">Nothing was asked for on this call.</div>}
          {call.requests.map((request, i) => (
            <div key={i} className="ocalls-line is-request">
              <span className="ocalls-at">{clock(request.at - call.startedAt)}</span>
              <CallRequestCard request={request} number={i + 1} live={false} onTurn={onTurn ? () => onTurn(i + 1) : undefined} />
            </div>
          ))}
        </div>
      )}
      {tab === "summary" && summary?.summary && (
        <div className="ocalls-scroll"><p className="ocalls-summary">{summary.summary}</p></div>
      )}
    </div>
  );
}
