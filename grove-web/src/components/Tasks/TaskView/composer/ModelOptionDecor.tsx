import type { CSSProperties } from "react";
import type { OptionDecor } from "./modelAnnotations";
import { cssOf } from "./modelAnnotations";

/** A plugin's badges and meter at the end of a model row. */
export function ModelOptionDecor({ decor }: { decor: OptionDecor }) {
  const { badges, meter } = decor;
  if (badges.length === 0 && !meter) return null;
  const fill: CSSProperties = { width: `${Math.round((meter?.value ?? 0) * 100)}%` };
  if (meter?.color) fill.background = meter.color;
  return (
    <span className="oc-sub-decor">
      {meter && (
        <span className="oc-sub-meter" data-tone={meter.tone ?? "neutral"} title={meter.label ?? `${Math.round(meter.value * 100)}%`}>
          <span className="oc-sub-meter-fill" style={fill} />
        </span>
      )}
      {badges.map((badge, index) => (
        <span key={`${index}:${badge.text}`} className="oc-sub-badge" data-tone={badge.tone ?? "neutral"} style={cssOf(badge.style)} title={badge.title}>
          {badge.text}
        </span>
      ))}
    </span>
  );
}
