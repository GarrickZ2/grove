import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChipContent } from "./ChipContent";
import type { ChipSpec } from "./chipSpec";

/** Every kind of chip the composer can hold. */
export const COMPOSER_CHIP_SELECTOR = "[data-command],[data-file],[data-mention-kind],[data-grove-meta],[data-ref]";

/** True for a chip element inside the composer. */
export function isComposerChip(node: Node | null | undefined): node is HTMLElement {
  return node instanceof HTMLElement && node.matches(COMPOSER_CHIP_SELECTOR);
}

/** The composer's chip: the same content as in a sent message, plus a remove button. */
export function createComposerChip(
  spec: ChipSpec,
  data: Record<string, string | undefined>,
  { removable = true, accentPalette }: { removable?: boolean; accentPalette?: string[] } = {},
): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.className = "message-chip";
  chip.contentEditable = "false";
  if (spec.title) chip.title = spec.title;
  for (const [key, value] of Object.entries(data)) if (value !== undefined) chip.dataset[key] = value;
  // Drawn right away: the draft's markup is read as soon as the chip is in place.
  flushSync(() => createRoot(chip).render(<ChipContent spec={spec} accentPalette={accentPalette} />));
  if (removable) {
    const close = document.createElement("span");
    close.dataset.chipClose = "true";
    close.className = "message-chip-close";
    close.textContent = "×";
    chip.appendChild(close);
  }
  return chip;
}

export function createCommandChip(name: string): HTMLSpanElement {
  return createComposerChip({ label: `/${name}` }, { command: name });
}

export function createAttachmentChip(label: string): HTMLSpanElement {
  return createComposerChip({ icon: { kind: "attachment" }, label }, { ref: label });
}
