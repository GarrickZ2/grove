import { useState } from "react";
import { Share2, ShieldAlert } from "lucide-react";
import { declineRelease, getAppCode, releaseApp, type AppAccessItem, type AppReveal, type AppSharing, type GroveApp } from "../../api/apps";
import { DialogShell } from "../../components/ui/DialogShell";
import { Button, DialogBody, DialogFoot, DialogHead, DialogPanel, Toggle } from "../ui";
import { accessText, sharedText } from "./accessText";
import { askToShare } from "./openApp";
import { canShare, roleLines, startingAccess, startingRoles } from "./shareText";
import "../tokens.css";
import "./app-share.css";

interface Release { version: string | null; sharing: AppSharing; access: AppAccessItem[] }

const messageOf = (error: unknown) => (error as { message?: string } | null)?.message || "Something went wrong. Try again.";

/** The choice and the request, the same in a chat and on the App's page. */
function useRelease(id: string, { version, sharing, access }: Release) {
  const [roles, setRoles] = useState(() => startingRoles(sharing));
  const [reveal, setReveal] = useState<AppReveal>(() => ({ tables: [], files: false, access: startingAccess(access, sharing) }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (reason) {
      setError(messageOf(reason));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    roles,
    reveal,
    setReveal,
    error,
    busy,
    ready: !busy && version !== null && roles.length > 0,
    toggle: (name: string, on: boolean) => setRoles((current) => (on ? [...current, name] : current.filter((role) => role !== name))),
    release: () => attempt(() => releaseApp(id, version ?? "", roles, reveal)),
    decline: () => attempt(() => declineRelease(id)),
  };
}

/** What people would be able to do, role by role, and what goes past a role. */
function ReleaseReview({ id, release, state: { roles, toggle, reveal, setReveal } }: {
  id: string;
  release: Release;
  state: ReturnType<typeof useRelease>;
}) {
  const [code, setCode] = useState<string | null>(null);
  const { sharing } = release;
  // What it does in the background is the user's own copy, not the one people
  // get, and the microphone it uses is that of whoever has it open.
  const access = release.access.filter((item) => item.kind !== "schedule" && item.kind !== "microphone" && item.kind !== "command");
  const offered = access.filter(canShare);
  const onlyYou = access.filter((item) => !canShare(item));
  const elevated = sharing.elevated.filter((item) => item.roles.some((role) => roles.includes(role)));
  const kept = sharing.kept.tables.map(([name, rows]) => ({
    key: `table:${name}`,
    name,
    count: `${rows} ${rows === 1 ? "row" : "rows"}`,
    on: reveal.tables.includes(name),
    set: (on: boolean) => setReveal({ ...reveal, tables: on ? [...reveal.tables, name] : reveal.tables.filter((table) => table !== name) }),
  }));
  if (sharing.kept.files) {
    kept.push({ key: "files", name: "Files", count: String(sharing.kept.files), on: reveal.files, set: (files) => setReveal({ ...reveal, files }) });
  }
  const showCode = async () => {
    if (code !== null) { setCode(null); return; }
    setCode(await getAppCode(id).then(({ server }) => server, (error) => messageOf(error)));
  };
  return (
    <div className="oarel">
      {sharing.requested ? <p className="oarel-note">{sharing.requested}</p> : null}
      <ul className="oarel-list" aria-label="Roles">
        {sharing.roles.map((role) => {
          const on = roles.includes(role.name);
          return (
            <li key={role.name} className={`oarel-role${on ? "" : " is-off"}`}>
              <div>
                <b>{role.label}</b>
                {roleLines(role, reveal.access).map((line) => <span key={line.name} className="oarel-line"><i>{line.name}</i>{line.text}</span>)}
                <span className="oarel-line"><i>Actions</i>{role.call.length ? role.call.join(", ") : "None"}</span>
              </div>
              <Toggle checked={on} label={`Let in ${role.label}`} onChange={(next) => toggle(role.name, next)} />
            </li>
          );
        })}
      </ul>
      {elevated.length ? (
        <section className="oarel-warn" aria-label="Beyond their role">
          <b>Beyond their role</b>
          {elevated.map((item) => <span key={item.function} className="oarel-line"><i>{item.function}</i>{item.reason}</span>)}
        </section>
      ) : null}
      {kept.length ? (
        <section className="oarel-part" aria-label="Your data so far">
          <b>Your data so far</b>
          {kept.map((item) => (
            <div key={item.key} className="oarel-kept">
              <span className="oarel-line"><i>{item.name}</i>{item.on ? "Shown to them" : "Only you"} · {item.count}</span>
              <Toggle checked={item.on} label={`Show ${item.name} to them`} onChange={item.set} />
            </div>
          ))}
        </section>
      ) : null}
      {offered.length ? (
        <section className="oarel-part" aria-label="From this computer">
          <b>From this computer</b>
          {offered.map(({ share, ...item }) => {
            const { kind, name, value } = item;
            const rest = reveal.access.filter((other) => other.kind !== kind || other.name !== name);
            const text = sharedText({ ...item, share }, share ?? "read");
            return (
              <div key={`${kind}:${name}`} className="oarel-kept">
                <span className="oarel-line">{text}</span>
                <Toggle
                  checked={rest.length < reveal.access.length}
                  label={text}
                  onChange={(on) => setReveal({ ...reveal, access: on && share ? [...rest, { kind, name, value, level: share }] : rest })}
                />
              </div>
            );
          })}
        </section>
      ) : null}
      {onlyYou.length ? (
        <section className="oarel-part" aria-label="Only for you">
          <b>Only for you</b>
          {onlyYou.map((item) => <span key={`${item.kind}:${item.name}`} className="oarel-line">{accessText(item)}</span>)}
        </section>
      ) : null}
      <button type="button" className="oarel-link" aria-expanded={code !== null} onClick={() => void showCode()}>{code === null ? "View code" : "Hide code"}</button>
      {code !== null ? <pre className="oarel-code oui-scroll" tabIndex={0}>{code}</pre> : null}
    </div>
  );
}

/** People have this version already; only what they may use can change. */
const isSettled = ({ releasedAt, unreleased }: AppSharing) => releasedAt !== null && !unreleased;

const titleOf = (name: string, sharing: AppSharing) => isSettled(sharing) ? `Shared access to ${name}` : (sharing.releasedAt ? `Release the new version of ${name}?` : `Let other people use ${name}?`);

/** On the App's page. */
export function AppReleaseDialog({ app, onClose, onReleased }: { app: GroveApp; onClose: () => void; onReleased: () => void }) {
  // What is on screen is what gets released: a change meanwhile is refused, not slipped in.
  const [shown] = useState(app);
  const state = useRelease(shown.id, shown);
  const asked = shown.sharing.requested !== null;
  return (
    <DialogShell isOpen onClose={onClose} maxWidth="max-w-[460px]">
      <DialogPanel>
        <DialogHead title={titleOf(shown.name, shown.sharing)} />
        <DialogBody className="oui-dlg-scroll">
          <ReleaseReview id={shown.id} release={shown} state={state} />
          {shown.sharing.standardRoles ? <button type="button" className="oarel-link oarel-agent" onClick={() => { onClose(); askToShare(shown); }}>Customize roles with an Agent</button> : null}
          {state.error ? <p className="oarel-error" role="alert">{state.error}</p> : null}
        </DialogBody>
        <DialogFoot>
          <Button variant="ghost" size="sm" disabled={state.busy} onClick={() => void (asked ? state.decline() : Promise.resolve(true)).then((done) => { if (done) onClose(); })}>{asked ? "Decline" : "Cancel"}</Button>
          <Button variant="primary" size="sm" disabled={!state.ready} onClick={() => void state.release().then((done) => { if (done) onReleased(); })}>{isSettled(shown.sharing) ? "Save" : "Release"}</Button>
        </DialogFoot>
      </DialogPanel>
    </DialogShell>
  );
}

/** In the chat of the Agent that asked. */
export function AppReleaseCard({ id, name, release, onAnswered }: { id: string; name: string; release: Release; onAnswered: () => void }) {
  const state = useRelease(id, release);
  const answer = (work: () => Promise<boolean>) => void work().then((done) => { if (done) onAnswered(); });
  return (
    <div className="ocv-decision" role="group" aria-label="Release request">
      <div className="ocv-decision-head">
        <span className="ocv-decision-icon" aria-hidden="true">{release.sharing.releasedAt ? <ShieldAlert /> : <Share2 />}</span>
        <div className="ocv-decision-text">
          <div className="ocv-decision-eyebrow">Needs your approval</div>
          <div className="ocv-decision-title">{titleOf(name, release.sharing)}</div>
        </div>
      </div>
      <div className="orbit-ui oarel-card">
        <ReleaseReview id={id} release={release} state={state} />
        {state.error ? <p className="oarel-error" role="alert">{state.error}</p> : null}
      </div>
      <div className="ocv-decision-actions">
        <button type="button" className="ocv-btn is-quiet" disabled={state.busy} onClick={() => answer(state.decline)}>Decline</button>
        <span className="ocv-decision-spacer" />
        <button type="button" className="ocv-btn is-primary" disabled={!state.ready} onClick={() => answer(state.release)}>Release</button>
      </div>
    </div>
  );
}
