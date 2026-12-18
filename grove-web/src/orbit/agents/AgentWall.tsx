import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Plus, RotateCw, Server, Sparkles } from "lucide-react";
import { invalidateAgentCatalog } from "../../api/agentCatalogChanges";
import type { CustomAgentServer } from "../../api/config";
import { updateCustomAgent, type CustomAgent } from "../../api/customAgent";
import type { SettingsState } from "../../components/Config/useSettingsState";
import { AgentIcon } from "./AgentIcon";
import { Button, PopoverMenu, SearchField, Toggle } from "../ui";
import { AgentSheet } from "./AgentSheet";
import { DiscoverSheet } from "./DiscoverSheet";
import { OtherAgentSheet } from "./OtherAgentSheet";
import { PresetSheet } from "./PresetSheet";
import { buildWall, makerOf, type DiscoverItem, type WallCard } from "./agentWallModel";
import { useAgentLibrary } from "./useAgentLibrary";
import "./agentWall.css";

/** Discover shows this many before "Show all". */
const DISCOVER_PEEK = 8;

type Open =
  | { kind: "agent"; id: string }
  | { kind: "discover"; id: string }
  | { kind: "preset"; id: string | null; base?: string }
  | { kind: "other"; id: string | null }
  | null;

/**
 * Settings › Agents: every agent the user can pick, as a wall of cards, with
 * the ones they can add below. Cards open a sheet to manage the agent.
 */
export function AgentWall({ settings, headerSlot }: { settings: SettingsState; headerSlot: HTMLElement | null }) {
  const library = useAgentLibrary();
  const { acpAgent, setAcpAgent, customAgents, saveCustomAgentServers, customAgentPersonas, updateCustomAgentPersonas } = settings;
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const { cards, all, discover } = useMemo(
    () => buildWall(library.data, customAgentPersonas, customAgents, acpAgent, query),
    [library.data, customAgentPersonas, customAgents, acpAgent, query],
  );
  const searching = query.trim().length > 0;
  const peek = searching || showAll ? discover : discover.slice(0, DISCOVER_PEEK);

  const saveServers = async (next: CustomAgentServer[]) => {
    await saveCustomAgentServers(next);
    invalidateAgentCatalog();
  };
  const savePersona = (persona: CustomAgent) => updateCustomAgentPersonas(customAgentPersonas.map(p => (p.id === persona.id ? persona : p)));

  const setHidden = async (card: WallCard, hidden: boolean) => {
    setBusy(card.key);
    try {
      if (card.agent) await library.patch(card.agent.id, { hidden });
      else if (card.server) await saveServers(customAgents.map(s => (s.id === card.server!.id ? { ...s, hidden } : s)));
      else if (card.persona) savePersona(await updateCustomAgent(card.persona.id, { hidden }));
    } finally {
      setBusy(null);
    }
  };
  const setPresetHidden = async (persona: CustomAgent, hidden: boolean) => savePersona(await updateCustomAgent(persona.id, { hidden }));

  const openCard = (card: WallCard) => {
    if (card.agent) setOpen({ kind: "agent", id: card.agent.id });
    else if (card.server) setOpen({ kind: "other", id: card.server.id });
    else if (card.persona) setOpen({ kind: "preset", id: card.persona.id });
  };

  const agentCard = open?.kind === "agent" ? all.find(card => card.agent?.id === open.id) ?? null : null;
  const discoverItem = open?.kind === "discover" ? discover.find(item => item.agent.id === open.id) ?? null : null;

  const actions = (
    <div className="oaw-actions">
      <SearchField value={query} onChange={setQuery} label="Search agents" placeholder="Search" className="oaw-search" />
      <PopoverMenu
        label="Add custom"
        items={[
          { id: "preset", icon: Sparkles, title: "Preset", description: "Save an agent with your settings, like Reviewer = Claude + Opus + your review rules", onSelect: () => setOpen({ kind: "preset", id: null }) },
          { id: "other", icon: Server, title: "Other agent", description: "Not in Discover? Connect it by command or URL", onSelect: () => setOpen({ kind: "other", id: null }) },
        ]}
        trigger={({ open: menuOpen, toggle }) => (
          <Button variant="primary" size="sm" aria-expanded={menuOpen} onClick={toggle}><Plus aria-hidden="true" />Add custom</Button>
        )}
      />
    </div>
  );

  return (
    <div className="oaw">
      {headerSlot ? createPortal(actions, headerSlot) : actions}
      {library.error ? <p className="oaw-error" role="alert">{library.error}</p> : null}

      <div className="oaw-grid" role="list" aria-label="Your agents">
        {library.data === null
          ? [0, 1, 2, 3].map(index => <div key={index} className="oaw-card is-loading" aria-hidden="true"><span className="oaw-icon" /><span className="oui-skel" /></div>)
          : cards.map(card => (
            <Card
              key={card.key}
              card={card}
              busy={busy === card.key}
              onOpen={() => openCard(card)}
              onHidden={hidden => void setHidden(card, hidden)}
              onPreset={persona => setOpen({ kind: "preset", id: persona.id })}
            />
          ))}
        {library.data !== null && cards.length === 0 ? <p className="oaw-empty">{searching ? `None of your agents match “${query.trim()}”.` : "No agents yet. Add one from Discover."}</p> : null}
      </div>

      <section className="oaw-discover" aria-label="Discover">
        <div className="oaw-dhead">
          <h3>Discover</h3>
          <button type="button" className="oaw-refresh" disabled={library.refreshing} onClick={() => void library.refresh()} title="Get the latest agent list">
            <RotateCw className={library.refreshing ? "oaw-spin" : undefined} aria-hidden="true" />{library.refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        <div className="oaw-dgrid" role="list">
          {peek.map(item => <DiscoverTile key={item.agent.id} item={item} onOpen={() => setOpen({ kind: "discover", id: item.agent.id })} />)}
        </div>
        {library.data !== null && peek.length === 0 ? <p className="oaw-empty">{searching ? "Nothing else matches." : "You have every agent Grove knows about."}</p> : null}
        {!searching && !showAll && discover.length > DISCOVER_PEEK ? (
          <button type="button" className="oaw-more" onClick={() => setShowAll(true)}>Show all · {discover.length - DISCOVER_PEEK} more</button>
        ) : null}
      </section>

      <AgentSheet
        card={agentCard}
        library={library}
        isDefault={agentCard?.isDefault ?? false}
        onMakeDefault={id => setAcpAgent(id)}
        onHidden={hidden => agentCard && void setHidden(agentCard, hidden)}
        onPresetHidden={(persona, hidden) => void setPresetHidden(persona, hidden)}
        onOpenPreset={persona => setOpen({ kind: "preset", id: persona.id })}
        onNewPreset={base => setOpen({ kind: "preset", id: null, base })}
        onClose={() => setOpen(null)}
      />
      <DiscoverSheet
        item={discoverItem as DiscoverItem | null}
        library={library}
        onAdded={id => setOpen({ kind: "agent", id })}
        onClose={() => setOpen(null)}
      />
      <PresetSheet
        open={open?.kind === "preset"}
        persona={open?.kind === "preset" && open.id ? customAgentPersonas.find(p => p.id === open.id) ?? null : null}
        initialBase={open?.kind === "preset" ? open.base : undefined}
        baseCards={all.filter(card => card.kind !== "preset")}
        personas={customAgentPersonas}
        isDefault={open?.kind === "preset" && !!open.id && open.id === acpAgent}
        onMakeDefault={id => setAcpAgent(id)}
        onSaved={next => updateCustomAgentPersonas(next)}
        onClose={() => setOpen(null)}
      />
      <OtherAgentSheet
        open={open?.kind === "other"}
        server={open?.kind === "other" && open.id ? customAgents.find(s => s.id === open.id) ?? null : null}
        servers={customAgents}
        isDefault={open?.kind === "other" && !!open.id && open.id === acpAgent}
        onMakeDefault={id => setAcpAgent(id)}
        onSave={saveServers}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

function Card({ card, busy, onOpen, onHidden, onPreset }: {
  card: WallCard;
  busy: boolean;
  onOpen: () => void;
  onHidden: (hidden: boolean) => void;
  onPreset: (persona: CustomAgent) => void;
}) {
  return (
    <div
      role="listitem"
      className={`oaw-card${card.isDefault ? " is-default" : ""}${card.hidden ? " is-off" : ""}`}
    >
      <button type="button" className="oaw-hit" aria-label={`${card.name} settings`} onClick={onOpen} />
      <span className="oaw-icon" aria-hidden="true"><AgentIcon id={card.iconId} size={22} /></span>
      {card.isDefault ? <span className="oaw-default">Default</span> : card.server?.plugin || card.persona?.plugin ? null : (
        <span className="oaw-switch">
          <Toggle label={`Show ${card.name} in agent menus`} checked={!card.hidden} disabled={busy} onChange={on => onHidden(!on)} />
        </span>
      )}
      <span className="oaw-name">{card.name}</span>
      {card.presets.length > 0 ? (
        <span className="oaw-tags">
          {card.presets.map(persona => (
            <button key={persona.id} type="button" className={`oaw-tag${persona.hidden ? " is-off" : ""}`} onClick={() => onPreset(persona)}>{persona.name}</button>
          ))}
        </span>
      ) : card.meta ? <span className={`oaw-meta${card.meta.tone === "ok" ? " is-ok" : ""}`}>{card.meta.text}</span> : null}
    </div>
  );
}

function DiscoverTile({ item, onOpen }: { item: DiscoverItem; onOpen: () => void }) {
  const { agent } = item;
  return (
    <button type="button" role="listitem" className="oaw-tile" onClick={onOpen}>
      <span className="oaw-icon is-small" aria-hidden="true"><AgentIcon id={agent.id} size={16} /></span>
      <span className="oaw-tile-copy">
        <b>{agent.name}</b>
        <small className={item.blocked || item.failed ? "is-warn" : undefined}>{item.blocked ?? (item.failed ? "Couldn't add" : makerOf(agent.authors))}</small>
      </span>
      <ChevronRight aria-hidden="true" />
    </button>
  );
}
