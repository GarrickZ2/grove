import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { captureMicrophone, enumerateMicrophones } from "../../../../src/apps/assets/microphone.js";
import { AlertTriangle } from "lucide-react";
import { callApp, getApp, openAppFiles, subscribeAppEvents, type GroveApp } from "../../api/apps";
import { useTheme } from "../../context";
import { openExternalUrl } from "../../utils/openExternal";
import { EmptyState } from "../ui";
import "../tokens.css";
import "./app-window.css";

const messageOf = (error: unknown) => (error as { message?: string } | null)?.message || String(error);

type Request = { grove?: string; id?: number; type?: string; name?: unknown; args?: unknown; url?: unknown };

/**
 * `/apps/{id}`: an App in a window of its own, with nothing of Grove around it
 * unless there is something to report. Its page runs in a sandboxed
 * frame with an opaque origin, so it can reach neither Grove nor this page;
 * the messages answered here are all it can do.
 */
export function AppWindowPage({ id }: { id: string }) {
  const [app, setApp] = useState<GroveApp | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  /** The version on screen and where its files are. A new one replaces the frame; nothing else does. */
  const [shown, setShown] = useState<{ version: string; files: string; frame: number } | null>(null);
  const versionRef = useRef<string | null>(null);
  const framesRef = useRef(0);
  /** The frame that has loaded once: loading again, the page reloaded itself. */
  const loadedRef = useRef<number | null>(null);
  const stopCapture = useRef<() => void>(undefined);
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
        setShown({ version, files, frame: ++framesRef.current });
      }
      setApp(next);
      setGone(null);
    } catch (error) {
      if ((error as { status?: number }).status === 404) setGone("This app was deleted.");
      // Anything else passes: events ask again once Grove is back.
      else setGone((current) => current ?? messageOf(error));
    }
  }, [id]);

  const onFrameLoad = async (frame: number) => {
    frameRef.current?.focus();
    if (loadedRef.current !== frame) { loadedRef.current = frame; return; }
    // The address of its files ends with the Grove that gave it out, so after
    // a restart a page that reloads itself finds nothing there.
    try {
      const files = await openAppFiles(id);
      setShown((current) => current?.frame === frame && current.files !== files
        ? { ...current, files, frame: ++framesRef.current } : current);
    } catch {
      // Grove is away: the refresh once it is back starts the page again.
      versionRef.current = null;
    }
  };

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
  const icon = app?.icon;
  useEffect(() => {
    if (!icon) return;
    const mark = document.createElement("link");
    mark.rel = "icon";
    mark.href = icon;
    mark.dataset.appIcon = "";
    // Grove's own would be used beside it.
    const others = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
    others.forEach((other) => other.remove());
    document.head.append(mark);
    return () => { mark.remove(); document.head.append(...others); };
  }, [icon]);
  useEffect(() => { tell("theme", scheme); }, [scheme, tell]);

  const microphone = !!app?.access.some((item) => item.kind === "microphone" && item.state === "allowed");
  useLayoutEffect(() => () => stopCapture.current?.(), [microphone, shown, gone]);

  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // The frame's origin is opaque, so it is known by its window.
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const request = event.data as Request;
      if (request?.grove !== "app" || typeof request.id !== "number") return;
      if (request.type === "microphoneDevices" && event.ports.length) {
        enumerateMicrophones(event.ports[0], microphone);
        return;
      }
      if (request.type === "microphone" && event.ports.length) {
        stopCapture.current?.();
        stopCapture.current = captureMicrophone(event.ports[0], microphone, request.args);
        return;
      }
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
  }, [id, post, scheme, microphone]);



  return (
    <div className="orbit-ui oaw">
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
          // What a frame may use is settled when it loads.
          key={`${shown.frame}:${microphone}`}
          ref={frameRef}
          className="oaw-frame"
          title={app.name}
          sandbox="allow-scripts allow-forms allow-downloads allow-same-site-none-cookies"
          src={`${shown.files}index.html?v=${shown.version}`}
          onLoad={() => void onFrameLoad(shown.frame)}
        />
      ) : null}
    </div>
  );
}
