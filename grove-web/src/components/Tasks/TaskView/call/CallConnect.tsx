import { memo, useState, type FormEvent } from "react";
import { Loader2, X } from "lucide-react";
import { createProvider, deleteProvider, verifyProvider } from "../../../../api/ai";
import { refreshCallSettings, useCallSettings } from "../../../../hooks/useCallSettings";
import type { CallError } from "./useAgentCall";
import { isKeyRefused, keyProblem } from "./keyProblem";
import "./call.css";

interface CallConnectProps {
  error: CallError;
  onRetry: () => void;
  onDismiss: () => void;
}

/** Settings › AI providers, from wherever the call was started. */
function openProviders() {
  window.sessionStorage.setItem("grove:ai-settings-tab", "providers");
  window.dispatchEvent(new Event("grove:open-ai-settings"));
}

/** Above the composer: why a call didn't start, or the one step to make it work. */
export const CallConnect = memo(function CallConnect({ error, onRetry, onDismiss }: CallConnectProps) {
  const [key, setKey] = useState("");
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const call = useCallSettings();

  if (!error.needsService) {
    return (
      <div className="ocall-error" role="alert">
        <span>{keyProblem(error.message)}</span>
        {isKeyRefused(error.message) ? (
          <button type="button" onClick={openProviders}>Change key</button>
        ) : (
          <button type="button" onClick={onRetry}>Try again</button>
        )}
        <button type="button" onClick={onDismiss} aria-label="Close"><X size={12} /></button>
      </div>
    );
  }

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    const apiKey = key.trim();
    if (!apiKey || working) return;
    setWorking(true);
    setProblem(null);
    try {
      const provider = await createProvider({ name: "ElevenLabs", type: "ElevenLabs", baseUrl: "https://api.elevenlabs.io", apiKey, model: "" });
      const verified = await verifyProvider(provider.id).catch((cause: { message?: string }) => ({ status: "failed", message: cause?.message ?? "Connection failed" }));
      if (verified.status !== "verified") {
        await deleteProvider(provider.id).catch(() => undefined);
        setProblem(keyProblem(verified.message ?? ""));
        return;
      }
      const settings = await refreshCallSettings();
      await call.save({ ...settings, providerId: provider.id });
      onDismiss();
      onRetry();
    } catch (cause) {
      setProblem((cause as { message?: string })?.message ?? String(cause));
    } finally {
      setWorking(false);
    }
  };

  return (
    <form className="ocall-connect" onSubmit={(event) => void connect(event)}>
      <div className="ocall-connect-head">
        <span className="ocall-connect-mark" aria-hidden="true">11</span>
        <span className="ocall-connect-title">Connect ElevenLabs</span>
      </div>
      <label className="ocall-connect-field">
        <span>API key</span>
        <input type="password" autoFocus autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} placeholder="Paste an API key" />
      </label>
      {problem && <div className="ocall-connect-problem" role="alert">{problem}</div>}
      <div className="ocall-connect-actions">
        <button
          type="button"
          className="ocall-connect-dismiss"
          title="Turn off calls. Settings › Call turns them back on."
          onClick={() => { if (call.settings) void call.save({ ...call.settings, enabled: false }); onDismiss(); }}
        >
          Dismiss
        </button>
        <button type="button" className="ocall-connect-cancel" onClick={onDismiss}>Cancel</button>
        <button type="submit" className="ocall-connect-go" disabled={!key.trim() || working}>
          {working && <Loader2 className="ocall-spin" size={13} />}
          Connect and call
        </button>
      </div>
    </form>
  );
});
