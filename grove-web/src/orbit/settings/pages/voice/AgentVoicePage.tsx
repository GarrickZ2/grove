import { useState, type ReactNode } from "react";
import { Headphones, Loader2, Pause, Pencil, Play, Plus, Trash2, Volume2 } from "lucide-react";
import { getSpeakingProviderSchema, listSpeakingVoices, previewSpeakingProfile } from "../../../../api";
import { Combobox, type ComboboxOption } from "../../../../components/ui";
import { VoiceIdentityIcon } from "../../../../components/AI/components/VoiceIdentityIcon";
import { MetaPill, RichModelPicker, RichVoicePicker } from "../../../../components/AI/components/SpeakingPickers";
import { useProviderProfiles, useSpeakingProfiles, type SpeakingProfilesState } from "../../../../components/AI/useAISettingsData";
import { SPOKEN_LIMITS, useSpeakingProfileEditor, voiceMeta, type SpeakingProfileEditor } from "../../../../components/AI/useSpeakingProfileEditor";
import type { ProviderProfile, SpeakingProfile, SpeakingProfileConfig, SpeakingProviderField, SpeakingVoice } from "../../../../components/AI/types";
import { Block, Button, Group, Lead, Row, Toggle } from "../../../ui";
import { LoadingGroup, Notice } from "./VoiceControls";
import { openProviders } from "./voiceFormat";
import { ConfirmDialog } from "../../../../components/Dialogs/ConfirmDialog";
import "./voice.css";

export function AgentVoicePage() {
  const { providers, loading: providersLoading } = useProviderProfiles();
  const speaking = useSpeakingProfiles();
  if (providersLoading || speaking.loading) return <LoadingGroup label="Loading agent voice settings" />;
  if (speaking.loadError) {
    return (
      <div className="ost-empty">
        <b>Agent voice is unavailable</b>
        <span>{speaking.loadError}</span>
        <Button variant="primary" onClick={() => void speaking.retry()}>Retry</Button>
      </div>
    );
  }
  return <SpeakingProfiles speaking={speaking} providers={providers} />;
}

/** Which profile's editor is open: a saved one, a new one, or none. */
type Editing = { id: string } | "new" | null;

function SpeakingProfiles({ speaking, providers }: { speaking: SpeakingProfilesState; providers: ProviderProfile[] }) {
  const editor = useSpeakingProfileEditor({
    profiles: speaking.profiles,
    providers,
    loadError: speaking.loadError,
    onCreate: speaking.create,
    onUpdate: speaking.update,
    onDelete: speaking.remove,
    onListVoices: listSpeakingVoices,
    onGetProviderSchema: getSpeakingProviderSchema,
    onPreview: previewSpeakingProfile,
  });
  const [editing, setEditing] = useState<Editing>(null);
  const hasProvider = editor.speakingProviders.length > 0;

  const open = (next: Editing) => {
    if (next === "new") editor.startCreate();
    else if (next) editor.selectProfile(next.id);
    setEditing(next);
  };
  const editingId = editing && editing !== "new" ? editing.id : null;

  return (
    <Group
      title="Speaking profiles"
      anchorId="profiles"
      actions={hasProvider && speaking.profiles.length > 0 ? (
        <Button onClick={() => open("new")} disabled={editing !== null}><Plus />New profile</Button>
      ) : undefined}
    >
      {!hasProvider ? (
        <Row
          leading={<Lead><Volume2 /></Lead>}
          title="Connect a voice provider"
          description="Agents speak through an ElevenLabs account."
        >
          <Button variant="primary" onClick={openProviders}>Add provider</Button>
        </Row>
      ) : speaking.profiles.length === 0 && editing !== "new" ? (
        <Row leading={<Lead><Volume2 /></Lead>} title="No speaking profiles yet">
          <Button variant="primary" onClick={() => open("new")}>Create profile</Button>
        </Row>
      ) : null}

      {editing === "new" ? <ProfileForm editor={editor} onClose={() => setEditing(null)} /> : null}

      {speaking.profiles.map((profile) => (
        <ProfileRow
          key={profile.id}
          profile={profile}
          editing={editingId === profile.id}
          locked={editing !== null && editingId !== profile.id}
          onEdit={() => open({ id: profile.id })}
        >
          {editingId === profile.id ? <ProfileForm editor={editor} onClose={() => setEditing(null)} /> : null}
        </ProfileRow>
      ))}
    </Group>
  );
}

function ProfileRow({ profile, editing, locked, onEdit, children }: {
  profile: SpeakingProfile;
  editing: boolean;
  locked: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  const voice = typeof profile.config.voiceName === "string" ? profile.config.voiceName : null;
  const model = typeof profile.config.modelId === "string" ? profile.config.modelId : null;
  return (
    <>
      <Row
        leading={<VoiceIdentityIcon kind="profile" id={profile.id} size="sm" />}
        title={profile.name}
        description={[voice, model].filter(Boolean).join(" · ") || undefined}
      >
        {!editing ? (
          <Button variant="ghost" iconOnly title="Edit profile" aria-label={`Edit ${profile.name}`} disabled={locked} onClick={onEdit}>
            <Pencil />
          </Button>
        ) : null}
      </Row>
      {children}
    </>
  );
}

function ProfileForm({ editor, onClose }: { editor: SpeakingProfileEditor; onClose: () => void }) {
  const { draft, catalog, providerConnected, activeVoice, playingVoiceId } = editor;
  const providerOptions: ComboboxOption[] = editor.speakingProviders.map((item) => ({
    id: item.id,
    value: item.id,
    label: item.name,
    description: item.status === "verified" ? "Connected" : "Connection required",
  }));
  const messages = [editor.error, ...editor.providerIssueMessages].filter((message): message is string => Boolean(message));
  const save = async () => {
    if (await editor.saveProfile()) onClose();
  };
  const confirmRemove = async () => {
    if (await editor.confirmDeleteProfile()) onClose();
  };

  return (
    <Block>
      {messages.map((message) => <Notice key={message}>{message}</Notice>)}
      {editor.provider && !providerConnected ? (
        <Notice tone="warn">Test this provider's connection in AI providers to load its voices.</Notice>
      ) : null}
      <div className="ost-v-profile">
        <VoicePreview
          voice={activeVoice}
          playing={Boolean(activeVoice && playingVoiceId === activeVoice.voiceId)}
          previewing={editor.previewing}
          onPreview={() => void editor.playAudio(activeVoice)}
        />
        <div className="ost-v-form">
          <label>
            Name
            <input
              className="oui-field"
              aria-label="Speaking Profile name"
              value={draft.name}
              onChange={(event) => editor.setName(event.target.value)}
            />
          </label>
          {editor.speakingProviders.length > 1 ? (
            <div className="ost-v-form-label">
              Provider
              <Combobox
                options={providerOptions}
                value={draft.providerId}
                onChange={editor.selectProvider}
                placeholder="Select provider"
                allowCustom={false}
                size="compact"
              />
            </div>
          ) : null}
          <div className="ost-v-form-label">
            {editor.voiceField?.label ?? "Voice"}
            <RichVoicePicker
              voices={catalog.voices}
              value={editor.selectedVoiceId}
              disabled={!providerConnected}
              disabledLabel="Connect the provider first"
              loading={catalog.loading}
              search={catalog.search}
              onOpen={catalog.open}
              onSearchChange={catalog.setSearch}
              voiceType={catalog.voiceType}
              onVoiceTypeChange={catalog.setVoiceType}
              hasMore={catalog.hasMore}
              totalCount={catalog.totalCount}
              playingVoiceId={playingVoiceId}
              onPreview={editor.playAudio}
              onLoadMore={catalog.loadMore}
              onChange={editor.selectVoice}
            />
          </div>
          {editor.modelField ? (
            <div className="ost-v-form-label">
              {editor.modelField.label}
              <RichModelPicker
                options={editor.modelField.options ?? []}
                value={editor.currentModel}
                disabled={!providerConnected}
                onChange={editor.selectModel}
              />
            </div>
          ) : null}
        </div>
      </div>
      <div className="ost-v-fields">
        {editor.visibleTuningFields.map((field) => (
          <FieldRow key={field.key} field={field} value={draft.config[field.key]} onChange={(value) => editor.patchConfig(field.key, value)} />
        ))}
        <Row title="Most characters per update">
          <LimitInput label="Characters" limit="maxCharacters" value={draft.maxCharacters} onChange={(value) => editor.setLimit("maxCharacters", value)} />
        </Row>
        <Row title="Longest an update may speak">
          <LimitInput label="Duration in seconds" limit="maxDurationSeconds" unit="sec" value={draft.maxDurationSeconds} onChange={(value) => editor.setLimit("maxDurationSeconds", value)} />
        </Row>
        {editor.additionalFields.map((field) => (
          <FieldRow key={field.key} field={field} value={draft.config[field.key]} onChange={(value) => editor.patchConfig(field.key, value)} />
        ))}
      </div>
      <div className="ost-v-form-actions">
        {draft.id ? (
          <Button variant="ghost" className="ost-danger" onClick={editor.deleteProfile}>
            <Trash2 />Delete
          </Button>
        ) : null}
        <span className="ost-v-spacer" />
        <Button onClick={onClose} disabled={editor.saving}>Cancel</Button>
        <Button variant="primary" onClick={() => void save()} disabled={editor.saveDisabled}>
          {editor.saving ? "Saving…" : "Save profile"}
        </Button>
      </div>
      <ConfirmDialog
        isOpen={editor.deleteAsked}
        title={`Delete ${draft.name || "this profile"}?`}
        message="Agents using it stop speaking with it."
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => void confirmRemove()}
        onCancel={editor.cancelDeleteProfile}
      />
    </Block>
  );
}

function VoicePreview({ voice, playing, previewing, onPreview }: { voice: SpeakingVoice | null; playing: boolean; previewing: boolean; onPreview: () => void }) {
  const meta = voice ? voiceMeta(voice) : [];
  return (
    <div className="ost-v-voice">
      <span className="ost-v-voice-art">
        {voice ? (
          <VoiceIdentityIcon kind="voice" id={voice.voiceId} size="xl" />
        ) : (
          <span className="ost-v-voice-empty"><Headphones /></span>
        )}
        {voice ? (
          <button
            type="button"
            className="ost-v-voice-play"
            onClick={onPreview}
            disabled={previewing && !playing}
            aria-label={playing ? "Pause voice preview" : "Play voice preview"}
          >
            {playing ? <Pause fill="currentColor" /> : previewing ? <Loader2 className="ost-spin" /> : <Play fill="currentColor" />}
          </button>
        ) : null}
      </span>
      <span className="ost-v-voice-copy">
        <b>{voice?.name ?? "Choose a voice"}</b>
        {voice?.description ? <p>{voice.description}</p> : null}
        {meta.length > 0 ? <span className="ost-v-pills">{meta.map((item) => <MetaPill key={item}>{item}</MetaPill>)}</span> : null}
      </span>
    </div>
  );
}

function LimitInput({ label, limit, unit, value, onChange }: {
  label: string;
  limit: keyof typeof SPOKEN_LIMITS;
  unit?: string;
  value: number;
  onChange: (value: number) => void;
}) {
  const { min, max, step } = SPOKEN_LIMITS[limit];
  return (
    <span className="ost-v-num">
      <input
        className="oui-field"
        type="number"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(Math.max(min, Math.min(max, Number(event.target.value) || min)))}
      />
      {unit}
    </span>
  );
}

/** One provider-defined control: range slider, switch, or text / number input. */
function FieldRow({ field, value, onChange }: {
  field: SpeakingProviderField;
  value: SpeakingProfileConfig[string] | undefined;
  onChange: (value: string | number | boolean) => void;
}) {
  const current = value ?? field.defaultValue;
  if (field.type === "boolean") {
    return (
      <Row title={field.label} description={field.description}>
        <Toggle checked={Boolean(current)} onChange={onChange} label={field.label} />
      </Row>
    );
  }
  if (field.type === "range") {
    const number = Number(current);
    const decimals = field.step && field.step < 0.1 ? 2 : 1;
    return (
      <Row title={field.label} description={field.description}>
        <span className="ost-v-range">
          <input
            type="range"
            aria-label={field.label}
            value={number}
            min={field.min}
            max={field.max}
            step={field.step}
            onChange={(event) => onChange(Number(event.target.value))}
          />
          <output>{number.toFixed(decimals)}</output>
        </span>
      </Row>
    );
  }
  return (
    <Row title={field.label} description={field.description}>
      <input
        className="oui-field ost-v-input"
        type={field.type === "number" ? "number" : "text"}
        aria-label={field.label}
        value={String(current)}
        min={field.min}
        max={field.max}
        step={field.step}
        onChange={(event) => onChange(field.type === "number" ? Number(event.target.value) : event.target.value)}
      />
    </Row>
  );
}
