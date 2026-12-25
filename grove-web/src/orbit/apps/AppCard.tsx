import { useEffect, useState, type CSSProperties } from "react";
import { getApp, type GroveApp } from "../../api/apps";
import { identityHue } from "../extensions/identityHue";
import { openApp } from "./openApp";
import "./app-card.css";

/** A `grove://apps/{id}` reference in chat: the App, ready to open. */
export function AppCard({ id }: { id: string }) {
  const [app, setApp] = useState<GroveApp | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let alive = true;
    getApp(id).then((next) => { if (alive) setApp(next); }, () => { if (alive) setMissing(true); });
    return () => { alive = false; };
  }, [id]);
  const name = app?.name ?? "App";
  // The same tile Extensions gives it, without loading that page into every chat.
  const hue = identityHue(`app:${name}`);
  // Spans throughout: the link it stands for sits inside a paragraph.
  return (
    <span className="orbit-ui oac">
      {app?.icon ? <img className="oac-icon is-own" src={app.icon} alt="" /> : <span className="oac-icon" aria-hidden="true" style={{ "--oac-a": hue.from, "--oac-b": hue.to } as CSSProperties}>{name.trim().charAt(0).toUpperCase()}</span>}
      <span className="oac-copy">
        <b>{app?.name ?? (missing ? "App not found" : "App")}</b>
        <small>{missing ? "It may have been deleted" : app?.sharing.releasedAt ? "Shared" : "Only you"}</small>
      </span>
      {app ? <button type="button" className="oui-btn oui-btn-primary oui-btn-sm" onClick={() => openApp(app)}>Open</button> : null}
    </span>
  );
}
