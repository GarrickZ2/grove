import type { ReactNode } from "react";
import type { BuddyAvatarFace, BuddyAvatarGlasses, BuddyAvatarHead, BuddyEyesAt } from "./buddyAvatarConfig";

/*
 * Accessories drawn over a Buddy, in the body's own 100×100 box (hats rise
 * above it, so the drawing reaches past its edges). Grove's eyes sit near
 * (46.5, 43) and (67.5, 43): the avatar glances a little to its right.
 * Every part is one color, the avatar's accent.
 */

const L = 46.5, R = 67.5, Y = 43;

const GLASSES: Record<Exclude<BuddyAvatarGlasses, "none">, (c: string) => ReactNode> = {
  round: c => <g fill="none" stroke={c} strokeWidth="3.2"><circle cx={L} cy={Y} r="9.5" /><circle cx={R} cy={Y} r="9.5" /><path d={`M${L + 9.5} ${Y - 1}q${(R - L - 19) / 2} -3 ${R - L - 19} 0M${L - 9.5} ${Y - 2}l-12 -4M${R + 9.5} ${Y - 2}l12 -4`} /></g>,
  square: c => <g fill="none" stroke={c} strokeWidth="3.2"><rect x={L - 10} y={Y - 8} width="19" height="16" rx="3.5" /><rect x={R - 9} y={Y - 8} width="19" height="16" rx="3.5" /><path d={`M${L + 9} ${Y - 2}h${R - L - 18}M${L - 10} ${Y - 3}l-11 -3M${R + 10} ${Y - 3}l11 -3`} /></g>,
  shades: c => <g fill={c} stroke={c} strokeWidth="2" strokeLinejoin="round"><path d={`M${L - 12} ${Y - 7}h23l-2.5 11a4 4 0 0 1-4 3h-10a4 4 0 0 1-4-3z`} /><path d={`M${R - 11} ${Y - 7}h23l-2.5 11a4 4 0 0 1-4 3h-10a4 4 0 0 1-4-3z`} /><path d={`M${L + 11} ${Y - 5}h${R - L - 22}`} /></g>,
  lennon: c => <g><circle cx={L} cy={Y} r="9" fill={c} /><circle cx={R} cy={Y} r="9" fill={c} /><path d={`M${L + 9} ${Y - 1}q${(R - L - 18) / 2} -4 ${R - L - 18} 0`} fill="none" stroke={c} strokeWidth="3" /></g>,
  monocle: c => <g fill="none" stroke={c}><circle cx={R} cy={Y} r="10" strokeWidth="3.2" /><path d={`M${R + 7} ${Y + 7}q8 12 3 26`} strokeWidth="1.8" /></g>,
  hearts: c => <g fill={c}><path d={`M${L} ${Y + 10}c-9-6-12-10-12-14a6 6 0 0 1 12-2 6 6 0 0 1 12 2c0 4-3 8-12 14z`} /><path d={`M${R} ${Y + 10}c-9-6-12-10-12-14a6 6 0 0 1 12-2 6 6 0 0 1 12 2c0 4-3 8-12 14z`} /></g>,
  visor: c => <g><rect x={L - 16} y={Y - 9} width={R - L + 32} height="17" rx="8.5" fill={c} /><rect x={L - 11} y={Y - 6} width="16" height="3.4" rx="1.7" fill="#fff" opacity=".45" /></g>,
};

const HEADS: Record<Exclude<BuddyAvatarHead, "none">, (c: string) => ReactNode> = {
  sprout: c => <g><path d="M50 8V-12" stroke={c} strokeWidth="4" fill="none" strokeLinecap="round" /><path d="M50-8c-13 0-18-8-18-13 10 0 18 5 18 13zM50-11c11 0 16-8 16-12-9 0-16 4-16 12z" fill={c} /></g>,
  headphones: c => <g><path d="M7 58V44a43 43 0 0 1 86 0v14" fill="none" stroke={c} strokeWidth="7" /><rect x="-2" y="42" width="15" height="28" rx="7" fill={c} /><rect x="87" y="42" width="15" height="28" rx="7" fill={c} /></g>,
  beanie: c => <g fill={c}><path d="M15 20a35 31 0 0 1 70 0z" /><rect x="10" y="14" width="80" height="12" rx="6" /><circle cx="50" cy="-15" r="7" /></g>,
  beret: c => <g fill={c}><ellipse cx="44" cy="8" rx="38" ry="12" transform="rotate(-8 44 8)" /><rect x="43" y="-9" width="5" height="9" rx="2.5" /></g>,
  cap: c => <g fill={c}><path d="M15 20a35 30 0 0 1 70 0z" /><path d="M66 13h33a5 5 0 0 1 0 10H66z" /></g>,
  crown: c => <path d="M24 16l3-26 12 13 11-20 11 20 12-13 3 26z" fill={c} stroke={c} strokeWidth="3" strokeLinejoin="round" />,
  party: c => <g fill={c}><path d="M36 14L54-32l14 46z" /><circle cx="54" cy="-34" r="6" /></g>,
  wizard: c => <g fill={c}><path d="M22 12C40 0 54-20 72-38c-4 17-2 34 6 50z" /><ellipse cx="50" cy="14" rx="40" ry="7" /></g>,
  antenna: c => <g><path d="M50 6V-18" stroke={c} strokeWidth="4" strokeLinecap="round" /><circle cx="50" cy="-23" r="7" fill={c} /></g>,
  halo: c => <ellipse cx="50" cy="-16" rx="27" ry="8" fill="none" stroke={c} strokeWidth="4.5" />,
  flower: c => <g><g fill={c}><circle cx="76" cy="2" r="7" /><circle cx="86" cy="9" r="7" /><circle cx="83" cy="20" r="7" /><circle cx="70" cy="20" r="7" /><circle cx="66" cy="9" r="7" /></g><circle cx="76" cy="12" r="4.5" fill="#fff" /></g>,
};

const FACES: Record<Exclude<BuddyAvatarFace, "none">, (c: string) => ReactNode> = {
  blush: c => <g fill={c} opacity=".3"><ellipse cx="35" cy="60" rx="7" ry="4" /><ellipse cx="80" cy="60" rx="7" ry="4" /></g>,
  bowtie: c => <g fill={c} stroke={c} strokeWidth="3" strokeLinejoin="round"><path d="M34 92l15 6-15 6zM66 92l-15 6 15 6z" /><circle cx="50" cy="98" r="4" /></g>,
  scarf: c => <g fill={c}><path d="M8 82q42 14 84 0v10q-42 14-84 0z" /><path d="M64 92l5 18h10l-4-20z" /></g>,
  mustache: c => <path d="M57 62c-6-6-17-6-20 3 6-2 12 1 20 0 8 1 14-2 20 0-3-9-14-9-20-3z" fill={c} />,
  bandage: c => <rect x="16" y="20" width="22" height="9" rx="4.5" transform="rotate(-28 27 24)" fill={c} />,
  freckles: c => <g fill={c} opacity=".55"><circle cx="31" cy="58" r="1.6" /><circle cx="36" cy="62" r="1.6" /><circle cx="29" cy="64" r="1.6" /><circle cx="80" cy="58" r="1.6" /><circle cx="85" cy="62" r="1.6" /><circle cx="78" cy="64" r="1.6" /></g>,
  smile: c => <path d="M49 62q8 7 16 0" fill="none" stroke={c} strokeWidth="3.4" strokeLinecap="round" />,
  badge: c => <g><circle cx="78" cy="84" r="9" fill={c} /><path d="M78 79l1.5 3.2 3.4.4-2.5 2.3.7 3.4-3.1-1.8-3.1 1.8.7-3.4-2.5-2.3 3.4-.4z" fill="#fff" /></g>,
};

/** Glasses follow eyes a drawn body moved: shifted to their middle and sized to their spacing. */
function onEyes(at?: BuddyEyesAt): string | undefined {
  if (!at) return undefined;
  const scale = (at.gap * 100) / (R - L);
  const middle = (L + R) / 2;
  return `translate(${at.x * 100} ${at.y * 100}) scale(${scale}) translate(${-middle} ${-Y})`;
}

/** The accessories layer, or nothing when the Buddy wears none. */
export function BuddyAvatarParts({ glasses, head, face, accent = "#27272a", eyesAt }: { glasses?: BuddyAvatarGlasses; head?: BuddyAvatarHead; face?: BuddyAvatarFace; accent?: string; eyesAt?: BuddyEyesAt }) {
  const drawn = [face && face !== "none" && FACES[face](accent), glasses && glasses !== "none" && <g transform={onEyes(eyesAt)}>{GLASSES[glasses](accent)}</g>, head && head !== "none" && HEADS[head](accent)].filter(Boolean);
  if (!drawn.length) return null;
  return <svg className="buddy-av__parts" viewBox="-25 -40 150 150" aria-hidden="true">{drawn.map((part, index) => <g key={index}>{part}</g>)}</svg>;
}
