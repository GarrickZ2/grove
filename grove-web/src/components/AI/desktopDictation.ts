import { useCallback, useEffect, useState } from "react";
import { getTauriInternals } from "../../utils/tauri";
import type { AudioSettings } from "./types";

/** What the desktop app says about dictating into other apps. */
export interface DesktopDictationStatus {
  /** This is a Mac's desktop app. */
  supported: boolean;
  /** macOS lets Grove read keys and paste in other apps. */
  trusted: boolean;
  /** The current sound output can be muted. */
  canMute: boolean;
}

export type DictationKey = "ptt-down" | "ptt-up" | "toggle" | "other" | "enter" | "escape";

/** The dictation window's way to the app in front. */
export interface DictationHost {
  onKey: (listener: (key: DictationKey) => void) => () => void;
  /** Resolves once the page is on screen. */
  shown: () => Promise<void>;
  /** `pasted` is false when nothing in front takes text. */
  deliver: (text: string) => Promise<{ pasted: boolean; app: string }>;
  copy: (text: string) => void;
  /** The card's size, or null once it is gone. */
  onLayout: (size: { width: number; height: number; busy: boolean; finishable: boolean } | null) => void;
  pointerOver: () => Promise<boolean>;
}

export function invokeDesktop<T>(command: string, args?: unknown): Promise<T> | null {
  return getTauriInternals()?.invoke(command, args) as Promise<T> | undefined ?? null;
}

export function muteSound(on: boolean) {
  void invokeDesktop("dictation_mute", { on })?.catch((err) => console.error("[audio] mute failed:", err));
}

/** Null outside the Mac app. Asks again while the permission is missing, and when Grove is back in front. */
export function useDesktopDictationStatus(): DesktopDictationStatus | null {
  const [status, setStatus] = useState<DesktopDictationStatus | null>(null);
  const refresh = useCallback(() => {
    void invokeDesktop<DesktopDictationStatus>("dictation_status")
      ?.then((next) => setStatus((current) => {
        const known = next.supported ? next : null;
        return JSON.stringify(known) === JSON.stringify(current) ? current : known;
      }))
      .catch(() => {});
  }, []);
  const waiting = status !== null && !status.trusted;
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(refresh, 1500);
    return () => clearInterval(timer);
  }, [refresh, waiting]);
  return status;
}

/** Keeps the desktop app's dictation in step with the settings; true while it has the shortcuts. */
export function useDesktopDictation(settings: AudioSettings | null): boolean {
  const status = useDesktopDictationStatus();
  const on = !!settings?.enabled && settings.globalDictation;
  useEffect(() => {
    if (!settings) return;
    const shortcuts = on ? { pushToTalk: settings.pushToTalkKey, toggle: settings.toggleShortcut } : null;
    void invokeDesktop("dictation_configure", { shortcuts })?.catch((err) => console.error("[audio] global dictation failed:", err));
  }, [settings, on]);
  return on && !!status?.trusted;
}
