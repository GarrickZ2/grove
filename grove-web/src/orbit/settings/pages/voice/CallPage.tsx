import { useEffect, useRef, useState } from "react";
import { listSpeakingVoices } from "../../../../api";
import { getCallLanguages, type CallLanguage } from "../../../../api/call";
import { useCallSettings } from "../../../../hooks/useCallSettings";
import { Pause, Play } from "lucide-react";
import { Combobox } from "../../../../components/ui";
import { useProviderProfiles } from "../../../../components/AI/useAISettingsData";
import { voiceMeta } from "../../../../components/AI/useSpeakingProfileEditor";
import type { ProviderProfile, SpeakingVoice } from "../../../../components/AI/types";
import { Button, Group, Row, Toggle } from "../../../ui";
import { LoadingGroup, Notice, ProviderSelect } from "./VoiceControls";
import { openProviders } from "./voiceFormat";
import "./voice.css";

/** A language's name in the user's own language, else the name ElevenLabs gives. */
function languageLabel(language: CallLanguage): string {
  try {
    const names = new Intl.DisplayNames([navigator.language], { type: "language" });
    return names.of(language.code) ?? language.name;
  } catch {
    return language.name;
  }
}

const isElevenLabs = (provider: ProviderProfile) => provider.type.toLowerCase() === "elevenlabs";

export function CallPage() {
  const { providers, loading } = useProviderProfiles();
  const { settings, error, save } = useCallSettings();

  if (loading || (!settings && !error)) return <LoadingGroup label="Loading call settings" />;
  if (!settings) return <Notice tone="error" standalone>{error}</Notice>;
  const services = providers.filter(isElevenLabs);

  return (
    <Group anchorId="call">
      {error && <Notice tone="error">{error}</Notice>}
      <Row title="Calls">
        <Toggle checked={settings.enabled} label="Calls" onChange={(enabled) => void save({ ...settings, enabled })} />
      </Row>
      {settings.enabled && (services.length === 0 ? (
        <Row title="Voice service">
          <Button variant="primary" onClick={openProviders}>Connect ElevenLabs</Button>
        </Row>
      ) : (
        <>
          <Row title="Voice service">
            <ProviderSelect
              providers={services}
              value={settings.providerId}
              clearable={false}
              onChange={(providerId) => { if (providerId) void save({ ...settings, providerId, voiceId: "", voiceName: "" }); }}
            />
          </Row>
          <Row title="Voice">
            <CallVoicePicker
              key={settings.providerId}
              providerId={settings.providerId}
              value={settings.voiceId}
              valueName={settings.voiceName}
              onChange={(voice) => void save({ ...settings, voiceId: voice.voiceId, voiceName: voice.name })}
            />
          </Row>
          <Row title="Language">
            <CallLanguagePicker key={settings.providerId} value={settings.language} onChange={(language) => void save({ ...settings, language })} />
          </Row>
        </>
      ))}
    </Group>
  );
}

/** "Auto" plus every language the call's voice model speaks. */
function CallLanguagePicker({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const [languages, setLanguages] = useState<CallLanguage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState("");
  useEffect(() => {
    let live = true;
    getCallLanguages()
      .then((list) => { if (live) setLanguages(list); })
      .catch(() => { if (live) { setLanguages([]); setFailed(true); } });
    return () => { live = false; };
  }, []);
  const query = search.trim().toLowerCase();
  const options = [
    { id: "auto", value: "", label: "Auto" },
    ...(languages ?? [])
      .map((language) => ({ id: language.code, value: language.code, label: languageLabel(language), description: language.name }))
      .filter((option) => !query || `${option.label} ${option.description} ${option.value}`.toLowerCase().includes(query)),
  ];
  if (value && !options.some((option) => option.value === value)) options.push({ id: value, value, label: languageLabel({ code: value, name: value }), description: "" });
  return (
    <div className="ost-picker">
      <Combobox
        options={options}
        value={value}
        onChange={onChange}
        allowCustom={false}
        size="compact"
        searchable
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search languages"
        loading={languages === null}
        notice={failed ? "Couldn't load languages from ElevenLabs" : undefined}
        emptyText="No language matches"
      />
    </div>
  );
}

/** The provider's voices in the same dropdown as the page's other settings,
 *  searched and paged as it scrolls; the round button plays a voice's sample. */
function CallVoicePicker({ providerId, value, valueName, onChange }: {
  providerId: string;
  value: string;
  valueName: string;
  onChange: (voice: { voiceId: string; name: string }) => void;
}) {
  const [voices, setVoices] = useState<SpeakingVoice[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [pageToken, setPageToken] = useState<string | undefined>();
  const [playing, setPlaying] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!providerId) return;
    let live = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      listSpeakingVoices(providerId, { search: search.trim() || undefined, pageSize: 50 })
        .then((page) => {
          if (!live) return;
          setVoices(page.voices);
          setPageToken(page.nextPageToken);
          setFailed(false);
        })
        .catch(() => { if (live) { setVoices([]); setFailed(true); } })
        .finally(() => { if (live) setLoading(false); });
    }, 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [providerId, search]);

  const loadMore = () => {
    if (!pageToken || loading) return;
    setLoading(true);
    listSpeakingVoices(providerId, { search: search.trim() || undefined, nextPageToken: pageToken, pageSize: 50 })
      .then((page) => {
        setVoices((current) => [...current, ...page.voices.filter((voice) => !current.some((item) => item.voiceId === voice.voiceId))]);
        setPageToken(page.nextPageToken);
      })
      .catch(() => setPageToken(undefined))
      .finally(() => setLoading(false));
  };

  const preview = (voice: SpeakingVoice) => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (playing === voice.voiceId || !voice.previewUrl) { setPlaying(null); return; }
    const audio = new Audio(voice.previewUrl);
    audioRef.current = audio;
    setPlaying(voice.voiceId);
    audio.onended = () => setPlaying(null);
    audio.onerror = () => setPlaying(null);
    void audio.play().catch(() => setPlaying(null));
  };
  useEffect(() => () => audioRef.current?.pause(), []);

  const options = [
    ...(search.trim() ? [] : [{ id: "default", value: "", label: "Default" }]),
    ...voices.map((voice) => ({
      id: voice.voiceId,
      value: voice.voiceId,
      label: voice.name,
      description: voiceMeta(voice).join(" · ") || undefined,
      icon: voice.previewUrl ? (
        <span
          role="button"
          tabIndex={-1}
          className="ost-voice-play"
          aria-label={playing === voice.voiceId ? `Stop ${voice.name}` : `Play ${voice.name}`}
          onClick={(event) => { event.stopPropagation(); preview(voice); }}
        >
          {playing === voice.voiceId ? <Pause /> : <Play />}
        </span>
      ) : <span className="ost-voice-play is-empty" aria-hidden="true" />,
    })),
  ];
  if (value && !voices.some((voice) => voice.voiceId === value)) {
    options.push({ id: value, value, label: valueName || "Selected voice", description: undefined, icon: undefined });
  }

  return (
    <div className="ost-picker">
      <Combobox
        options={options}
        value={value}
        onChange={(voiceId) => onChange({ voiceId, name: voices.find((voice) => voice.voiceId === voiceId)?.name ?? (voiceId === value ? valueName : "") })}
        placeholder="Default"
        allowCustom={false}
        size="compact"
        searchable
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search voices"
        loading={loading}
        hasMore={!!pageToken}
        onLoadMore={loadMore}
        disabled={!providerId}
        notice={failed ? "Couldn't load voices from ElevenLabs" : undefined}
        emptyText="No voice matches"
      />
    </div>
  );
}
