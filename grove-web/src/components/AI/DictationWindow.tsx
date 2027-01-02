import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { APP_APPEARANCE_CHANGED_EVENT } from "../../data/appIcons";
import { useShellAuth } from "../../hooks/useShellAuth";
import { GlobalAudioRecorder } from "./GlobalAudioRecorder";
import type { DictationHost, DictationKey } from "./desktopDictation";

/** Listens to an event of the desktop app until the returned function is called. */
function onDesktop<T>(event: string, listener: (payload: T) => void): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  void listen<T>(event, ({ payload }) => listener(payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Brings the window up, still empty; a page that never hears of it goes on after a moment. */
async function shown() {
  // This window is never focused, which is when the others look for a new theme.
  window.dispatchEvent(new Event(APP_APPEARANCE_CHANGED_EVENT));
  await invoke("dictation_prepare");
  const until = Date.now() + 500;
  while (document.visibilityState !== "visible" && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const host: DictationHost = {
  onKey: (listener) => onDesktop<DictationKey>("dictation:key", listener),
  shown,
  deliver: (text) => invoke("dictation_deliver", { text }),
  copy: (text) => void invoke("dictation_copy", { text }),
  onLayout: (size) => void (size
    ? invoke("dictation_show", { width: size.width, height: size.height, recording: size.busy, finishable: size.finishable })
    : invoke("dictation_hide")),
  pointerOver: () => invoke("dictation_pointer_over"),
};

/** The Mac app's floating card for dictating into any app. It belongs to no project, so it knows the global vocabulary. */
export function DictationWindow() {
  const { authReady } = useShellAuth();
  useEffect(() => onDesktop("dictation:settings", () => window.dispatchEvent(new Event("grove:audio-settings-changed"))), []);
  return authReady ? <GlobalAudioRecorder projectId={null} host={host} /> : null;
}
