import { useEffect, useRef, useState } from "react";
import { listSpeakingVoices } from "../../../../api";
import { getCallLanguages, type CallLanguage } from "../../../../api/call";
import { useCallSettings } from "../../../../hooks/useCallSettings";
import { RichVoicePicker } from "../../../../components/AI/components/SpeakingPickers";
import { Combobox } from "../../../../components/ui";
import { useProviderProfiles } from "../../../../components/AI/useAISettingsData";
import type { VoiceTypeFilter } from "../../../../components/AI/useSpeakingProfileEditor";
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
    <Group title="Call" anchorId="call">
      {error && <Notice tone="error">{error}</Notice>}
      <Row title="Call">
        <Toggle checked={settings.enabled} label="Call" onChange={(enabled) => void save({ ...settings, enabled })} />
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
              onChange={(providerId) => { if (providerId) void save({ ...settings, providerId, voiceId: "", voiceName: "" }); }}
            />
          </Row>
          <Row title="Voice" description={settings.voiceId ? undefined : "The service's default voice."}>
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
        emptyText={failed ? "Couldn't load languages from ElevenLabs" : "No language matches"}
      />
    </div>
  );
}

/** The provider's voices, searched and paged as the picker asks. */
function CallVoicePicker({ providerId, value, valueName, onChange }: {
  providerId: string;
  value: string;
  valueName: string;
  onChange: (voice: SpeakingVoice) => void;
}) {
  const [voices, setVoices] = useState<SpeakingVoice[]>([]);
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const [voiceType, setVoiceType] = useState<VoiceTypeFilter>("all");
  const [loading, setLoading] = useState(false);
  const [pageToken, setPageToken] = useState<string | undefined>();
  const [totalCount, setTotalCount] = useState<number | undefined>();
  const [playing, setPlaying] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!opened || !providerId) return;
    let live = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      listSpeakingVoices(providerId, { search: search.trim() || undefined, voiceType: voiceType === "all" ? undefined : voiceType, pageSize: 50 })
        .then((page) => {
          if (!live) return;
          setVoices(page.voices);
          setPageToken(page.nextPageToken);
          setTotalCount(page.totalCount);
        })
        .catch(() => { if (live) setVoices([]); })
        .finally(() => { if (live) setLoading(false); });
    }, 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [opened, providerId, search, voiceType]);

  const loadMore = () => {
    if (!pageToken || loading) return;
    setLoading(true);
    listSpeakingVoices(providerId, { search: search.trim() || undefined, voiceType: voiceType === "all" ? undefined : voiceType, nextPageToken: pageToken, pageSize: 50 })
      .then((page) => {
        setVoices((current) => [...current, ...page.voices.filter((voice) => !current.some((item) => item.voiceId === voice.voiceId))]);
        setPageToken(page.nextPageToken);
      })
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

  const shown = value && !voices.some((voice) => voice.voiceId === value)
    ? [{ voiceId: value, name: valueName || "Selected voice" } as SpeakingVoice, ...voices]
    : voices;

  return (
    <div className="ost-picker">
      <RichVoicePicker
        voices={shown}
        value={value}
        disabled={!providerId}
        loading={loading}
        search={search}
        onOpen={() => setOpened(true)}
        onSearchChange={setSearch}
        voiceType={voiceType}
        onVoiceTypeChange={setVoiceType}
        hasMore={!!pageToken}
        totalCount={totalCount}
        playingVoiceId={playing}
        onPreview={preview}
        onLoadMore={loadMore}
        onChange={onChange}
      />
    </div>
  );
}
