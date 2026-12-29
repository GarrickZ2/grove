import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAttachmentChip, insertChipAtCaret, removeComposerChip } from "./composerChip";
import { getPromptFromEditable } from "./composerMentions";

describe("composer chip", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onMouseDown = vi.fn();
  function Editor() {
    const ref = useRef<HTMLDivElement>(null);
    return <div ref={ref} contentEditable suppressContentEditableWarning tabIndex={0} onMouseDown={(event) => onMouseDown((event.target as HTMLElement).dataset.chipClose)} />;
  }
  const editor = () => host.querySelector<HTMLElement>("[contenteditable=true]")!;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    onMouseDown.mockClear();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root.render(<Editor />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("lets a press on the remove button reach the composer", () => {
    act(() => insertChipAtCaret(editor(), createAttachmentChip("Audio #1")));
    act(() => { host.querySelector("[data-chip-close]")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(onMouseDown).toHaveBeenCalledWith("true");
  });

  it("leaves the caret in text after the chip, wherever it was inserted", () => {
    const el = editor();
    act(() => insertChipAtCaret(el, createAttachmentChip("Audio #1")));
    expect(getSelection()!.anchorNode?.nodeType).toBe(Node.TEXT_NODE);
    act(() => insertChipAtCaret(el, createAttachmentChip("Audio #2")));
    expect(getPromptFromEditable(el)).toBe("[Audio #1] [Audio #2]");

    el.textContent = "before after";
    getSelection()!.collapse(el.firstChild, 7);
    act(() => insertChipAtCaret(el, createAttachmentChip("Audio #1")));
    expect(getPromptFromEditable(el)).toBe("before [Audio #1] after");
    expect(getSelection()!.anchorNode?.textContent).toBe(" after");
    expect(getSelection()!.anchorOffset).toBe(1);
  });

  it("removes a chip with its space and keeps the text around it", () => {
    const el = editor();
    el.textContent = "before after";
    getSelection()!.collapse(el.firstChild, 7);
    act(() => insertChipAtCaret(el, createAttachmentChip("Audio #1")));
    removeComposerChip(el.querySelector(".message-chip")!);
    expect(el.innerHTML).toBe("before after");

    el.textContent = "";
    act(() => insertChipAtCaret(el, createAttachmentChip("Audio #1")));
    act(() => insertChipAtCaret(el, createAttachmentChip("Audio #2")));
    el.querySelectorAll(".message-chip").forEach(removeComposerChip);
    expect(el.innerHTML).toBe("");
  });
});
