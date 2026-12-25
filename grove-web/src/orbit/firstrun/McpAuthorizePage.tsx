import { useEffect, useState } from "react";
import { Check, FolderGit2, Loader2, MonitorSmartphone, Sprout, SquareTerminal, X } from "lucide-react";
import { decideAuthorize, getAuthorizeClient } from "../../api/groveMcp";
import { GroveIcon } from "../../components/Layout/GroveIcon";
import "../tokens.css";
import "./auth.css";

type Phase = "loading" | "ask" | "sending" | "done" | "denied" | "error";

/**
 * `/oauth/authorize`: an app asks to use Grove MCP. Sits behind Grove's own
 * sign-in (AuthGate), so the person approving is signed in to this Grove.
 */
export function McpAuthorizePage() {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const incomplete = params.get("response_type") !== "code" || !clientId || !redirectUri;
  const [phase, setPhase] = useState<Phase>(incomplete ? "error" : "loading");
  const [name, setName] = useState("");
  const [machines, setMachines] = useState<string[]>([]);
  const [error, setError] = useState(
    incomplete ? "This sign-in link is incomplete. Start connecting again from the app." : "",
  );

  useEffect(() => {
    if (incomplete) return;
    getAuthorizeClient(clientId, redirectUri)
      .then((client) => {
        setName(client.name);
        setMachines(client.machines);
        setPhase("ask");
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      });
  }, [incomplete, clientId, redirectUri]);

  const decide = async (approve: boolean) => {
    setPhase("sending");
    try {
      const { redirect } = await decideAuthorize({
        client_id: clientId,
        redirect_uri: redirectUri,
        state: params.get("state") ?? undefined,
        code_challenge: params.get("code_challenge") ?? undefined,
        code_challenge_method: params.get("code_challenge_method") ?? undefined,
        approve,
      });
      setPhase(approve ? "done" : "denied");
      window.location.assign(redirect);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("error");
    }
  };

  const host = window.location.host;

  return (
    <div className="orbit-ui oas">
      <div className="oas-backdrop" aria-hidden="true" />
      <div className="oas-card">
        {phase === "done" || phase === "denied" ? (
          <div className="oas-swap" key={phase}>
            <div className={`oas-result${phase === "denied" ? " is-no" : ""}`}>
              {phase === "done" ? <Check size={30} strokeWidth={2.4} /> : <X size={30} strokeWidth={2.4} />}
            </div>
            <h1 className="oas-title">{phase === "done" ? `${name} is connected` : "Not connected"}</h1>
            <p className="oas-msg oas-center">You can close this tab</p>
          </div>
        ) : (
          <>
            <div className="oas-mark">
              <GroveIcon size={72} />
            </div>
            {phase === "loading" ? (
              <div className="oas-swap"><div className="oas-bar" aria-hidden="true"><i /></div></div>
            ) : phase === "error" ? (
              <div className="oas-swap">
                <h1 className="oas-title">Can't connect this app</h1>
                <p role="alert" className="oas-msg is-bad oas-center">{error}</p>
              </div>
            ) : (
              <div className="oas-swap">
                <h1 className="oas-title">{name} wants to use Grove</h1>
                <span className="oas-server"><i aria-hidden="true" />{host}</span>
                <ul className="oas-caps">
                  <li><span><FolderGit2 size={14} /></span><b>Projects and Tasks<small>See, create and organize them</small></b></li>
                  <li><span><SquareTerminal size={14} /></span><b>Sessions<small>Start agents and send them work on this computer</small></b></li>
                  <li><span><Sprout size={14} /></span><b>Buddies and Routines<small>Message your Buddies, schedule prompts</small></b></li>
                  <li><span><MonitorSmartphone size={14} /></span><b>Paired machines<small>{machines.length ? `All of this on ${machines.join(", ")}` : "All of this on machines you pair"}</small></b></li>
                </ul>
                <div className="oas-acts">
                  <button type="button" className="oas-go is-secondary" disabled={phase === "sending"} onClick={() => void decide(false)}>Cancel</button>
                  <button type="button" className="oas-go" disabled={phase === "sending"} onClick={() => void decide(true)}>
                    {phase === "sending" ? <Loader2 className="oas-spin" size={15} aria-hidden="true" /> : null}
                    Allow
                  </button>
                </div>
                <p className="oas-foot">Disconnect anytime in Settings › Grove MCP</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
