import { useState } from "react";
import { Shuffle, Sparkles } from "lucide-react";
import { BuddyAvatar } from "./BuddyAvatar";
import {
  BUDDY_AVATAR_ACCENTS, BUDDY_AVATAR_COLORS, BUDDY_AVATAR_EYES, BUDDY_AVATAR_FACES, BUDDY_AVATAR_GLASSES,
  BUDDY_AVATAR_HEADS, BUDDY_AVATAR_SHAPES, BUDDY_AVATAR_TEXTURES, buddyAvatarShapeStyle, buddyDrawingSource, type BuddyAvatarValue,
} from "./buddyAvatarConfig";

type Part = "shape" | "eyes" | "glasses" | "head" | "face" | "texture";
const PARTS: { id: Part; label: string; options: readonly string[] }[] = [
  { id: "shape", label: "Shape", options: BUDDY_AVATAR_SHAPES },
  { id: "eyes", label: "Eyes", options: BUDDY_AVATAR_EYES },
  { id: "glasses", label: "Glasses", options: BUDDY_AVATAR_GLASSES },
  { id: "head", label: "Head", options: BUDDY_AVATAR_HEADS },
  { id: "face", label: "Face", options: BUDDY_AVATAR_FACES },
  { id: "texture", label: "Texture", options: BUDDY_AVATAR_TEXTURES },
];
const DEFAULTS: Partial<Record<Part, string>> = { eyes: "oval", glasses: "none", head: "none", face: "none", texture: "glossy" };
const label = (value: string) => value[0].toUpperCase() + value.slice(1);
function withoutDrawing(value: BuddyAvatarValue): BuddyAvatarValue {
  const next = { ...value };
  delete next.image;
  delete next.eyes_at;
  return next;
}
const any = <T,>(options: readonly T[]) => options[Math.floor(Math.random() * options.length)];
/** Bare more often than not, so a surprise isn't always a costume. */
const maybe = <T extends string>(options: readonly T[]) => (Math.random() < 0.45 ? any(options.filter(option => option !== "none")) : "none") as T;

/** A part's options, each drawn on the Buddy itself so the choice is what you see. */
/** `preview` is off where the Buddy is already shown large above the picker. */
export function BuddyAvatarPicker({ value, onChange, preview = true, name, onRedesign }: { value: BuddyAvatarValue; onChange: (value: BuddyAvatarValue) => void; preview?: boolean;
  /** The Buddy's name, and a way to ask it to design its own look; both only once it exists. */
  name?: string; onRedesign?: () => void }) {
  const [part, setPart] = useState<Part>("shape");
  const current = PARTS.find(item => item.id === part)!;
  const chosen = (value as unknown as Record<string, string | undefined>)[part] ?? DEFAULTS[part];
  const drawn = !!value.image;
  // Picking a shape puts a drawn body away; the drawing stays a tile until then.
  const choose = (option: string) => {
    if (part !== "shape") return onChange({ ...value, [part]: option } as BuddyAvatarValue);
    onChange(withoutDrawing({ ...value, shape: option as BuddyAvatarValue["shape"] }));
  };
  const surprise = () => {
    onChange({ ...withoutDrawing(value), eye_color: undefined, shape: any(BUDDY_AVATAR_SHAPES), color: any(BUDDY_AVATAR_COLORS), eyes: any(BUDDY_AVATAR_EYES), glasses: maybe(BUDDY_AVATAR_GLASSES), head: maybe(BUDDY_AVATAR_HEADS), face: maybe(BUDDY_AVATAR_FACES), texture: any(BUDDY_AVATAR_TEXTURES), accent: any(BUDDY_AVATAR_ACCENTS) });
  };
  const worn = part === "glasses" || part === "head" || part === "face";
  return <fieldset className="buddy-avatar-picker"><legend>Avatar</legend>
    {preview && <span key={JSON.stringify(value)} className="buddy-avatar-preview"><BuddyAvatar id="preview" avatar={JSON.stringify(value)} size={72} /></span>}
    <div className="buddy-avatar-parts" role="tablist" aria-label="Avatar parts">{PARTS.map(item => <button type="button" role="tab" key={item.id} aria-selected={item.id === part} onClick={() => setPart(item.id)}>{item.label}</button>)}</div>
    <div className="buddy-avatar-grid" role="group" aria-label={current.label}>
      {part === "shape" && drawn && <button type="button" aria-label="Its own drawing" aria-pressed title="Drawn by the Buddy"><img className="buddy-avatar-drawing" src={buddyDrawingSource(value.image!)} alt="" /></button>}
      {current.options.map(option => <button type="button" key={option} aria-label={part === "shape" ? `${option} avatar` : `${label(option)} ${current.label.toLowerCase()}`} aria-pressed={chosen === option && !(part === "shape" && drawn)} title={label(option)} onClick={() => choose(option)}>
        {part === "shape"
          ? <span className="buddy-avatar-swatch" style={{ ...buddyAvatarShapeStyle(option as BuddyAvatarValue["shape"], value.color, value.texture), fontSize: 26 }} />
          : <BuddyAvatar id="preview" avatar={JSON.stringify({ ...value, [part]: option })} size={30} />}
      </button>)}
    </div>
    {part === "shape" || part === "texture"
      ? <div className="buddy-avatar-options" aria-label="Avatar color">{BUDDY_AVATAR_COLORS.map(color => <button type="button" key={color} aria-label={`${color} color`} aria-pressed={value.color === color} onClick={() => onChange({ ...value, color })}><span style={{ width: 16, height: 16, borderRadius: "50%", background: color }} /></button>)}</div>
      : worn && <div className="buddy-avatar-options" aria-label="Accessory color">{BUDDY_AVATAR_ACCENTS.map(accent => <button type="button" key={accent} aria-label={`${accent} accessories`} aria-pressed={(value.accent ?? BUDDY_AVATAR_ACCENTS[0]) === accent} onClick={() => onChange({ ...value, accent })}><span style={{ width: 16, height: 16, borderRadius: "50%", background: accent, boxShadow: "inset 0 0 0 1px color-mix(in oklab, currentColor 20%, transparent)" }} /></button>)}</div>}
    <div className="buddy-avatar-actions">
      <button type="button" onClick={surprise}><Shuffle size={13} aria-hidden="true" />Surprise me</button>
      {onRedesign && <button type="button" onClick={onRedesign} title={`Let ${name ?? "it"} design its own look`}><Sparkles size={13} aria-hidden="true" />Redesign</button>}
    </div>
  </fieldset>;
}
