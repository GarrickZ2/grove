// Call settings shared by the composer, the connect card and Settings › Call,
// so turning calls off in one place hides the button everywhere at once.

import { useCallback, useEffect, useState } from "react";
import { getCallSettings, saveCallSettings, type CallSettings } from "../api/call";

let current: CallSettings | null = null;
let loading: Promise<CallSettings> | null = null;
/** The last save, after every one before it. */
let saving: Promise<unknown> = Promise.resolve();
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

/** Settles once the server has what `save` published: anything the server
 *  answers from the saved settings has to wait for it. */
export function callSettingsSaved(): Promise<unknown> {
  return saving;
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
    const request = saving.then(() => saveCallSettings(next));
    const settled = request.catch(() => undefined);
    saving = settled;
    // A later save has already published its own choice.
    const latest = () => saving === settled;
    try {
      const saved = await request;
      if (latest()) publish(saved);
      return true;
    } catch (cause) {
      if (previous && latest()) publish(previous);
      setError((cause as { message?: string })?.message ?? "Could not save");
      return false;
    }
  }, []);

  return { settings, error, save };
}
