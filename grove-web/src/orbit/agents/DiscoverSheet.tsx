import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import type { InstallMethod } from "../../api/marketplace";
import { openExternalUrl } from "../../utils/openExternal";
import { Button, Group, Row, Sheet } from "../ui";
import { AgentIcon } from "./AgentIcon";
import { addWays, makerOf, type DiscoverItem } from "./agentWallModel";
import type { AgentLibrary } from "./useAgentLibrary";

const RUNTIME_LINK: Record<string, string> = {
  "Needs Node.js": "https://nodejs.org/",
  "Needs uv": "https://docs.astral.sh/uv/getting-started/installation/",
};

/** An agent from the catalog: what it is, how Grove would add it, and Add. */
export function DiscoverSheet({ item, library, onAdded, onClose }: {
  item: DiscoverItem | null;
  library: AgentLibrary;
  onAdded: (id: string) => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(item);
  if (item && item !== shown) setShown(item);
  const view = item ?? shown;
  const agent = view?.agent ?? null;
  const data = library.data;
  const ways = agent && data ? addWays(agent, data) : [];
  const runnable = ways.filter(way => !way.missing);
  const [picked, setPicked] = useState<Record<string, InstallMethod>>({});
  const method = agent ? (picked[agent.id] ?? runnable[0]?.method ?? null) : null;
  const busy = !!agent && library.busyId === agent.id;
  const site = agent?.website ?? agent?.repository ?? null;

  const add = async () => {
    if (!agent || !method) return;
    if (await library.install(agent.id, method)) onAdded(agent.id);
  };

  return (
    <Sheet
      open={!!item}
      onClose={onClose}
      label={agent?.name ?? "Agent"}
      title={agent?.name ?? ""}
      description={agent ? makerOf(agent.authors) || undefined : undefined}
      lead={agent ? <span className="oaw-icon is-lead" aria-hidden="true"><AgentIcon id={agent.id} size={24} /></span> : undefined}
    >
      {agent ? (
        <div className="oui-sheet-body oui-scroll oaw-sheet">
          {agent.description ? <p className="oaw-desc">{agent.description}</p> : null}
          <Group>
            {agent.authors.length ? <Row title="Made by"><span className="oaw-value">{agent.authors.map(name => name.replace(/\s*<[^>]*>\s*$/, "")).join(", ")}</span></Row> : null}
            {agent.plugin ? <Row title="Added by"><span className="oaw-value">{agent.plugin.name} plugin</span></Row> : null}
            {agent.license ? <Row title="License"><span className="oaw-value">{agent.license}</span></Row> : null}
            {agent.version ? <Row title="Version"><span className="oaw-value">v{agent.version}</span></Row> : null}
            {ways.length === 1 ? <Row title="Runs as"><span className="oaw-value">{ways[0].label}</span></Row> : null}
            {site ? <Row title="Website" href={site}><span className="oaw-value">{site.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span></Row> : null}
          </Group>

          {view?.failed ? <p className="oaw-error" role="alert">Couldn't add it last time: {view.failed}</p> : null}

          {ways.length > 1 ? (
            <Group title="Add as">
              {ways.map(way => (
                <button
                  key={way.method}
                  type="button"
                  role="radio"
                  aria-checked={method === way.method}
                  disabled={!!way.missing || busy}
                  className={`oui-row oaw-way${method === way.method ? " is-on" : ""}`}
                  onClick={() => setPicked({ ...picked, [agent.id]: way.method })}
                >
                  <span className="oaw-radio" aria-hidden="true" />
                  <span className="oui-row-copy">
                    <span className="oui-row-title">{way.label}</span>
                    <span className="oui-row-desc">{way.missing ?? (way.method === "binary" ? "Runs on its own" : "Uses what's on this computer")}</span>
                  </span>
                </button>
              ))}
            </Group>
          ) : null}

          <div className="oaw-foot is-end">
            {ways.length === 0 ? (
              <>
                <span className="oaw-quiet">Grove can't add this one for you. Install it yourself and it shows up here.</span>
                {site ? <Button size="sm" onClick={() => openExternalUrl(site)}>Get it<ExternalLink aria-hidden="true" /></Button> : null}
              </>
            ) : !method ? (
              <>
                <span className="oaw-quiet">{view?.blocked ?? ways[0].missing}. Install it, then come back.</span>
                {RUNTIME_LINK[view?.blocked ?? ways[0].missing ?? ""] ? (
                  <Button size="sm" onClick={() => openExternalUrl(RUNTIME_LINK[view?.blocked ?? ways[0].missing ?? ""])}>{(view?.blocked ?? ways[0].missing ?? "").replace("Needs ", "Get ")}<ExternalLink aria-hidden="true" /></Button>
                ) : null}
              </>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => void add()}>
                {busy ? <><Loader2 className="oaw-spin" aria-hidden="true" />Adding…</> : `Add ${agent.name}`}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
