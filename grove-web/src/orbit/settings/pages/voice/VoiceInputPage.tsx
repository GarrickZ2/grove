import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronRight, Mic, Plus, Trash2, X } from "lucide-react";
import { useProject } from "../../../../context";
import { useAudioSettings, useProviderModels, useProviderProfiles, type ProviderModelsState } from "../../../../components/AI/useAISettingsData";
import { AUDIO_LIMITS, useAudioSettingsEditor, type AudioSettingsEditor } from "../../../../components/AI/useAudioSettingsEditor";
import { streamingLabel, streamsWith } from "../../../../components/AI/modelCheck";
import { invokeDesktop, useDesktopDictationStatus } from "../../../../components/AI/desktopDictation";
import type { AudioSettings, ProviderProfile } from "../../../../components/AI/types";
import { Block, Button, Group, Row, SearchField, Segmented, Toggle } from "../../../ui";
import { LanguageChips, LoadingGroup, NumberInput, SpeechTags, TriggerRecorder } from "./VoiceControls";
import { ModelPicker } from "./ModelPicker";
import { useModelChoice } from "./useModelChoice";
import { useVoiceInputTest, waveformHeights } from "./useVoiceInputTest";
import { openProviders } from "./voiceFormat";
import "./voice.css";

const WAVE_BARS = 32;

export function VoiceInputPage() {
  const { selectedProject } = useProject();
  const projectId = selectedProject?.id ?? null;
  const { providers, loading: providersLoading } = useProviderProfiles();
  const models = useProviderModels();
  const audio = useAudioSettings(projectId);
  if (providersLoading || models.loading || audio.loading) return <LoadingGroup label="Loading voice input settings" />;
  return (
    <VoiceInputSettings
      settings={audio.settings}
      providers={providers}
      models={models}
      onSave={audio.save}
      projectId={projectId}
    />
  );
}

function VoiceInputSettings({ settings, providers, models: { models, test }, onSave, projectId }: {
  settings: AudioSettings;
  providers: ProviderProfile[];
  models: ProviderModelsState;
  onSave: (next: AudioSettings) => void;
  projectId: string | null;
}) {
  const editor = useAudioSettingsEditor(settings, onSave);
  const { audio, patchAudio, patchAudioFields, toggleTranscription, toggleRevision, prompt } = editor;
  const on = audio.enabled;
  const speech = useModelChoice({
    use: "speech",
    models,
    onTest: test,
    onChange: (transcribeProvider, transcribeModel) => patchAudioFields({ transcribeProvider, transcribeModel }),
  });
  const revision = useModelChoice({
    use: "text",
    models,
    onTest: test,
    onChange: (reviseProvider, reviseModel) => patchAudioFields({ reviseProvider, reviseModel }),
  });
  const speechProvider = audio.transcribeModel ? providers.find((provider) => provider.id === audio.transcribeProvider) : undefined;
  const speechModel = models.find((model) => model.providerId === audio.transcribeProvider && model.id === audio.transcribeModel);
  const check = speechModel?.check ?? null;
  const live = speechProvider ? streamsWith(speechProvider.type, check, audio.transcribeMode) : false;
  // ElevenLabs and Soniox run a model under another name per mode.
  const runs = (live ? check?.streaming?.model : check?.oneShot) ?? "";

  return (
    <>
      <Group title="Recognition" anchorId="recognition">
        <Row title="Voice input" description="Speech becomes text in the focused field.">
          <Toggle checked={on} onChange={toggleTranscription} label="Voice input" />
        </Row>
        {on ? (
          <>
            <Row
              title={<>Speech model<SpeechTags model={speechModel} /></>}
              description={speechProvider ? [speechProvider.name, runs === audio.transcribeModel ? "" : runs].filter(Boolean).join(" · ") : undefined}
            >
              {providers.length ? (
                <ModelPicker
                  providers={providers}
                  rows={speech.rows}
                  providerId={audio.transcribeProvider}
                  model={audio.transcribeModel}
                  onChange={speech.choose}
                  disabled={Boolean(speech.testing)}
                  typed
                  clearable
                />
              ) : (
                <Button onClick={openProviders}><Plus />Add provider</Button>
              )}
            </Row>
            {speech.notice}
            {speech.testing ? (
              <Row title={speech.testing.model}><span className="oui-status">Testing…</span></Row>
            ) : speechProvider && !(check?.streaming || check?.oneShot) ? (
              <Row title="Model not tested">
                <Button onClick={() => speech.choose(audio.transcribeProvider, audio.transcribeModel)}>Test</Button>
              </Row>
            ) : null}
            {check?.streaming && check.oneShot ? (
              <Row title="Transcription">
                <Segmented
                  ariaLabel="Transcription"
                  value={audio.transcribeMode}
                  options={[
                    { value: "streaming", label: streamingLabel(check) },
                    { value: "one_shot", label: "One-shot" },
                  ]}
                  onChange={(value) => patchAudio("transcribeMode", value)}
                />
              </Row>
            ) : null}
            <LanguageChips
              value={audio.preferredLanguages}
              onToggle={editor.togglePreferredLanguage}
              onAdd={editor.addCustomLanguage}
            />
            {speechProvider ? <TryIt audio={audio} live={live} projectId={projectId} /> : null}
          </>
        ) : null}
      </Group>

      {on ? (
        <>
          <ShortcutsGroup editor={editor} />
          <VocabularyGroup editor={editor} />

          <Group title="Revision" anchorId="revision">
            <Row title="Revise transcript" description="Clean up filler words and repetitions.">
              <Toggle checked={audio.reviseEnabled} onChange={toggleRevision} label="Revise transcript" />
            </Row>
            {audio.reviseEnabled ? (
              <>
                <Row title="Language model" description={audio.reviseModel ? providers.find((provider) => provider.id === audio.reviseProvider)?.name : undefined}>
                  <ModelPicker
                    providers={providers}
                    rows={revision.rows}
                    providerId={audio.reviseProvider}
                    model={audio.reviseModel}
                    onChange={revision.choose}
                    disabled={Boolean(revision.testing)}
                    typed
                    clearable
                  />
                </Row>
                {revision.notice}
                {revision.testing ? <Row title={revision.testing.model}><span className="oui-status">Testing…</span></Row> : null}
                <Block>
                  <span className="oui-row-title">Instruction</span>
                  <textarea
                    className="oui-field ost-v-textarea"
                    aria-label="Revision instruction"
                    value={prompt.draft}
                    onChange={(event) => prompt.setDraft(event.target.value)}
                    onBlur={prompt.commit}
                    placeholder="e.g. Keep code identifiers as written. Use British spelling."
                  />
                </Block>
                <AvoidedWords editor={editor} />
              </>
            ) : null}
          </Group>

        </>
      ) : null}
    </>
  );
}

function ShortcutsGroup({ editor }: { editor: AudioSettingsEditor }) {
  const { audio, recordingTarget, toggleRecordingTarget, clearShortcut, durations } = editor;
  const [advanced, setAdvanced] = useState(false);
  return (
    <Group title="Shortcuts" anchorId="shortcuts">
      <Row title="Push to talk" description="Hold while speaking, release to finish.">
        <TriggerRecorder
          target="ptt"
          label="push-to-talk key"
          value={audio.pushToTalkKey}
          recording={recordingTarget === "ptt"}
          onToggleRecording={() => toggleRecordingTarget("ptt")}
          onClear={() => clearShortcut("ptt")}
        />
      </Row>
      <Row title="Toggle recording" description="Press once to start, again to stop.">
        <TriggerRecorder
          target="toggle"
          label="toggle recording shortcut"
          value={audio.toggleShortcut}
          recording={recordingTarget === "toggle"}
          onToggleRecording={() => toggleRecordingTarget("toggle")}
          onClear={() => clearShortcut("toggle")}
        />
      </Row>
      <DictationRows editor={editor} />
      <button
        type="button"
        className="oui-row oui-row-link ost-v-more"
        aria-expanded={advanced}
        onClick={() => setAdvanced((open) => !open)}
      >
        <span className="oui-row-copy"><span className="oui-row-title">Advanced</span></span>
        <ChevronRight className="oui-i oui-chev" aria-hidden="true" />
      </button>
      {advanced ? (
        <>
          <Row title="Hold before recording">
            <NumberInput
              label="Push-to-talk delay in milliseconds"
              unit="ms"
              {...AUDIO_LIMITS.pttActivationDelayMs}
              value={durations.pttActivationDelayMs.draft}
              onChange={durations.pttActivationDelayMs.setDraft}
              onCommit={durations.pttActivationDelayMs.commit}
            />
          </Row>
          <Row title="Ignore recordings shorter than">
            <NumberInput
              label="Minimum recording length in seconds"
              unit="sec"
              {...AUDIO_LIMITS.minDuration}
              value={durations.minDuration.draft}
              onChange={durations.minDuration.setDraft}
              onCommit={durations.minDuration.commit}
            />
          </Row>
          <Row title="Stop recording after">
            <NumberInput
              label="Maximum recording length in seconds"
              unit="sec"
              {...AUDIO_LIMITS.maxDuration}
              value={durations.maxDuration.draft}
              onChange={durations.maxDuration.setDraft}
              onCommit={durations.maxDuration.commit}
            />
          </Row>
        </>
      ) : null}
    </Group>
  );
}

function TryIt({ audio, live, projectId }: { audio: AudioSettings; live: boolean; projectId: string | null }) {
  const test = useVoiceInputTest({
    projectId,
    live,
    minDuration: audio.minDuration,
    maxDuration: audio.maxDuration,
  });
  const ready = audio.enabled && Boolean(audio.transcribeProvider);
  const listening = test.phase === "listening";
  const heights = waveformHeights(test.frequencyData, WAVE_BARS);
  const holdKey = (event: ReactKeyboardEvent, down: boolean) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (down && !event.repeat) test.start();
    if (!down) void test.stop();
  };

  let transcript;
  if (!ready) {
    transcript = <p className="ost-v-hint">Choose a speech provider to try it.</p>;
  } else if (listening) {
    transcript = <p><span className="ost-v-raw">{test.liveText || "Listening…"}</span><span className="ost-v-caret" /></p>;
  } else if (test.phase === "processing") {
    transcript = <p className="ost-v-hint">Transcribing…</p>;
  } else if (test.error) {
    transcript = <p role="alert" className="ost-error">{test.error}</p>;
  } else if (test.result) {
    transcript = test.result.revised ? (
      <p>
        <span className="ost-v-raw"><s>{test.result.raw}</s></span>
        <span className="ost-v-clean">{test.result.revised}</span>
      </p>
    ) : (
      <p><span className="ost-v-clean">{test.result.raw || "Nothing was recognized."}</span></p>
    );
  } else {
    transcript = (
      <p className="ost-v-hint">
        {test.notice ?? "Hold the button and say something."}
      </p>
    );
  }

  return (
    <Block>
      <div className="ost-v-try">
        <button
          type="button"
          className={`ost-v-mic${listening ? " is-on" : ""}`}
          aria-label="Hold to talk"
          aria-pressed={listening}
          disabled={!ready || test.phase === "processing"}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            test.start();
          }}
          onPointerUp={() => void test.stop()}
          onPointerCancel={() => void test.stop()}
          onKeyDown={(event) => holdKey(event, true)}
          onKeyUp={(event) => holdKey(event, false)}
        >
          <Mic />
        </button>
        <div style={{ minWidth: 0 }}>
          <div className={`ost-v-wave${listening ? " is-on" : ""}`} aria-hidden="true">
            {heights.map((height, index) => <i key={index} style={{ height }} />)}
          </div>
          <div className="ost-v-transcript" aria-live="polite">{transcript}</div>
        </div>
      </div>
    </Block>
  );
}

/** Dictating into other apps, and the Mac's sound meanwhile. Only the Mac app can. */
function DictationRows({ editor: { audio, patchAudio } }: { editor: AudioSettingsEditor }) {
  const desktop = useDesktopDictationStatus();
  if (!desktop) return null;
  return (
    <>
      <Row title="Global dictation">
        <Toggle checked={audio.globalDictation} onChange={() => patchAudio("globalDictation", !audio.globalDictation)} label="Global dictation" />
      </Row>
      {audio.globalDictation ? (
        <Row title="Accessibility permission">
          {desktop.trusted
            ? <span className="oui-status ost-v-status is-verified"><i />Granted</span>
            : <Button onClick={() => void invokeDesktop("dictation_request_permission")}>Grant access</Button>}
        </Row>
      ) : null}
      <Row title="Mute other audio while recording" description={desktop.canMute ? undefined : "Unavailable on the current sound output"}>
        <Toggle
          checked={audio.muteWhileRecording}
          onChange={() => patchAudio("muteWhileRecording", !audio.muteWhileRecording)}
          label="Mute other audio while recording"
          disabled={!desktop.canMute && !audio.muteWhileRecording}
        />
      </Row>
    </>
  );
}

const SCOPES = [
  { value: "global" as const, label: "Global" },
  { value: "project" as const, label: "Project" },
];

const onEnter = (add: () => void) => (event: ReactKeyboardEvent<HTMLInputElement>) => {
  if (event.key === "Enter" && !event.nativeEvent.isComposing) add();
};

function Chip({ children, onRemove }: { children: string; onRemove: () => void }) {
  return (
    <span className="ost-v-chip">
      {children}
      <button type="button" aria-label={`Remove ${children}`} onClick={onRemove}><X /></button>
    </span>
  );
}

function AvoidedWords({ editor: { avoid } }: { editor: AudioSettingsEditor }) {
  return (
    <Block>
      <div className="ost-v-blockhead">
        <span className="oui-row-title ost-v-spacer">Words to avoid</span>
        <Segmented ariaLabel="Words to avoid scope" value={avoid.scope} options={SCOPES} onChange={avoid.setScope} />
      </div>
      {avoid.words.length ? (
        <div className="ost-v-chips">
          {avoid.words.map((word) => <Chip key={word} onRemove={() => avoid.remove(word)}>{word}</Chip>)}
        </div>
      ) : null}
      <div className="ost-v-avoid">
        <input
          className="oui-field"
          type="text"
          aria-label="Word to avoid"
          placeholder="Word"
          value={avoid.draft}
          onChange={(event) => avoid.setDraft(event.target.value)}
          onKeyDown={onEnter(avoid.add)}
        />
        <Button onClick={avoid.add} disabled={!avoid.canAdd}>Add</Button>
      </div>
    </Block>
  );
}

function VocabularyGroup({ editor: { vocabulary } }: { editor: AudioSettingsEditor }) {
  const submit = onEnter(vocabulary.add);
  return (
    <Group title="Vocabulary" anchorId="vocabulary">
      <Block>
        <div className="ost-v-toolbar">
          <Segmented ariaLabel="Vocabulary scope" value={vocabulary.scope} options={SCOPES} onChange={vocabulary.setScope} />
          <SearchField className="ost-search" label="Search vocabulary" value={vocabulary.query} onChange={vocabulary.setQuery} />
        </div>
      </Block>
      <div className="ost-v-terms is-add">
        <input
          className="oui-field"
          type="text"
          aria-label="Term"
          placeholder="Term"
          value={vocabulary.draftTerm}
          onChange={(event) => vocabulary.setDraftTerm(event.target.value)}
          onKeyDown={submit}
        />
        <input
          className="oui-field"
          type="text"
          aria-label="Heard as (optional)"
          placeholder="Heard as (optional)"
          value={vocabulary.draftHeard}
          onChange={(event) => vocabulary.setDraftHeard(event.target.value)}
          onKeyDown={submit}
        />
        <Button onClick={vocabulary.add} disabled={!vocabulary.canAdd}>Add</Button>
      </div>
      {vocabulary.terms.length ? (
        <ul className="ost-v-scroll ost-v-termlist">
          {vocabulary.terms.map(({ term, heard }) => (
            <li key={term} className="ost-v-terms">
              <span className="oui-row-title">{term}</span>
              <span className="ost-v-chips">
                {heard.map((form) => <Chip key={form} onRemove={() => vocabulary.removeHeard(term, form)}>{form}</Chip>)}
              </span>
              <Button variant="ghost" iconOnly className="ost-danger" aria-label={`Delete ${term}`} onClick={() => vocabulary.remove(term)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <Row title={vocabulary.query ? "No matching terms" : `No ${vocabulary.scope} terms`} />
      )}
    </Group>
  );
}
