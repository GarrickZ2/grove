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
  // The root is an element of its own: React drops events whose target sits
  // directly in a nested root, which would leave the remove button dead.
  const content = document.createElement("span");
  content.className = "message-chip-content";
  chip.appendChild(content);
  flushSync(() => createRoot(content).render(<ChipContent spec={spec} accentPalette={accentPalette} />));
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

/** Put a chip at the caret, or at the end when the caret is elsewhere, with the caret after it. */
export function insertChipAtCaret(el: HTMLElement, chip: HTMLElement) {
  el.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  if (selection && selection.rangeCount > 0 && el.contains(selection.anchorNode)) {
    const current = selection.getRangeAt(0);
    current.deleteContents();
    range.setStart(current.startContainer, current.startOffset);
  } else {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  // The caret needs text to sit in: next to a chip alone, WebKit draws it
  // inside the chip.
  const space = document.createTextNode(" ");
  range.insertNode(space);
  range.insertNode(chip);
  range.setStart(space, 1);
  range.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(range);
  // Splitting text leaves empty nodes that hide the chip from Backspace.
  el.normalize();
}

/** Take a chip out together with the space that was put after it. */
export function removeComposerChip(chip: Element) {
  const { previousSibling: before, nextSibling: after, parentNode } = chip;
  chip.remove();
  const spaced = !(before instanceof Text) || /\s$/.test(before.data);
  if (spaced && after instanceof Text && after.data.startsWith(" ")) after.deleteData(0, 1);
  parentNode?.normalize();
}
