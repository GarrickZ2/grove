// Call settings shared by the composer, the connect card and Settings › Call,
// so turning calls off in one place hides the button everywhere at once.

import { useCallback, useEffect, useState } from "react";
import { getCallSettings, saveCallSettings, type CallSettings } from "../api/call";

let current: CallSettings | null = null;
let loading: Promise<CallSettings> | null = null;
const listeners = new Set<(settings: CallSettings) => void>();

function publish(settings: CallSettings) {
  current = settings;
  listeners.forEach((listener) => listener(settings));
}

function load(): Promise<CallSettings> {
  if (!loading) {
    loading = getCallSettings().then((settings) => {
      publish(settings);
      return settings;
    });
    loading.catch(() => { loading = null; });
  }
  return loading;
}

/** Re-read from the server (after a provider was added elsewhere). */
export function refreshCallSettings(): Promise<CallSettings> {
  loading = null;
  return load();
}

export function useCallSettings() {
  const [settings, setSettings] = useState<CallSettings | null>(current);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listeners.add(setSettings);
    if (!current) {
      load().catch((cause: { message?: string }) => setError(cause?.message ?? "Could not load call settings"));
    }
    return () => { listeners.delete(setSettings); };
  }, []);

  const save = useCallback(async (next: CallSettings) => {
    const previous = current;
    publish(next);
    setError(null);
    try {
      publish(await saveCallSettings(next));
      return true;
    } catch (cause) {
      if (previous) publish(previous);
      setError((cause as { message?: string })?.message ?? "Could not save");
      return false;
    }
  }, []);

  return { settings, error, save };
}
