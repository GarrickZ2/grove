import type { CSSProperties } from "react";
import type { ModelAnnotations, ModelBadge, ModelMeter, ModelStyle } from "../../../../api/agentModels";

/** What a plugin adds to one model's row in a picker. */
export interface OptionDecor {
  badges: ModelBadge[];
  meter?: ModelMeter;
  rowStyle?: CSSProperties;
  nameStyle?: CSSProperties;
  descriptionStyle?: CSSProperties;
}

export interface AnnotatedOption {
  value: string;
  label: string;
  description?: string | null;
  group?: string;
  disabled?: boolean;
  disabledReason?: string | null;
  decor?: OptionDecor;
}

/** The server already kept only safe properties and values; this only types them. */
export function cssOf(style: ModelStyle | undefined): CSSProperties | undefined {
  return style && Object.keys(style).length > 0 ? (style as CSSProperties) : undefined;
}

/**
 * The Agent's model options as a plugin wants them shown: renamed, described,
 * decorated, disabled, reordered, and without hidden models — except the
 * current one, which always stays so the picker can show what's selected.
 */
export function applyModelAnnotations<T extends { value: string; label: string; description?: string | null; group?: string }>(
  options: T[],
  annotations: ModelAnnotations | null,
  current: string,
): Array<T & AnnotatedOption> {
  if (!annotations) return options;
  const shown = options
    .filter((option) => !annotations.models[option.value]?.hidden || option.value === current)
    .map((option) => {
      const note = annotations.models[option.value];
      if (!note) return option;
      const decor: OptionDecor = {
        badges: note.badges ?? [],
        meter: note.meter,
        rowStyle: cssOf(note.styles?.row),
        nameStyle: cssOf(note.styles?.name),
        descriptionStyle: cssOf(note.styles?.description),
      };
      return {
        ...option,
        label: note.name ?? option.label,
        description: note.description ?? option.description,
        disabled: !!note.disabled,
        disabledReason: note.disabled_reason ?? null,
        decor,
      };
    });
  const order = annotations.order ?? [];
  if (order.length === 0) return shown;
  const rank = new Map(order.map((id, index) => [id, index]));
  // Listed ids first in the plugin's order; the rest keep the Agent's order.
  return shown
    .map((option, index) => ({ option, index }))
    .sort((a, b) => (rank.get(a.option.value) ?? order.length + a.index) - (rank.get(b.option.value) ?? order.length + b.index))
    .map(({ option }) => option);
}
