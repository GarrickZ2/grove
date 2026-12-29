import { useEffect, useState } from "react";
import { ChevronRight, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { getCallSettings } from "../../../../api/call";
import { Combobox } from "../../../../components/ui";
import { ConfirmDialog } from "../../../../components/Dialogs/ConfirmDialog";

import { useAudioSettings, useProviderModels, useProviderProfiles, useSpeakingProfiles } from "../../../../components/AI/useAISettingsData";
import {
  CUSTOM_BASE_URL_TYPE,
  providerStatusLabel,
  providerTypeOptions,
  useProviderEditor,
  type ProviderEditor,
} from "../../../../components/AI/useProviderEditor";
import { modelsFor, speechLabels } from "../../../../components/AI/modelCheck";
import type { ProviderModel, ProviderProfile } from "../../../../components/AI/types";
import { Block, Button, Group, Lead, Row } from "../../../ui";
import { LoadingGroup, Notice, ProviderLogo } from "./VoiceControls";
import { useVoiceModels, type VoiceModel } from "./useVoiceModels";
import "./voice.css";

/** Which voice features run on each provider, named as their settings pages. */
function useProviderUses(): Map<string, string[]> {
  const audio = useAudioSettings(null);
  const speaking = useSpeakingProfiles();
  const [callProvider, setCallProvider] = useState("");
  useEffect(() => {
    let live = true;
    getCallSettings().then((settings) => { if (live) setCallProvider(settings.providerId); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const uses = new Map<string, string[]>();
  const add = (id: string, use: string) => {
    if (!id) return;
    const list = uses.get(id) ?? [];
    if (!list.includes(use)) list.push(use);
    uses.set(id, list);
  };
  if (audio.settings.enabled) {
    add(audio.settings.transcribeProvider, "Voice input");
    if (audio.settings.reviseEnabled) add(audio.settings.reviseProvider, "Revision");
  }
  add(callProvider, "Call");
  for (const profile of speaking.profiles) add(profile.providerId, "Agent voice");
  return uses;
}

export function AIProvidersPage() {
  const profiles = useProviderProfiles();
  const { models } = useProviderModels();
  const voices = useVoiceModels(profiles.providers);
  const uses = useProviderUses();
  const editor = useProviderEditor({
    providers: profiles.providers,
    onCreate: profiles.create,
    onUpdate: profiles.update,
    onDelete: profiles.remove,
    onVerify: profiles.verify,
  });
  if (profiles.loading) return <LoadingGroup label="Loading AI providers" />;
  const empty = !profiles.loadError && !editor.isCreating && profiles.providers.length === 0;

  return (
    <Group
      title="Provider profiles"
      anchorId="profiles"
      actions={(
        empty ? undefined : (
          <Button onClick={editor.startCreate} disabled={Boolean(editor.editingId)}>
            <Plus />New provider
          </Button>
        )
      )}
    >
      {profiles.loadError ? (
        <Notice action={<Button onClick={() => void profiles.retry()}>Retry</Button>}>
          Existing provider profiles could not be loaded. Current data has not been replaced.
        </Notice>
      ) : null}
      {editor.operationError ? <Notice>{editor.operationError}</Notice> : null}
      {empty ? (
        <Row
          leading={<Lead><KeyRound /></Lead>}
          title="No provider profiles yet"
          description="Connect Grove with OpenAI, Groq, ElevenLabs, Soniox, or any OpenAI-compatible API."
        >
          <Button variant="primary" onClick={editor.startCreate}>Create profile</Button>
        </Row>
      ) : editor.rows.map((provider) => (
        <ProviderRow
          key={provider.id}
          provider={provider}
          models={models.filter((model) => model.providerId === provider.id)}
          voices={provider.status === "verified" ? voices.filter((model) => model.providerId === provider.id) : []}
          uses={uses.get(provider.id) ?? []}
          editor={editor}
        />
      ))}
      <ConfirmDialog
        isOpen={Boolean(editor.pendingRemoveId)}
        title={`Delete ${profiles.providers.find((provider) => provider.id === editor.pendingRemoveId)?.name || "provider"}?`}
        message={(uses.get(editor.pendingRemoveId ?? "") ?? []).length ? `Used by ${(uses.get(editor.pendingRemoveId ?? "") ?? []).join(", ")}.` : "Its API key is removed from Grove."}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => void editor.confirmRemove()}
        onCancel={editor.cancelRemove}
      />
    </Group>
  );
}

/** What Grove can use of a provider: its models, by what they are for. */
function ProviderModels({ models, voices }: { models: ProviderModel[]; voices: VoiceModel[] }) {
  const speech = modelsFor(models, "speech");
  const text = modelsFor(models, "text");
  return (
    <div className="ost-v-scroll ost-v-models">
      {speech.map((model) => (
        <Row key={`speech-${model.id}`} title={model.id} mono description={model.state === "fails" ? model.check?.speechError : model.info?.retires ? `Shuts down ${model.info.retires}` : undefined}>
          <span className="ost-v-badge">Speech to text</span>
          {model.state === "works"
            ? speechLabels(model.check).map((label) => <span key={label} className="ost-v-badge is-accent">{label}</span>)
            : <span className="ost-v-badge is-warn">{model.state === "fails" ? "Failed" : "Not tested"}</span>}
        </Row>
      ))}
      {voices.map((model) => (
        <Row key={`voice-${model.id}`} title={model.id} mono>
          <span className="ost-v-badge">Text to speech</span>
        </Row>
      ))}
      {text.map((model) => (
        <Row key={`text-${model.id}`} title={model.id} mono description={model.state === "fails" ? model.check?.textError : model.info?.retires ? `Shuts down ${model.info.retires}` : undefined}>
          <span className="ost-v-badge">Text</span>
          {model.state === "fails" && <span className="ost-v-badge is-warn">Failed</span>}
        </Row>
      ))}
    </div>
  );
}

function ProviderRow({ provider, models, voices, uses, editor }: { provider: ProviderProfile; models: ProviderModel[]; voices: VoiceModel[]; uses: string[]; editor: ProviderEditor }) {
  const [listed, setListed] = useState(false);
  const count = new Set([...modelsFor(models, "speech"), ...modelsFor(models, "text"), ...voices].map((model) => model.id)).size;
  const editing = editor.editingId === provider.id;
  const current = editing && editor.editingDraft ? editor.editingDraft : provider;
  const verifying = editor.verifyingId === provider.id;
  const verificationError = editor.verificationError?.providerId === provider.id ? editor.verificationError.message : null;

  return (
    <>
      <Row
        leading={<Lead><ProviderLogo type={current.type} /></Lead>}
        title={<span className="ost-truncate">{provider.name || current.type}</span>}
        description={[current.type, uses.length ? `Used by ${uses.join(", ")}` : ""].filter(Boolean).join(" · ")}
      >
        <span className={`oui-status ost-v-status is-${current.status}`}><i />{verifying ? "Testing…" : providerStatusLabel(current.status)}</span>
        {!editing && count > 0 ? (
          <Button variant="ghost" className="ost-v-models-toggle" aria-expanded={listed} onClick={() => setListed(!listed)}>
            {count === 1 ? "1 model" : `${count} models`}<ChevronRight />
          </Button>
        ) : null}
        {!editing ? (
          <Button
            variant="ghost"
            iconOnly
            title="Test"
            aria-label={`Test ${provider.name || current.type}`}
            disabled={verifying}
            onClick={() => void editor.verify(provider.id)}
          >
            <RefreshCw className={verifying ? "ost-spin" : undefined} />
          </Button>
        ) : null}
        {!editing ? (
          <Button
            variant="ghost"
            iconOnly
            title="Edit provider"
            aria-label={`Edit ${provider.name || current.type}`}
            disabled={Boolean(editor.editingId)}
            onClick={() => editor.startEdit(provider)}
          >
            <Pencil />
          </Button>
        ) : null}
      </Row>
      {verificationError ? <Notice>{verificationError}</Notice> : null}
      {listed && !editing && count > 0 ? <ProviderModels models={models} voices={voices} /> : null}
      {editing ? <ProviderForm provider={current} editor={editor} /> : null}
    </>
  );
}

function ProviderForm({ provider, editor }: { provider: ProviderProfile; editor: ProviderEditor }) {
  const { changeField, isCreating, saving } = editor;
  return (
    <Block>
      <div className="ost-v-form">
        <label>
          Name
          <input
            className="oui-field"
            value={provider.name}
            placeholder={`${provider.type} Provider`}
            onChange={(event) => changeField("name", event.target.value)}
          />
        </label>
        <div className="ost-v-form-label">
          Provider type
          <Combobox
            options={providerTypeOptions.map((option) => ({ ...option, icon: <span className="ost-v-optlogo"><ProviderLogo type={option.value} /></span> }))}
            value={provider.type}
            onChange={(value) => changeField("type", value)}
            allowCustom={false}
            size="compact"
            triggerClassName="ost-v-select"
          />
        </div>
        <label className={provider.type === CUSTOM_BASE_URL_TYPE ? undefined : "is-wide"}>
          API key
          <input
            className="oui-field"
            type="password"
            autoComplete="off"
            value={provider.apiKey}
            placeholder={isCreating ? "Paste an API key" : "Leave empty to keep the current key"}
            onChange={(event) => changeField("apiKey", event.target.value)}
          />
        </label>
        {provider.type === CUSTOM_BASE_URL_TYPE ? (
          <label>
            Base URL
            <input className="oui-field oui-mono" value={provider.baseUrl} onChange={(event) => changeField("baseUrl", event.target.value)} />
          </label>
        ) : null}
      </div>
      <div className="ost-v-form-actions">
        {!isCreating ? (
          <Button variant="ghost" className="ost-danger" onClick={() => void editor.remove(provider.id)}>
            <Trash2 />Delete
          </Button>
        ) : null}
        <span className="ost-v-spacer" />
        <Button onClick={editor.cancel} disabled={saving}>Cancel</Button>
        <Button variant="primary" onClick={() => void editor.save()} disabled={saving}>{saving ? "Saving…" : "Save provider"}</Button>
      </div>
    </Block>
  );
}
