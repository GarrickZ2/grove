import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Loader2, RotateCw } from "lucide-react";
import type { MarketplaceAgent, MarketplaceResponse } from "../../api/marketplace";
import { agentIconComponent } from "../../utils/agentIcon";
import { openExternalUrl } from "../../utils/openExternal";
import { Button, Lead, SearchField } from "../ui";
import { addableAgents, methodLabel, missingRuntime, preferredMethod } from "./agentLibraryModel";
import type { AgentLibrary } from "./useAgentLibrary";
import "./agents.css";

function AgentGlyph({ id }: { id: string }) {
  return <Lead>{createElement(agentIconComponent(id), { size: 17 })}</Lead>;
}

function SkeletonRows({ count }: { count: number }) {
  return <>{Array.from({ length: count }, (_, index) => (
    <div key={index} className="oui-row oag-row is-loading" aria-hidden="true"><span className="oui-lead" /><span className="oui-skel oag-skel" /></div>
  ))}</>;
}

/** Search every agent Grove knows and add one in place. */
export function AddAgents({ library, autoFocus = false, className, onAdded }: { library: AgentLibrary; autoFocus?: boolean; className?: string; onAdded?: (id: string) => void }) {
  const { data, busyId, install, refresh, refreshing } = library;
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  const agents = useMemo(() => (data ? addableAgents(data, query) : null), [data, query]);
  return (
    <div className={`oag-add${className ? ` ${className}` : ""}`}>
      <div className="oag-add-bar">
        <SearchField inputRef={input} value={query} onChange={setQuery} label={data ? `Search ${data.agents.filter(agent => agent.install_state === "not-installed").length} agents` : "Search agents"} />
        <Button size="sm" variant="ghost" disabled={refreshing} onClick={() => void refresh()}>
          <RotateCw className={refreshing ? "oag-spin" : undefined} aria-hidden="true" />Check again
        </Button>
      </div>
      <div className="oui-group oag-list oag-add-list" role="list" aria-label="Agents you can add">
        {agents === null ? <SkeletonRows count={5} /> : agents.length === 0 ? (
          <div className="oui-row oag-empty">{query ? `Nothing matches “${query}”.` : "You have every agent Grove knows about."}</div>
        ) : agents.map(agent => <AddRow key={agent.id} agent={agent} data={data!} busy={busyId === agent.id} onInstall={method => void install(agent.id, method).then(ok => { if (ok) onAdded?.(agent.id); })} />)}
      </div>
    </div>
  );
}

function AddRow({ agent, data, busy, onInstall }: { agent: MarketplaceAgent; data: MarketplaceResponse; busy: boolean; onInstall: (method: NonNullable<ReturnType<typeof preferredMethod>>) => void }) {
  const method = preferredMethod(agent, data);
  const blocked = missingRuntime(method, data);
  const site = agent.website ?? agent.repository;
  return (
    <div role="listitem" className="oui-row oag-row">
      <AgentGlyph id={agent.id} />
      <span className="oui-row-copy">
        <span className="oui-row-title">{agent.name}</span>
        {agent.description ? <span className="oui-row-desc oag-clamp">{agent.description}</span> : null}
      </span>
      <div className="oui-row-control">
        {method ? (
          <Button size="sm" variant="secondary" disabled={busy || Boolean(blocked)} title={blocked ?? `Install with ${methodLabel(method)}`} onClick={() => onInstall(method)}>
            {busy ? <><Loader2 className="oag-spin" aria-hidden="true" />Adding</> : blocked ?? "Add"}
          </Button>
        ) : site ? (
          <Button size="sm" variant="ghost" title="Install it yourself, then Check again" onClick={() => openExternalUrl(site)}>
            Get it<ExternalLink aria-hidden="true" />
          </Button>
        ) : <span className="oag-muted">Install it yourself</span>}
      </div>
    </div>
  );
}
