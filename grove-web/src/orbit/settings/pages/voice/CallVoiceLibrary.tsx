import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { agentModels, languageName, useVoicePreview, words } from "./callVoice";
import { Check, Pause, Play, Users, X } from "lucide-react";
import { listCallVoices, type CallLanguage, type CallVoice, type CallVoiceFilter, type CallVoiceModel } from "../../../../api/call";
import { Combobox } from "../../../../components/ui";
import { Button, DialogPanel, OrbitDialogLayer, SearchField, Segmented } from "../../../ui";

const GENDERS = [
  { value: "", label: "Any" },
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "neutral", label: "Neutral" },
] as const;

const AGES = [
  { value: "", label: "Any" },
  { value: "young", label: "Young" },
  { value: "middle_aged", label: "Middle" },
  { value: "old", label: "Old" },
] as const;

const USES = [
  ["conversational", "Conversational"],
  ["narrative_story", "Narration"],
  ["characters_animation", "Characters"],
  ["social_media", "Social media"],
  ["informative_educational", "Educational"],
  ["advertisement", "Advertisement"],
  ["entertainment_tv", "Entertainment"],
] as const;

type Source = CallVoiceFilter["source"];

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** The voice models ElevenLabs takes for a call in this language that the
 *  voice is verified on; null when it isn't verified in the language at all. */
function voiceModels(voice: CallVoice, language: string, models: CallVoiceModel[]): CallVoiceModel[] | null {
  const inLanguage = voice.verified.filter((item) => item.language === language);
  if (!inLanguage.length) return null;
  const allowed = agentModels(language);
  const ids = new Set(inLanguage.map((item) => item.model_id));
  return models.filter((model) => allowed.includes(model.model_id) && ids.has(model.model_id)).sort((a, b) => allowed.indexOf(a.model_id) - allowed.indexOf(b.model_id));
}

const shortModel = (name: string) => name.replace(/^Eleven\s+/i, "");

export function CallVoiceLibrary({ open, current, language, languages, models, onClose, onPick }: {
  open: boolean;
  current: CallVoice;
  /** The Agent's language: the library opens filtered to it. */
  language: string;
  languages: CallLanguage[];
  /** The voice models the account can use. */
  models: CallVoiceModel[];
  onClose: () => void;
  onPick: (voice: CallVoice) => void;
}) {
  // On the body: a settings group's entrance transform would otherwise
  // become the fixed layer's frame.
  return createPortal(
    <OrbitDialogLayer open={open} onClose={onClose} maxWidth="max-w-5xl" label="Voices">
      <DialogPanel className="ost-vl">
        <Library current={current} language={language} languages={languages} models={models} onClose={onClose} onPick={onPick} />
      </DialogPanel>
    </OrbitDialogLayer>,
    document.body,
  );
}

function Library({ current, language, languages, models, onClose, onPick }: Omit<Parameters<typeof CallVoiceLibrary>[0], "open">) {
  const [source, setSource] = useState<Source>("explore");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState({ language, gender: "", age: "", useCase: "" });
  const [voices, setVoices] = useState<CallVoice[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [tier, setTier] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const preview = useVoicePreview();
  const sentinel = useRef<HTMLDivElement>(null);
  const loadingMore = useRef(false);

  const query = useCallback((more?: string): CallVoiceFilter => ({
    source, search: search.trim(), language: filter.language, gender: filter.gender, age: filter.age, useCase: filter.useCase, next: more,
  }), [source, search, filter]);

  // A new search or filter starts the list over, a moment after typing stops.
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setFailed(null);
      listCallVoices(query(), controller.signal)
        .then((page) => { setVoices(page.voices); setTotal(page.total); setNext(page.next); setTier(page.tier); })
        .catch((cause) => { if (!controller.signal.aborted) { setVoices([]); setNext(null); setFailed((cause as { message?: string })?.message ?? "Couldn't load voices"); } })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);

  const loadMore = useCallback(() => {
    if (!next || loadingMore.current) return;
    loadingMore.current = true;
    listCallVoices(query(next))
      .then((page) => {
        setVoices((list) => [...list, ...page.voices.filter((voice) => !list.some((item) => item.voice_id === voice.voice_id))]);
        setNext(page.next);
      })
      .catch(() => setNext(null))
      .finally(() => { loadingMore.current = false; });
  }, [next, query]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) loadMore(); }, { rootMargin: "240px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore]);

  const languageOptions = [
    { id: "any", value: "", label: "Any language" },
    ...languages.map((item) => ({ id: item.code, value: item.code, label: languageName(item.code, item.name), description: item.code })),
  ];
  const setOne = (patch: Partial<typeof filter>) => setFilter((current) => ({ ...current, ...patch }));

  return (
    <div className="ost-vl-grid">
      <aside className="ost-vl-filters">
        <div className="ost-vl-flabel">Language</div>
        <Combobox options={languageOptions} value={filter.language} onChange={(value) => setOne({ language: value })} allowCustom={false} size="compact" searchable searchPlaceholder="Search languages" />
        <div className="ost-vl-flabel">Gender</div>
        <Segmented size="sm" block ariaLabel="Gender" value={filter.gender as (typeof GENDERS)[number]["value"]} options={GENDERS.map((g) => ({ value: g.value, label: g.label }))} onChange={(gender) => setOne({ gender })} />
        <div className="ost-vl-flabel">Age</div>
        <Segmented size="sm" block ariaLabel="Age" value={filter.age as (typeof AGES)[number]["value"]} options={AGES.map((a) => ({ value: a.value, label: a.label }))} onChange={(age) => setOne({ age })} />
        <div className="ost-vl-flabel">Use</div>
        <div className="ost-vl-chips">
          {USES.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`ost-vl-chip${filter.useCase === value ? " is-on" : ""}`}
              aria-pressed={filter.useCase === value}
              onClick={() => setOne({ useCase: filter.useCase === value ? "" : value })}
            >
              {label}
            </button>
          ))}
        </div>
      </aside>

      <section className="ost-vl-main">
        <header className="ost-vl-head">
          <Segmented ariaLabel="Voices" value={source} options={[{ value: "explore", label: "Explore" }, { value: "mine", label: "My voices" }]} onChange={setSource} />
          <SearchField className="ost-vl-search" value={search} onChange={setSearch} label="Search voices" autoFocus />
          <Button variant="ghost" iconOnly aria-label="Close" onClick={onClose}><X /></Button>
        </header>
        <div className="ost-vl-count">{loading ? " " : failed ? failed : `${total ?? voices.length} ${(total ?? voices.length) === 1 ? "voice" : "voices"}`}</div>
        <div className="ost-vl-list" role="listbox" aria-label="Voices">
          {loading && voices.length === 0
            ? Array.from({ length: 8 }, (_, index) => <div key={index} className="ost-vl-row is-skel"><span className="oui-skel" /></div>)
            : voices.map((voice) => {
              const selected = voice.voice_id === current.voice_id;
              const locked = voice.paid_only && tier === "free";
              const usable = voiceModels(voice, filter.language || voice.language, models);
              const pick = () => { if (!locked) onPick(voice); };
              return (
                <div
                  key={voice.voice_id}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={locked || undefined}
                  tabIndex={0}
                  className={`ost-vl-row${selected ? " is-sel" : ""}${locked ? " is-locked" : ""}`}
                  onClick={pick}
                  onKeyDown={(event) => { if (event.key === "Enter") pick(); }}
                >
                  <button
                    type="button"
                    className="ost-vc-play"
                    disabled={!voice.preview_url}
                    aria-label={preview.playing === voice.voice_id ? `Stop ${voice.name}` : `Play ${voice.name}`}
                    onClick={(event) => { event.stopPropagation(); preview.toggle(voice); }}
                  >
                    {preview.playing === voice.voice_id ? <Pause /> : <Play />}
                  </button>
                  <span className="ost-vl-copy">
                    <span className="ost-vl-name"><span className="ost-vl-nametext">{voice.name}</span>{locked && <span className="ost-vc-tag is-paid">Paid plan</span>}</span>
                    {voice.description && <span className="ost-vl-desc">{voice.description}</span>}
                  </span>
                  <span className="ost-vl-langcol">
                    <span className="ost-vl-lang">
                      {voice.language && <span className="ost-vl-langname">{languageName(voice.language)}</span>}
                      <span className="ost-vl-accent">{words(voice.accent || voice.locale)}</span>
                      {voice.languages.length > 1 && <span className="ost-vc-tag">+{voice.languages.length - 1}</span>}
                    </span>
                    {usable && (
                      <span className={`ost-vl-models${usable.length ? "" : " is-off"}`}>
                        {usable.length ? usable.map((model) => shortModel(model.name)).join(" · ") : "Not verified for calls"}
                      </span>
                    )}
                  </span>
                  <span className="ost-vl-use">{words(voice.use_case)}</span>
                  <span className="ost-vl-users">{voice.users != null && <><Users />{compact.format(voice.users)}</>}</span>
                  <span className="ost-vl-check">{selected && <Check />}</span>
                </div>
              );
            })}
          {!loading && voices.length === 0 && !failed && <div className="ost-vl-empty">No voice matches</div>}
          <div ref={sentinel} className="ost-vl-sentinel" />
        </div>
      </section>
    </div>
  );
}
