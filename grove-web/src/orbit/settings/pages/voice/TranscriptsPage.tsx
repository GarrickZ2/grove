import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Trash2 } from "lucide-react";
import { deleteTranscript, getTranscriptStats, listTranscripts, type Transcript, type TranscriptStats } from "../../../../api/ai";
import { Block, Button, Group, Row, SearchField } from "../../../ui";
import { LoadingGroup } from "./VoiceControls";
import { formatRecording, formatSpeaking, wordsPerMinute } from "./transcriptFormat";
import "./voice.css";

/** As many as the server sends at once. */
const PAGE = 50;
const TOP_APPS = 6;

export function TranscriptsPage() {
  const [stats, setStats] = useState<TranscriptStats | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => getTranscriptStats()
      .then((next) => { if (live) { setStats(next); setFailed(false); } })
      .catch(() => { if (live) setFailed(true); });
    void load();
    window.addEventListener("grove:transcripts-changed", load);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("grove:transcripts-changed", load);
      window.removeEventListener("focus", load);
    };
  }, []);
  if (!stats) {
    return failed
      ? <Group title="Statistics"><Row title="Statistics could not be loaded" /></Group>
      : <LoadingGroup label="Loading transcripts" />;
  }
  return (
    <>
      <Statistics stats={stats} />
      <Recent />
    </>
  );
}

const dayLabel = (day: string) => new Date(`${day}T00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Statistics({ stats }: { stats: TranscriptStats }) {
  const most = Math.max(1, ...stats.days.map((day) => day.words));
  const apps = stats.apps.slice(0, TOP_APPS);
  const mostInApp = Math.max(1, ...apps.map((app) => app.words));
  const figures = [
    { label: "Words", value: stats.words.toLocaleString() },
    { label: "Speaking time", value: formatSpeaking(stats.durationMs) },
    { label: "Words per minute", value: wordsPerMinute(stats.words, stats.durationMs) },
    { label: "Recordings", value: stats.recordings.toLocaleString() },
  ];
  return (
    <Group title="Statistics · Last 30 days" anchorId="statistics">
      <Block>
        <dl className="ost-v-figures">
          {figures.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </Block>
      {stats.recordings ? (
        <>
          <Block>
            <div className="ost-v-charthead"><span className="oui-row-title">Words per day</span><span>{most.toLocaleString()}</span></div>
            <div className="ost-v-days" role="img" aria-label={`Words per day, at most ${most.toLocaleString()}`}>
              {stats.days.map(({ day, words }) => (
                <span key={day} title={`${dayLabel(day)} · ${words.toLocaleString()}`}>
                  <i style={{ height: words ? `max(2px, ${(words / most) * 100}%)` : 0 }} />
                </span>
              ))}
            </div>
            <div className="ost-v-axis"><span>{dayLabel(stats.days[0].day)}</span><span>{dayLabel(stats.days[stats.days.length - 1].day)}</span></div>
          </Block>
          <Block>
            <span className="oui-row-title">Words by app</span>
            <ul className="ost-v-apps">
              {apps.map(({ app, words }) => (
                <li key={app}>
                  <span>{app || "Unknown app"}</span>
                  <span className="ost-v-appbar"><i style={{ width: `${(words / mostInApp) * 100}%` }} /></span>
                  <span>{words.toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </Block>
        </>
      ) : null}
    </Group>
  );
}

function Recent() {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Transcript[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Only the latest request may answer. */
  const request = useRef(0);

  const load = useCallback(async (before?: number) => {
    const turn = ++request.current;
    try {
      const page = await listTranscripts(query, before);
      if (turn !== request.current) return;
      setItems((current) => before === undefined ? page : [...(current ?? []), ...page]);
      setMore(page.length === PAGE);
      setError(null);
    } catch {
      if (turn === request.current) setError("Transcripts could not be loaded.");
    }
  }, [query]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 200 : 0);
    const reload = () => void load();
    window.addEventListener("grove:transcripts-changed", reload);
    // Texts dictated into other apps come from another window.
    window.addEventListener("focus", reload);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("grove:transcripts-changed", reload);
      window.removeEventListener("focus", reload);
    };
  }, [load, query]);

  const remove = async (id: number) => {
    try {
      await deleteTranscript(id);
      setItems((current) => current?.filter((item) => item.id !== id) ?? null);
    } catch {
      setError("The transcript could not be deleted.");
    }
  };

  return (
    <Group title="Recent" anchorId="recent">
      <Block><SearchField label="Search transcripts" value={query} onChange={setQuery} /></Block>
      {error ? <Row title={<span role="alert" className="ost-error">{error}</span>} /> : null}
      {items?.map((item) => <TranscriptRow key={item.id} item={item} onDelete={() => void remove(item.id)} />)}
      {items && !items.length ? <Row title={query ? "No matching transcripts" : "No transcripts"} /> : null}
      {more && items ? <Block><Button onClick={() => void load(items[items.length - 1].id)}>Show more</Button></Block> : null}
    </Group>
  );
}

function TranscriptRow({ item, onDelete }: { item: Transcript; onDelete: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const at = new Date(item.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="ost-v-transcriptrow">
      <div>
        <p>{item.text}</p>
        <span>{[item.app, at, formatRecording(item.durationMs)].filter(Boolean).join(" · ")}</span>
      </div>
      <Button variant="ghost" iconOnly aria-label={copied ? "Copied" : "Copy transcript"} onClick={() => void navigator.clipboard?.writeText(item.text).then(() => setCopied(true), () => {})}>
        {copied ? <Check /> : <Copy />}
      </Button>
      <Button variant="ghost" iconOnly className="ost-danger" aria-label="Delete transcript" onClick={onDelete}><Trash2 /></Button>
    </div>
  );
}
