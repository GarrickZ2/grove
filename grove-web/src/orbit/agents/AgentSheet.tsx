import { useEffect, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { CustomAgent } from "../../api/customAgent";
import type { InstallMethod } from "../../api/marketplace";
import { Block, Button, Group, Row, Segmented, Sheet, Toggle } from "../ui";
import { AgentIcon } from "./AgentIcon";
import { activeInstallation, hasUpdate, joinArgs, parseEnv, formatEnv, splitArgs } from "./agentLibraryModel";
import { makerOf, wayLabel, type WallCard } from "./agentWallModel";
import type { AgentLibrary } from "./useAgentLibrary";

/** A button that asks for a second click before it does something it can't undo. */
export function ConfirmButton({ label, confirmLabel, disabled, onConfirm }: { label: string; confirmLabel: string; disabled?: boolean; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 5000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return (
    <Button size="sm" variant={armed ? "secondary" : "ghost"} danger disabled={disabled} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? confirmLabel : label}
    </Button>
  );
}

export function AgentSheet({ card, library, isDefault, onMakeDefault, onHidden, onPresetHidden, onOpenPreset, onNewPreset, onClose }: {
  card: WallCard | null;
  library: AgentLibrary;
  isDefault: boolean;
  onMakeDefault: (id: string) => void;
  onHidden: (hidden: boolean) => void;
  onPresetHidden: (persona: CustomAgent, hidden: boolean) => void;
  onOpenPreset: (persona: CustomAgent) => void;
  onNewPreset: (base: string) => void;
  onClose: () => void;
}) {
  const agent = card?.agent ?? null;
  // Keep the last agent while the sheet animates out.
  const [shown, setShown] = useState(card);
  if (card && card !== shown) setShown(card);
  const view = card ?? shown;
  const a = agent ?? view?.agent ?? null;
  const installed = a?.installed ?? null;
  const active = a ? activeInstallation(a) : null;
  const managed = (installed?.installations ?? []).filter(install => install.method !== "external");
  const detected = view?.kind === "detected";
  const busy = !!a && library.busyId === a.id;
  const [advanced, setAdvanced] = useState(false);
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  if ((view?.key ?? null) !== sheetKey) { setSheetKey(view?.key ?? null); setAdvanced(false); }

  const subtitle = a ? [makerOf(a.authors), active?.version ? `v${active.version}` : null].filter(Boolean).join(" · ") : "";

  return (
    <Sheet
      open={!!card}
      onClose={onClose}
      label={view?.name ?? "Agent"}
      title={view?.name ?? ""}
      description={subtitle || undefined}
      lead={view ? <span className="oaw-icon is-lead" aria-hidden="true"><AgentIcon id={view.iconId} size={24} /></span> : undefined}
    >
      {view && a ? (
        <div className="oui-sheet-body oui-scroll oaw-sheet">
          {a.description ? <p className="oaw-desc">{a.description}</p> : null}
          <Group>
            <Row title="Default for new chats">
              {isDefault ? <span className="oaw-chip">Default</span> : <Button size="sm" onClick={() => onMakeDefault(a.id)}>Make default</Button>}
            </Row>
            <Row title="Show in agent menus" description={view.hidden ? "Turned off. Grove keeps it, but you won't see it when picking an agent." : undefined}>
              <Toggle label="Show in agent menus" checked={!view.hidden} disabled={busy || isDefault} onChange={on => onHidden(!on)} />
            </Row>
          </Group>

          <Group title="Presets">
            {view.presets.map(persona => (
              <Row key={persona.id} title={persona.name} description={persona.plugin ? `From the ${persona.plugin.name} plugin` : persona.system_prompt ? firstLine(persona.system_prompt) : undefined} dim={persona.hidden}>
                <Button size="sm" variant="ghost" onClick={() => onOpenPreset(persona)}>{persona.plugin ? "View" : "Edit"}</Button>
                {persona.plugin ? null : <Toggle label={`Show ${persona.name} in agent menus`} checked={!persona.hidden} onChange={on => onPresetHidden(persona, !on)} />}
              </Row>
            ))}
            <Block>
              <button type="button" className="oaw-link" onClick={() => onNewPreset(a.id)}><Plus aria-hidden="true" />New preset on {a.name}</button>
            </Block>
          </Group>

          {managed.length > 0 && installed ? (
            <Group>
              <Row title="Version" description={active?.version ? `v${active.version}` : undefined}>
                {hasUpdate(a) && active ? (
                  <Button size="sm" disabled={busy} onClick={() => void library.install(a.id, active.method)}>{busy ? "Updating…" : `Update to v${a.version}`}</Button>
                ) : <span className="oaw-quiet">Up to date</span>}
              </Row>
              <Row title="Update on its own">
                <Toggle label="Update on its own" checked={installed.auto_update} disabled={busy} onChange={auto_update => void library.patch(a.id, { auto_update })} />
              </Row>
            </Group>
          ) : null}

          {a.plugin ? (
            <Group>
              <Row title="Added by" description="Turning the plugin off removes it from the catalog. An npx or uvx copy then can't start."><span className="oaw-value">{a.plugin.name} plugin</span></Row>
            </Group>
          ) : null}

          {detected ? (
            <Group>
              <Row title="Found at" description={a.binary?.path ?? a.binary?.command ?? undefined} mono />
            </Group>
          ) : null}

          <button type="button" className="oaw-fold" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <ChevronRight aria-hidden="true" />Advanced
          </button>
          {advanced && installed ? <Advanced key={a.id} card={view} library={library} /> : null}

          {!detected && managed.length > 0 ? (
            <div className="oaw-foot">
              <ConfirmButton
                label="Remove from Grove"
                confirmLabel="Click again to remove"
                disabled={busy || isDefault}
                onConfirm={() => {
                  void (async () => {
                    for (const install of managed) await library.uninstall(a.id, install.method);
                    onClose();
                  })();
                }}
              />
              {isDefault ? <span className="oaw-quiet">Make another agent the default first.</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

function firstLine(text: string): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** How the agent starts: rarely touched, so it waits behind Advanced. */
function Advanced({ card, library }: { card: WallCard; library: AgentLibrary }) {
  const a = card.agent!;
  const installed = a.installed!;
  const channels = installed.installations.filter(install => install.status === "installed");
  const [args, setArgs] = useState(joinArgs(installed.args_override));
  const [env, setEnv] = useState(formatEnv(installed.env_override));
  const [protocol, setProtocol] = useState<"1" | "2">(String(installed.acp_protocol_version) as "1" | "2");
  const dirty = args !== joinArgs(installed.args_override) || env !== formatEnv(installed.env_override) || protocol !== String(installed.acp_protocol_version);
  const busy = library.busyId === a.id;
  const reset = () => { setArgs(joinArgs(installed.args_override)); setEnv(formatEnv(installed.env_override)); setProtocol(String(installed.acp_protocol_version) as "1" | "2"); };
  return (
    <Group>
      {channels.length > 1 ? (
        <Row title="Runs as">
          <Segmented<InstallMethod>
            size="sm"
            ariaLabel="Runs as"
            value={installed.selected_install_method}
            options={channels.map(install => ({ value: install.method, label: wayLabel(install.method) }))}
            onChange={method => void library.patch(a.id, { selected_install_method: method })}
          />
        </Row>
      ) : null}
      <Block>
        <label className="oaw-field">
          <span>Arguments</span>
          <input className="oui-field" value={args} placeholder="--add-dir '/path/to/My Notes'" onChange={event => setArgs(event.target.value)} />
        </label>
        <label className="oaw-field">
          <span>Environment</span>
          <textarea className="oui-field oaw-env" rows={3} value={env} placeholder="KEY=value, one per line" onChange={event => setEnv(event.target.value)} />
        </label>
      </Block>
      <Row title="ACP protocol">
        <Segmented<"1" | "2"> size="sm" ariaLabel="ACP protocol" value={protocol} onChange={setProtocol} options={[{ value: "1", label: "v1" }, { value: "2", label: "v2" }]} />
      </Row>
      {dirty ? (
        <Block>
          <div className="oaw-save">
            <Button size="sm" variant="ghost" onClick={reset}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void library.patch(a.id, {
              args_override: splitArgs(args),
              env_override: parseEnv(env),
              acp_protocol_version: Number(protocol) as 1 | 2,
            })}>Save</Button>
          </div>
        </Block>
      ) : null}
    </Group>
  );
}
