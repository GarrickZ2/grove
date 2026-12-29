import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowUpRight, AudioLines, Check, ChevronDown, Pause, Play, Plus, RotateCw, TriangleAlert } from "lucide-react";
import {
  createCallAgent, getCallAgent, listCallAgents, listCallLlms, listCallVoiceModels, syncCallAgent,
  type CallAgent, type CallAgentSummary, type CallLlm, type CallVoice, type CallVoiceModel,
} from "../../../../api/call";
import { callSettingsSaved, useCallSettings } from "../../../../hooks/useCallSettings";
import { Combobox } from "../../../../components/ui";
import { useProviderProfiles } from "../../../../components/AI/useAISettingsData";
import type { ProviderProfile } from "../../../../components/AI/types";
import { Block, Button, Group, Row, Toggle, usePopover } from "../../../ui";
import { LoadingGroup, Notice, ProviderSelect } from "./VoiceControls";
import { CallVoiceLibrary } from "./CallVoiceLibrary";
import { agentModel, agentModels, languageName, usableModels, useVoicePreview, voiceTags } from "./callVoice";
import { ConfirmDialog } from "../../../../components/Dialogs/ConfirmDialog";
import { openProviders } from "./voiceFormat";
import "./voice.css";
import "./call.css";

const isElevenLabs = (provider: ProviderProfile) => provider.type.toLowerCase() === "elevenlabs";

const errorText = (cause: unknown) => (cause as { message?: string } | null)?.message ?? String(cause);
const errorCode = (cause: unknown) => (cause as { data?: { code?: string } } | null)?.data?.code;

export function CallPage() {
  const { providers, loading } = useProviderProfiles();
  const { settings, error, save } = useCallSettings();

  if (loading || (!settings && !error)) return <LoadingGroup label="Loading call settings" />;
  if (!settings) return <Notice tone="error" standalone>{error}</Notice>;
  const services = providers.filter(isElevenLabs);
  const ready = settings.enabled && services.length > 0 && settings.providerId;
  // With one ElevenLabs connected there is nothing to choose.
  const chooseService = services.length !== 1 || services[0].id !== settings.providerId;

  return (
    <>
      <Group anchorId="call">
        {error && <Notice tone="error">{error}</Notice>}
        <Row title="Calls">
          <Toggle checked={settings.enabled} label="Calls" onChange={(enabled) => void save({ ...settings, enabled })} />
        </Row>
        {settings.enabled && chooseService && (
          <Row title="Voice service">
            {services.length === 0 ? (
              <Button variant="primary" onClick={openProviders}>Connect ElevenLabs</Button>
            ) : (
              <ProviderSelect
                providers={services}
                value={settings.providerId}
                clearable={false}
                onChange={(providerId) => { if (providerId) void save({ ...settings, providerId, agentId: "" }); }}
              />
            )}
          </Row>
        )}
      </Group>
      {ready && (
        <AgentEditor
          key={`${settings.providerId}:${settings.agentId}`}
          agentId={settings.agentId}
          onPick={(agentId) => void save({ ...settings, agentId })}
        />
      )}
    </>
  );
}

// ─── The Agent: read from ElevenLabs, edited here, written on Sync ──────────

/** The Agent as ElevenLabs has it: a stub prompt reads as differing from the
 *  full one shown, so the page offers to sync it. */
const asStored = (agent: CallAgent): CallAgent => (agent.stub_prompt ? { ...agent, prompt: "" } : agent);

/** What a sync writes; the rest of CallAgent is read-only. */
const editable = (agent: CallAgent) => JSON.stringify([
  agent.name, agent.language, agent.first_message, agent.prompt, agent.llm, agent.temperature,
  agent.voice.voice_id, agent.tts_model, agent.stability, agent.similarity_boost, agent.speed,
  agent.turn_timeout, agent.max_duration_seconds,
]);

/** Edits not synced yet, per Agent, while Grove is open: leaving the page or
 *  switching Agents keeps them. Never written anywhere. */
const unsynced = new Map<string, CallAgent>();

type Loaded =
  | { state: "loading" }
  | { state: "none" }
  | { state: "gone" }
  | { state: "error"; message: string }
  | { state: "ready"; agent: CallAgent };

function AgentEditor({ agentId, onPick }: { agentId: string; onPick: (agentId: string) => void }) {
  const [loaded, setLoaded] = useState<Loaded>(agentId ? { state: "loading" } : { state: "none" });
  const [draft, setDraft] = useState<CallAgent | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [justSynced, setJustSynced] = useState(false);
  const [agents, setAgents] = useState<CallAgentSummary[] | null>(null);
  const [models, setModels] = useState<CallVoiceModel[] | null>(null);
  const [llms, setLlms] = useState<CallLlm[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);

  /** Reads the Agent from ElevenLabs again; edits not synced are dropped. */
  const read = useCallback(() => {
    if (!agentId) return;
    unsynced.delete(agentId);
    setLoaded({ state: "loading" });
    getCallAgent(agentId)
      .then((agent) => { setLoaded({ state: "ready", agent: asStored(agent) }); setDraft(agent); setSyncError(null); })
      .catch((cause) => {
        const code = errorCode(cause);
        setLoaded(code === "call_agent_gone" ? { state: "gone" } : code === "no_call_agent" ? { state: "none" } : { state: "error", message: errorText(cause) });
      });
  }, [agentId]);

  useEffect(() => {
    if (!agentId) return;
    let live = true;
    callSettingsSaved()
      .then(() => getCallAgent(agentId))
      .then((agent) => { if (live) { setLoaded({ state: "ready", agent: asStored(agent) }); setDraft(unsynced.get(agent.agent_id) ?? agent); } })
      .catch((cause) => {
        if (!live) return;
        const code = errorCode(cause);
        setLoaded(code === "call_agent_gone" ? { state: "gone" } : code === "no_call_agent" ? { state: "none" } : { state: "error", message: errorText(cause) });
      });
    return () => { live = false; };
  }, [agentId]);

  useEffect(() => {
    let live = true;
    callSettingsSaved().then(listCallAgents).then((list) => { if (live) setAgents(list); }).catch(() => { if (live) setAgents([]); });
    callSettingsSaved().then(listCallVoiceModels).then((list) => { if (live) setModels(list); }).catch(() => { if (live) setModels([]); });
    callSettingsSaved().then(listCallLlms).then((list) => { if (live) setLlms(list); }).catch(() => { if (live) setLlms([]); });
    return () => { live = false; };
  }, []);

  const createAgent = async () => {
    setCreating(true);
    try {
      const agent = await createCallAgent("Grove Call");
      setAgents((list) => [{ agent_id: agent.agent_id, name: agent.name, grove: true, created_at: Date.now() / 1000 }, ...(list ?? [])]);
      onPick(agent.agent_id);
    } catch (cause) {
      setLoaded({ state: "error", message: errorText(cause) });
    } finally {
      setCreating(false);
    }
  };

  const picker = (
    <AgentPicker
      agents={agents}
      value={agentId}
      creating={creating}
      onPick={onPick}
      onCreate={() => void createAgent()}
    />
  );

  if (loaded.state !== "ready" || !draft) {
    return (
      <Group title="Agent">
        {loaded.state === "loading" ? (
          <Block><div className="ost-vc-loading"><span className="oui-skel" /><span className="oui-skel" /></div></Block>
        ) : (
          <Row
            leading={<span className="ost-vc-orb is-empty" aria-hidden="true" />}
            title={loaded.state === "gone" ? "This agent is gone from ElevenLabs" : loaded.state === "error" ? "Couldn't read the agent" : "No call agent"}
            description={loaded.state === "error" ? loaded.message : undefined}
          >
            {loaded.state === "error" && <Button variant="ghost" onClick={read}><RotateCw />Retry</Button>}
            {picker}
          </Row>
        )}
      </Group>
    );
  }

  const agent = loaded.agent;
  const dirty = editable(draft) !== editable(agent);
  const set = (patch: Partial<CallAgent>) => {
    setDraft((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      unsynced.set(next.agent_id, next);
      return next;
    });
    setJustSynced(false);
  };

  const sync = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const written = await syncCallAgent(draft);
      setLoaded({ state: "ready", agent: asStored(written) });
      setDraft(written);
      unsynced.delete(written.agent_id);
      setAgents((list) => list?.map((item) => (item.agent_id === written.agent_id ? { ...item, name: written.name } : item)) ?? list);
      setJustSynced(true);
    } catch (cause) {
      setSyncError(errorText(cause));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
      <div className="ost-vc-hero">
        <span className="ost-vc-orb" aria-hidden="true" />
        <div className="ost-vc-hero-main">
          <input
            className="ost-vc-name"
            value={draft.name}
            aria-label="Agent name"
            placeholder="Agent name"
            spellCheck={false}
            onChange={(event) => set({ name: event.target.value })}
          />
          <div className="ost-vc-hero-meta">
            <a
              className="ost-vc-hero-sub"
              href={`https://elevenlabs.io/app/agents/agents/${encodeURIComponent(agent.agent_id)}`}
              target="_blank"
              rel="noopener noreferrer"
              title="Open in ElevenLabs"
            >
              <span>ElevenLabs</span>
              <span className="ost-vc-hero-dot" aria-hidden="true">·</span>
              <span className="ost-v-id">{agent.agent_id}</span>
              <ArrowUpRight />
            </a>
            <span className="ost-vc-hero-dot" aria-hidden="true">·</span>
            <button type="button" className="ost-vc-hero-reload" onClick={() => (dirty ? setConfirmReload(true) : read())} disabled={syncing} title="Read this agent from ElevenLabs again">
              <RotateCw />Reload
            </button>
          </div>
        </div>
        <div className="ost-vc-hero-actions">
          {justSynced && !dirty && <span className="ost-vc-synced"><Check />Synced</span>}
          {picker}
        </div>
      </div>
      {agent.missing_tools && (
        <div className="ost-vc-warn"><TriangleAlert /><span>Grove's call tools aren't on this agent. Sync adds them.</span></div>
      )}

      <VoiceGroup draft={draft} models={models} onChange={set} />
      <ConversationGroup draft={draft} llms={llms} onChange={set} />

      <Group title="Turns">
        <Row title="Silence before it speaks up">
          <Seconds value={draft.turn_timeout} min={1} max={30} onChange={(turn_timeout) => set({ turn_timeout })} />
        </Row>
        <Row title="Longest call">
          <Seconds value={Math.round(draft.max_duration_seconds / 60)} unit="min" min={1} max={120} onChange={(minutes) => set({ max_duration_seconds: minutes * 60 })} />
        </Row>
      </Group>

      <div className={`ost-vc-dock${dirty || syncError || (agent.missing_tools && !dirty) ? " is-on" : ""}`} aria-hidden={!(dirty || syncError || agent.missing_tools)}>
        <span className="ost-vc-dock-dot" />
        <span className="ost-vc-dock-text">{syncError ?? (dirty ? "Changes not in ElevenLabs yet" : "Tools missing")}</span>
        {dirty && !agent.stub_prompt && <Button variant="ghost" size="sm" disabled={syncing} onClick={() => { unsynced.delete(agent.agent_id); setDraft(agent); setSyncError(null); }}>Discard</Button>}
        <Button variant="primary" size="sm" disabled={syncing} onClick={() => void sync()}>
          {syncing ? <RotateCw className="ost-spin" /> : null}Sync
        </Button>
      </div>
      <ConfirmDialog
        isOpen={confirmReload}
        title="Discard changes?"
        message="Your changes aren't in ElevenLabs yet."
        confirmLabel="Discard and reload"
        variant="warning"
        onConfirm={() => { setConfirmReload(false); read(); }}
        onCancel={() => setConfirmReload(false)}
      />
    </>
  );
}

function AgentPicker({ agents, value, creating, onPick, onCreate }: {
  agents: CallAgentSummary[] | null;
  value: string;
  creating: boolean;
  onPick: (agentId: string) => void;
  onCreate: () => void;
}) {
  const { open, close, toggle, rootRef } = usePopover();
  const pick = (run: () => void) => { close(); run(); };
  return (
    <span ref={rootRef} className="oui-pop-anchor">
      <Button variant="secondary" size="sm" aria-haspopup="menu" aria-expanded={open} disabled={creating} onClick={toggle}>
        {creating ? <><RotateCw className="ost-spin" />Creating…</> : <>Switch agent<ChevronDown /></>}
      </Button>
      {open && (
        <div className="oui-pop ost-vc-agents" role="menu" aria-label="Agents">
          <div className="ost-vc-agents-list">
            {agents === null
              ? <div className="ost-vc-agents-empty"><span className="oui-skel" /></div>
              : agents.map((agent) => {
                const current = agent.agent_id === value;
                return (
                  <button
                    key={agent.agent_id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    className={`ost-vc-agent${current ? " is-current" : ""}`}
                    onClick={() => pick(() => { if (!current) onPick(agent.agent_id); })}
                  >
                    <span className={`ost-vc-orb is-mini${agent.grove ? "" : " is-plain"}`} aria-hidden="true" />
                    <span className="ost-vc-agent-copy">
                      <b>{agent.name || agent.agent_id}</b>
                      <span>{agent.created_at ? new Date(agent.created_at * 1000).toLocaleDateString() : agent.agent_id}</span>
                    </span>
                    {current && <Check className="ost-vc-agent-check" />}
                  </button>
                );
              })}
          </div>
          <div className="ost-vc-agents-sep" />
          <button type="button" role="menuitem" className="ost-vc-agent" onClick={() => pick(onCreate)}>
            <span className="ost-vc-agent-plus" aria-hidden="true"><Plus /></span>
            <span className="ost-vc-agent-copy"><b>New agent</b></span>
          </button>
        </div>
      )}
    </span>
  );
}

// ─── Voice ──────────────────────────────────────────────────────────────────

function VoiceGroup({ draft, models, onChange }: { draft: CallAgent; models: CallVoiceModel[] | null; onChange: (patch: Partial<CallAgent>) => void }) {
  const [library, setLibrary] = useState(false);
  const preview = useVoicePreview();
  const voice = draft.voice;
  // Every language an Agent can speak; picking one moves the voice model to
  // one ElevenLabs takes for it.
  const languages = useMemo(() => {
    const seen = new Map<string, CallVoiceModel["languages"][number]>();
    const callModels = [...agentModels("en"), ...agentModels("xx")];
    for (const item of models ?? []) if (callModels.includes(item.model_id)) for (const language of item.languages) if (!seen.has(language.code)) seen.set(language.code, language);
    const list = [...seen.values()].sort((a, b) => languageName(a.code, a.name).localeCompare(languageName(b.code, b.name)));
    return list.some((language) => language.code === draft.language) || !draft.language ? list : [...list, { code: draft.language, name: draft.language }];
  }, [models, draft.language]);
  const modelOptions = usableModels(draft.language, models ?? [])
    .map((item) => ({ id: item.model_id, value: item.model_id, label: item.name, description: item.model_id }));
  if (draft.tts_model && !modelOptions.some((option) => option.value === draft.tts_model)) {
    modelOptions.push({ id: draft.tts_model, value: draft.tts_model, label: draft.tts_model, description: "" });
  }
  const tags = voiceTags(voice);
  // The library filters by any language a model speaks, not only this one's.
  const allLanguages = useMemo(() => {
    const seen = new Map<string, CallVoiceModel["languages"][number]>();
    for (const item of models ?? []) for (const language of item.languages) if (!seen.has(language.code)) seen.set(language.code, language);
    return [...seen.values()].sort((a, b) => languageName(a.code, a.name).localeCompare(languageName(b.code, b.name)));
  }, [models]);

  return (
    <Group title="Voice">
      <div className="ost-vc-voice">
        <button
          type="button"
          className="ost-vc-play is-lg"
          disabled={!voice.preview_url}
          aria-label={preview.playing === voice.voice_id ? "Stop preview" : "Play preview"}
          onClick={() => preview.toggle(voice)}
        >
          {preview.playing === voice.voice_id ? <Pause /> : voice.preview_url ? <Play /> : <AudioLines />}
        </button>
        <div className="ost-vc-voice-copy">
          <span className="ost-vc-voice-name">{voice.name || voice.voice_id || "No voice"}</span>
          <span className="ost-vc-tags">
            {tags.map((tag) => <span key={tag} className="ost-vc-tag">{tag}</span>)}
            {voice.owner_id && <span className="ost-vc-tag is-accent">Library</span>}
          </span>
        </div>
        <Button onClick={() => setLibrary(true)}>Change<ChevronDown /></Button>
      </div>
      <Row title="Voice model">
        <div className="ost-picker">
          <Combobox options={modelOptions} value={draft.tts_model} onChange={(tts_model) => onChange({ tts_model })} allowCustom={false} size="compact" loading={models === null} placeholder="Model" />
        </div>
      </Row>
      <Row title="Language">
        <div className="ost-picker">
          <Combobox
            options={languages.map((language) => ({ id: language.code, value: language.code, label: languageName(language.code, language.name), description: language.code }))}
            value={draft.language}
            onChange={(language) => onChange({ language, tts_model: agentModel(language, draft.tts_model, models ?? []) })}
            allowCustom={false}
            size="compact"
            searchable
            searchPlaceholder="Search languages"
            loading={models === null}
            emptyText="No language matches"
            placeholder="Language"
          />
        </div>
      </Row>
      <Row title="Speed"><Slider value={draft.speed} min={0.7} max={1.2} step={0.01} onChange={(speed) => onChange({ speed })} /></Row>
      <Row title="Stability"><Slider value={draft.stability} min={0} max={1} step={0.01} onChange={(stability) => onChange({ stability })} /></Row>
      <Row title="Similarity"><Slider value={draft.similarity_boost} min={0} max={1} step={0.01} onChange={(similarity_boost) => onChange({ similarity_boost })} /></Row>
      <CallVoiceLibrary
        open={library}
        current={voice}
        language={draft.language}
        languages={allLanguages}
        models={models ?? []}
        onClose={() => setLibrary(false)}
        onPick={(picked: CallVoice) => {
          // A voice that doesn't speak the Agent's language brings its own.
          const speaks = new Set([picked.language, ...picked.languages, ...picked.verified.map((item) => item.language)].filter(Boolean));
          const language = picked.language && !speaks.has(draft.language) && languages.some((item) => item.code === picked.language) ? picked.language : draft.language;
          onChange({ voice: picked, language, tts_model: agentModel(language, draft.tts_model, models ?? []) });
          setLibrary(false);
        }}
      />
    </Group>
  );
}

// ─── Conversation ───────────────────────────────────────────────────────────

const VARIABLES = ["assistant_name", "work_context"];

function ConversationGroup({ draft, llms, onChange }: { draft: CallAgent; llms: CallLlm[] | null; onChange: (patch: Partial<CallAgent>) => void }) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const options = (llms ?? [])
    .filter((llm) => !llm.deprecated || llm.id === draft.llm)
    .map((llm) => ({
      id: llm.id,
      value: llm.id,
      label: llm.id,
      description: llm.deprecated ? `Deprecated${llm.replacement ? ` · use ${llm.replacement}` : ""}` : undefined,
    }));
  if (draft.llm && !options.some((option) => option.value === draft.llm)) options.unshift({ id: draft.llm, value: draft.llm, label: draft.llm, description: undefined });
  const current = llms?.find((llm) => llm.id === draft.llm);

  const insert = (name: string) => {
    const field = promptRef.current;
    const token = `{{${name}}}`;
    const start = field?.selectionStart ?? draft.prompt.length;
    const end = field?.selectionEnd ?? start;
    onChange({ prompt: draft.prompt.slice(0, start) + token + draft.prompt.slice(end) });
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(start + token.length, start + token.length); });
  };

  return (
    <Group title="Conversation">
      <Row title="Language model" description={current?.deprecated ? <span className="ost-vc-deprecated">Deprecated by ElevenLabs{current.replacement ? ` · ${current.replacement} replaces it` : ""}</span> : undefined}>
        <div className="ost-picker">
          <Combobox options={options} value={draft.llm} onChange={(llm) => onChange({ llm })} allowCustom={false} size="compact" searchable searchPlaceholder="Search models" loading={llms === null} emptyText="No model matches" placeholder="Model" />
        </div>
      </Row>
      <Row title="Temperature"><Slider value={draft.temperature} min={0} max={1} step={0.01} onChange={(temperature) => onChange({ temperature })} /></Row>
      <Block>
        <div className="ost-vc-fieldhead"><span>First message</span></div>
        <textarea
          className="oui-field ost-vc-text is-short"
          value={draft.first_message}
          placeholder="Silent until the user speaks"
          onChange={(event) => onChange({ first_message: event.target.value })}
        />
      </Block>
      <Block>
        <div className="ost-vc-fieldhead">
          <span>System prompt</span>
          <span className="ost-vc-vars">
            {VARIABLES.map((name) => (
              <button key={name} type="button" className="ost-vc-var" onClick={() => insert(name)}>{`{{${name}}}`}</button>
            ))}
          </span>
        </div>
        <textarea
          ref={promptRef}
          className="oui-field ost-vc-text is-prompt"
          value={draft.prompt}
          spellCheck={false}
          onChange={(event) => onChange({ prompt: event.target.value })}
        />
      </Block>
    </Group>
  );
}

// ─── Small controls ─────────────────────────────────────────────────────────

function Slider({ value, min, max, step, onChange }: { value: number; min: number; max: number; step: number; onChange: (value: number) => void }) {
  const fill = ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100;
  return (
    <span className="ost-vc-slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ "--fill": `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output>{value.toFixed(2)}</output>
    </span>
  );
}

function Seconds({ value, min, max, unit = "s", onChange }: { value: number; min: number; max: number; unit?: string; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) { setShown(value); setText(String(value)); }
  const commit = () => {
    const number = Math.round(Number(text));
    if (Number.isFinite(number)) onChange(Math.min(max, Math.max(min, number)));
    else setText(String(value));
  };
  return (
    <span className="ost-v-num">
      <input
        className="oui-field"
        inputMode="numeric"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
      />
      {unit}
    </span>
  );
}
