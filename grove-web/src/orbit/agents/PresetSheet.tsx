import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AgentConfigSelection } from "../../api/agentConfig";
import { createCustomAgent, deleteCustomAgent, updateCustomAgent, type CustomAgent } from "../../api/customAgent";
import { listInstalledAgentConfigs, type InstalledAgentConfig } from "../../api/marketplace";
import { MemoryAgentConfig } from "../../components/Memory/MemoryAgentConfig";
import { AgentPicker } from "../../components/ui/AgentPicker";
import { Combobox } from "../../components/ui/Combobox";
import { agentIconComponent } from "../../utils/agentIcon";
import { configForAgent } from "../../utils/agentConfig";
import { errorMessage } from "../../utils/errorMessage";
import { Block, Button, Group, Row, Segmented, Sheet, Toggle } from "../ui";
import { ConfirmButton } from "./AgentSheet";
import { formatEnv, joinArgs, parseEnv, splitArgs } from "./agentLibraryModel";
import type { WallCard } from "./agentWallModel";

interface Form {
  name: string;
  base: string;
  config: AgentConfigSelection;
  prompt: string;
  args: string;
  env: string;
  /** "" follows the base agent. */
  protocol: "" | "1" | "2";
}

function configFor(base: string, installed: InstalledAgentConfig[]): AgentConfigSelection {
  const agent = installed.find(item => item.id === base);
  return agent ? configForAgent(agent) : { source: "default", agent_id: base || undefined };
}

/** Create or edit a Preset: an agent saved with a model, settings and instructions. */
export function PresetSheet({ open, persona, initialBase, baseCards, personas, isDefault, onMakeDefault, onSaved, onClose }: {
  open: boolean;
  persona: CustomAgent | null;
  initialBase?: string;
  baseCards: WallCard[];
  personas: CustomAgent[];
  isDefault: boolean;
  onMakeDefault: (id: string) => void;
  onSaved: (next: CustomAgent[]) => void;
  onClose: () => void;
}) {
  const [installed, setInstalled] = useState<InstalledAgentConfig[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);

  // Fresh form each time the sheet opens on something new.
  const key = open ? (persona?.id ?? `new:${initialBase ?? ""}`) : null;
  if (key !== openKey) {
    setOpenKey(key);
    setError(null);
    if (key) {
      const base = persona?.base_agent ?? initialBase ?? baseCards.find(card => !card.hidden)?.id ?? baseCards[0]?.id ?? "";
      setForm({
        name: persona?.name ?? "",
        base,
        config: persona?.agent_config ?? configFor(base, installed),
        prompt: persona?.system_prompt ?? "",
        args: joinArgs(persona?.args_override ?? []),
        env: formatEnv(persona?.env_override ?? {}),
        protocol: persona?.acp_protocol_version ? (String(persona.acp_protocol_version) as "1" | "2") : "",
      });
      // Open Advanced right away when the preset already sets something there.
      setAdvanced(!!(persona?.args_override?.length || Object.keys(persona?.env_override ?? {}).length || persona?.acp_protocol_version));
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listInstalledAgentConfigs().then(list => { if (!cancelled) setInstalled(list); }).catch(() => {});
    return () => { cancelled = true; };
  }, [open]);

  // The agent's settings arrive after the form opens: start a new preset from them.
  const baseConfig = installed.find(item => item.id === form?.base);
  if (form && !persona && form.config.source === "default" && baseConfig && configForAgent(baseConfig).source !== "default") {
    setForm({ ...form, config: configForAgent(baseConfig) });
  }

  const options = baseCards.map(card => ({ id: card.id, value: card.id, label: card.name, icon: agentIconComponent(card.iconId) }));
  const baseName = baseCards.find(card => card.id === form?.base)?.name ?? form?.base ?? "";
  const capability = installed.find(item => item.id === form?.base)?.capability_snapshot ?? null;
  const configOptions = capability?.uses_config_options ? capability.config_options ?? [] : [];
  const modes = capability?.modes?.available ?? [];
  const config = form?.config;
  const showOptions = config?.source === "config_options" && configOptions.length > 0;
  const showModes = config?.source === "modes" && modes.length > 0;

  const save = async () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name) { setError("Give the preset a name."); return; }
    const env = parseEnv(form.env);
    const reserved = Object.keys(env).find(key => key.trim().toUpperCase().startsWith("GROVE_"));
    if (reserved) { setAdvanced(true); setError(`${reserved} is set by Grove; a preset can't set GROVE_ variables.`); return; }
    setSaving(true);
    setError(null);
    const fields = {
      name,
      base_agent: form.base,
      agent_config: form.config,
      system_prompt: form.prompt,
      env_override: env,
      acp_protocol_version: form.protocol ? (Number(form.protocol) as 1 | 2) : null,
    };
    // Leave the saved arguments alone unless they were edited here.
    const args = splitArgs(form.args);
    const argsChanged = !persona || JSON.stringify(args) !== JSON.stringify(persona.args_override ?? []);
    try {
      if (persona) {
        const next = await updateCustomAgent(persona.id, argsChanged ? { ...fields, args_override: args } : fields);
        onSaved(personas.map(item => (item.id === next.id ? next : item)));
      } else {
        const next = await createCustomAgent({ ...fields, args_override: args });
        onSaved([...personas, next]);
      }
      onClose();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!persona) return;
    try {
      await deleteCustomAgent(persona.id);
      onSaved(personas.filter(item => item.id !== persona.id));
      onClose();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const setHidden = async (hidden: boolean) => {
    if (!persona) return;
    const next = await updateCustomAgent(persona.id, { hidden });
    onSaved(personas.map(item => (item.id === next.id ? next : item)));
  };

  // A plugin's preset is read-only; duplicating it makes one of the user's own.
  const duplicate = async () => {
    if (!persona) return;
    setSaving(true);
    setError(null);
    try {
      const next = await createCustomAgent({
        name: `${persona.name} (copy)`,
        base_agent: persona.base_agent,
        agent_config: persona.agent_config,
        model: persona.model ?? null,
        mode: persona.mode ?? null,
        effort: persona.effort ?? null,
        duty: persona.duty ?? null,
        system_prompt: persona.system_prompt,
      });
      onSaved([...personas, next]);
      onClose();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  if (persona?.plugin) {
    const settings = [
      persona.model && `Model ${persona.model}`,
      persona.mode && `Mode ${persona.mode}`,
      persona.effort && `Effort ${persona.effort}`,
      ...(persona.agent_config.source === "config_options"
        ? Object.entries(persona.agent_config.values).map(([key, value]) => `${key} ${String(value)}`)
        : []),
    ].filter(Boolean).join(" · ");
    const baseKnown = baseCards.some(card => card.id === persona.base_agent);
    return (
      <Sheet open={open} onClose={onClose} label={persona.name} title={persona.name} description={persona.duty || undefined}>
        <div className="oui-sheet-body oui-scroll oaw-sheet">
          <Group>
            <Row title="Default for new chats" description={`New chats can't start with it while the ${persona.plugin.name} plugin is off or removed.`}>
              {isDefault ? <span className="oaw-chip">Default</span> : <Button size="sm" disabled={!baseKnown} onClick={() => onMakeDefault(persona.id)}>Make default</Button>}
            </Row>
          </Group>
          <Group>
            <Row title="Built on" description={baseKnown ? undefined : "Add this agent first to use the preset."}><span className="oaw-value">{baseName}</span></Row>
            {settings ? <Row title="Settings"><span className="oaw-value">{settings}</span></Row> : null}
            <Row title="Added by" description="The plugin keeps it up to date. Duplicate it to make your own changes."><span className="oaw-value">{persona.plugin.name} plugin</span></Row>
          </Group>
          {persona.system_prompt ? (
            <Group title="Instructions">
              <Block><pre className="oaw-readonly-prompt">{persona.system_prompt}</pre></Block>
            </Group>
          ) : null}
          {error ? <p className="oaw-error" role="alert">{error}</p> : null}
          <div className="oaw-foot">
            <span className="oaw-spacer" />
            <Button variant="ghost" onClick={onClose}>Close</Button>
            <Button variant="primary" disabled={saving} onClick={() => void duplicate()}>Duplicate</Button>
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} label={persona ? persona.name : "New preset"} title={persona ? persona.name : "New preset"}>
      {form ? (
        <div className="oui-sheet-body oui-scroll oaw-sheet">
          {persona ? (
            <Group>
              <Row title="Default for new chats">
                {isDefault ? <span className="oaw-chip">Default</span> : <Button size="sm" onClick={() => onMakeDefault(persona.id)}>Make default</Button>}
              </Row>
              <Row title="Show in agent menus">
                <Toggle label="Show in agent menus" checked={!persona.hidden} disabled={isDefault} onChange={on => void setHidden(!on)} />
              </Row>
            </Group>
          ) : null}
          <Group>
            <Block>
              <label className="oaw-field">
                <span>Name</span>
                <input className="oui-field" value={form.name} placeholder="Reviewer" autoFocus={!persona} onChange={event => setForm({ ...form, name: event.target.value })} />
              </label>
              <div className="oaw-field">
                <span>Built on</span>
                <AgentPicker
                  value={form.base}
                  onChange={base => setForm({ ...form, base, config: configFor(base, installed) })}
                  options={options}
                  allowCustom={false}
                  triggerSize="compact"
                  placeholder="Choose an agent"
                />
              </div>
              <div className="oaw-field">
                <span>Settings</span>
                {showOptions && config?.source === "config_options" ? (
                  <MemoryAgentConfig options={configOptions} config={config} onChange={next => setForm({ ...form, config: next })} />
                ) : showModes && config?.source === "modes" ? (
                  <Combobox
                    options={modes.map(([id, label]) => ({ id, value: id, label }))}
                    value={config.mode_id}
                    onChange={mode_id => setForm({ ...form, config: { ...config, mode_id } })}
                    allowCustom={false}
                    size="compact"
                  />
                ) : (
                  <span className="oaw-quiet">{capability ? `${baseName} has no settings to choose.` : `${baseName}'s settings show up here after you've used it once.`}</span>
                )}
              </div>
              <label className="oaw-field">
                <span>Instructions</span>
                <textarea className="oui-field oaw-prompt" rows={6} value={form.prompt} placeholder="Review changes like a senior engineer. Bugs and risky changes first, style last." onChange={event => setForm({ ...form, prompt: event.target.value })} />
              </label>
            </Block>
          </Group>
          <button type="button" className="oaw-fold" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <ChevronRight aria-hidden="true" />Advanced
          </button>
          {advanced ? (
            <Group>
              <Block>
                <label className="oaw-field">
                  <span>Arguments</span>
                  <input className="oui-field" value={form.args} placeholder="--add-dir ~/notes '--name=My Notes'" onChange={event => setForm({ ...form, args: event.target.value })} />
                </label>
                <label className="oaw-field">
                  <span>Environment</span>
                  <textarea className="oui-field oaw-env" rows={3} value={form.env} placeholder="KEY=value, one per line" onChange={event => setForm({ ...form, env: event.target.value })} />
                </label>
                <span className="oaw-quiet">Added to {baseName || "the agent"}'s own arguments and environment.</span>
              </Block>
              <Row title="ACP protocol">
                <Segmented<"" | "1" | "2">
                  size="sm"
                  ariaLabel="ACP protocol"
                  value={form.protocol}
                  onChange={protocol => setForm({ ...form, protocol })}
                  options={[{ value: "", label: "Agent's" }, { value: "1", label: "v1" }, { value: "2", label: "v2" }]}
                />
              </Row>
            </Group>
          ) : null}
          {error ? <p className="oaw-error" role="alert">{error}</p> : null}
          <div className="oaw-foot">
            {persona ? <ConfirmButton label="Delete preset" confirmLabel="Click again to delete" disabled={saving || isDefault} onConfirm={() => void remove()} /> : null}
            <span className="oaw-spacer" />
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={saving || !form.base} onClick={() => void save()}>{persona ? "Save" : "Create"}</Button>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
