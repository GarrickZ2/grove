import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, LogOut, Plug } from "lucide-react";
import {
  getGroveMcpSettings,
  revokeGroveMcpConnection,
  setGroveMcpEnabled,
  type GroveMcpSettings,
} from "../../../api/groveMcp";
import { copyText } from "../../../components/Share/shareFormat";
import { Block, Button, Group, Lead, Row, Toggle, agoText, useNow } from "../../ui";

const STDIO = "grove mcp serve";

/** What to paste to an Agent so it connects itself. */
function agentPrompt(url: string): string {
  return `Add the Grove MCP server, named "grove": the stdio command \`${STDIO}\` or the Streamable HTTP server ${url} (OAuth sign-in). Then list its tools to check it works.`;
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      className={`ost-mcp-copy${copied ? " is-done" : ""}`}
      onClick={() => void copyText(text).then(setCopied)}
      aria-label={copied ? "Copied" : label}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : label}
    </Button>
  );
}

/** Grove MCP: let apps outside Grove manage its Projects, Tasks and Sessions. */
export function GroveMcpPage({ headerSlot = null }: { headerSlot?: HTMLElement | null }) {
  const [settings, setSettings] = useState<GroveMcpSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(30_000);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setSettings(await getGroveMcpSettings(signal));
      setError(null);
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  const toggle = async (enabled: boolean) => {
    setSettings((current) => (current ? { ...current, enabled } : current));
    try {
      setSettings(await setGroveMcpEnabled(enabled));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    }
  };

  const revoke = async (id: string) => {
    setSettings((current) => current && { ...current, connections: current.connections.filter((c) => c.id !== id) });
    try {
      await revokeGroveMcpConnection(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    }
  };

  const enabled = settings?.enabled ?? false;
  const connections = settings?.connections ?? [];
  const url = `${window.location.origin}/mcp`;

  const header = settings ? (
    <div className="ost-mcp-head">
      <span className="ost-mcp-status">
        <i className={enabled ? "is-on" : ""} aria-hidden="true" />
        {enabled ? (connections.length ? `${connections.length} connected` : "Ready") : "Off"}
      </span>
      <Toggle checked={enabled} onChange={(next) => void toggle(next)} label="Grove MCP" />
    </div>
  ) : null;

  return (
    <>
      {headerSlot ? createPortal(header, headerSlot) : header}
      {error ? <p className="ost-error" role="alert">{error}</p> : null}

      <Group title="Connect" anchorId="connect">
        <Row dim={!enabled} title="HTTP" description={<span className="oui-mono ost-truncate">{url}</span>}>
          <CopyButton text={url} />
        </Row>
        <Row dim={!enabled} title="stdio" description={<span className="oui-mono">{STDIO}</span>}>
          <CopyButton text={STDIO} />
        </Row>
        <Block dim={!enabled}>
          <div className="ost-mcp-prompt-head">
            <span>Prompt for your Agent</span>
            <CopyButton text={agentPrompt(url)} />
          </div>
          <pre className="ost-mcp-prompt">{agentPrompt(url)}</pre>
        </Block>
      </Group>

      <Group title="Connected apps" anchorId="apps">
        {connections.map((connection) => (
          <Row
            key={connection.id}
            leading={<Lead><Plug /></Lead>}
            title={connection.name}
            description={`Last used ${agoText(connection.last_used_at * 1000, now)}`}
          >
            <Button
              variant="ghost"
              iconOnly
              danger
              title="Disconnect"
              aria-label={`Disconnect ${connection.name}`}
              onClick={() => void revoke(connection.id)}
            >
              <LogOut />
            </Button>
          </Row>
        ))}
        {settings && connections.length === 0 ? <Row title="No apps connected" dim /> : null}
        {!settings && !error ? <Row title="Loading…" dim /> : null}
      </Group>
    </>
  );
}
