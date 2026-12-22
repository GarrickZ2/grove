import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { callApp, decideAppAccess, getApp, openAppFiles, subscribeAppEvents, type GroveApp } from "../../api/apps";
import { useTheme } from "../../context";
import { openExternalUrl } from "../../utils/openExternal";
import { Button, EmptyState } from "../ui";
import { accessText, pendingAccess } from "./accessText";
import "../tokens.css";
import "./app-window.css";

const messageOf = (error: unknown) => (error as { message?: string } | null)?.message || String(error);

type Request = { grove?: string; id?: number; type?: string; name?: unknown; args?: unknown; url?: unknown };

/**
 * `/apps/{id}`: an App in a window of its own, with nothing of Grove around it
 * unless it has something to ask or report. Its page runs in a sandboxed
 * frame with an opaque origin, so it can reach neither Grove nor this page;
 * the messages answered here are all it can do.
 */
export function AppWindowPage({ id }: { id: string }) {
  const [app, setApp] = useState<GroveApp | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  /** The version on screen and where its files are. A new one replaces the frame; nothing else does. */
  const [shown, setShown] = useState<{ version: string; files: string } | null>(null);
  const [deciding, setDeciding] = useState(false);
  const versionRef = useRef<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { theme } = useTheme();
  const scheme = theme.isLight ? "light" : "dark";

  const post = useCallback((message: Record<string, unknown>) => {
    // An opaque origin can't be named; this frame is the only receiver.
    frameRef.current?.contentWindow?.postMessage({ grove: "app", ...message }, "*");
  }, []);
  const tell = useCallback((name: string, value?: unknown) => post({ type: "event", name, value }), [post]);

  const refresh = useCallback(async () => {
    try {
      const next = await getApp(id);
      const { version } = next;
      if (version && version !== versionRef.current) {
        const files = await openAppFiles(id);
        versionRef.current = version;
        setShown({ version, files });
      }
      setApp(next);
      setGone(null);
    } catch (error) {
      if ((error as { status?: number }).status === 404) setGone("This app was deleted.");
      // Anything else passes: events ask again once Grove is back.
      else setGone((current) => current ?? messageOf(error));
    }
  }, [id]);

  useEffect(() => {
    void refresh();
    return subscribeAppEvents((event) => {
      if (event && event.app !== id) return;
      if (event?.change === "data") { tell("change"); return; }
      void refresh();
      if (!event) tell("change");
    });
  }, [id, refresh, tell]);

  useEffect(() => { if (app) document.title = app.name; }, [app]);
  useEffect(() => { tell("theme", scheme); }, [scheme, tell]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // The frame's origin is opaque, so it is known by its window.
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const request = event.data as Request;
      if (request?.grove !== "app" || typeof request.id !== "number") return;
      const reply = (body: { ok?: unknown; error?: string }) => post({ type: "reply", id: request.id, ...body });
      if (request.type === "ready") {
        reply({ ok: { theme: scheme } });
      } else if (request.type === "call") {
        callApp(id, String(request.name), request.args ?? {})
          .then((ok) => reply({ ok }), (error) => reply({ error: messageOf(error) }));
      } else if (request.type === "open") {
        const url = String(request.url);
        if (!/^(https?:\/\/|mailto:)/i.test(url)) reply({ error: "Only web and mail links can be opened" });
        // A click inside the frame counts here; code acting on its own does not.
        else if (navigator.userActivation && !navigator.userActivation.isActive) reply({ error: "A link opens only from a click" });
        else { openExternalUrl(url); reply({ ok: true }); }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [id, post, scheme]);

  const pending = app ? pendingAccess(app.access) : [];
  const decide = async (allow: boolean) => {
    setDeciding(true);
    try {
      setApp(await decideAppAccess(id, pending, allow));
      tell("change");
    } catch {
      await refresh();
    } finally {
      setDeciding(false);
    }
  };

  return (
    <div className="orbit-ui oaw">
      {pending.length ? (
        <div className="oaw-note" role="region" aria-label="Permission request">
          <div>
            <b>Allow {app?.name} to:</b>
            <ul>{pending.map((item) => <li key={`${item.kind}:${item.name}`}>{accessText(item)}</li>)}</ul>
          </div>
          <Button size="sm" variant="ghost" disabled={deciding} onClick={() => void decide(false)}>Decline</Button>
          <Button size="sm" variant="primary" disabled={deciding} onClick={() => void decide(true)}>Allow</Button>
        </div>
      ) : null}
      {app?.error && app.version ? (
        <div className="oaw-note is-warn" role="status">
          <AlertTriangle aria-hidden="true" />
          <div>The latest change has an error, so this is the version before it.</div>
        </div>
      ) : null}
      {gone ? (
        <EmptyState>{gone}</EmptyState>
      ) : app && !app.version ? (
        <EmptyState title="This app doesn’t run yet">{app.error}</EmptyState>
      ) : app && shown ? (
        <iframe
          key={shown.files}
          ref={frameRef}
          className="oaw-frame"
          title={app.name}
          sandbox="allow-scripts allow-forms allow-downloads"
          src={`${shown.files}index.html?v=${shown.version}`}
          onLoad={() => frameRef.current?.focus()}
        />
      ) : null}
    </div>
  );
}
