import type { CSSProperties } from "react";
import type { BuddyStatus } from "../../api/buddies";
import { buddyAvatarShapeStyle, buddyDrawingSource, resolveBuddyAvatar } from "./buddyAvatarConfig";
import { useEyesFollow } from "./useEyesFollow";
import { BuddyAvatarParts } from "./buddyAvatarParts";
import "./buddy-avatar.css";

/**
 * A Buddy: its body (shape, color, texture, or a body it drew), Grove's
 * eyes, and whatever it wears. The body is its own layer so hats and
 * headphones can reach past a masked shape's edge. Idle Buddies shown large
 * watch the pointer.
 */
export function BuddyAvatar({ id, avatar, size = 30, state = "idle", label }: { id: string; avatar?: string | null; size?: number; state?: BuddyStatus; label?: string }) {
  const value = resolveBuddyAvatar(id, avatar);
  const follow = useEyesFollow(state === "idle" && size >= 40);
  const at = value.image ? value.eyes_at : undefined;
  // Stable 0–1 phase from the id so Buddies on screen together don't move in unison.
  let hash = 0;
  for (let index = 0; index < id.length; index++) hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  return <span
    className={`buddy-av is-${state}`}
    role={label ? "img" : undefined}
    aria-label={label}
    aria-hidden={label ? undefined : true}
    data-shape={value.shape}
    data-color={value.color}
    data-eyes={value.eyes ?? "oval"}
    data-texture={value.texture}
    data-drawn={value.image ? "" : undefined}
    ref={follow}
    style={{ width: size, height: size, fontSize: size, "--buddy-phase": (hash % 1000) / 1000, ...(value.eye_color ? { "--buddy-eye": value.eye_color } : {}) } as CSSProperties}
  >
    {value.image
      ? <img className="buddy-av__body is-drawn" src={buddyDrawingSource(value.image)} alt="" draggable={false} />
      : <span className="buddy-av__body" style={buddyAvatarShapeStyle(value.shape, value.color, value.texture)} />}
    <span className="buddy-av__eyes" style={at ? { left: `${at.x * 100}%`, top: `${at.y * 100}%`, gap: `${Math.max(0, at.gap - 0.11)}em` } : undefined}><span className="buddy-av__eye" /><span className="buddy-av__eye" /></span>
    <BuddyAvatarParts glasses={value.glasses} head={value.head} face={value.face} accent={value.accent} eyesAt={at} />
  </span>;
}
