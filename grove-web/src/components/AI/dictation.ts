import { useEffect, useId, useSyncExternalStore } from "react";
import type { IndicatorStatus } from "./GlobalAudioRecorder";

/**
 * Voice input started from a composer's microphone button. The app has one
 * recorder (GlobalAudioRecorder); it puts its state here, and the composer
 * that started it shows it in place of the floating indicator. Words heard
 * from a streaming model go straight into its input.
 */
export interface DictationState {
  /** Voice input is on and has a model. Null until the settings are read. */
  ready: boolean | null;
  /** The composer dictating now. */
  owner: string | null;
  status: IndicatorStatus | "starting";
  elapsed: number;
  /** Seconds after which the recording stops by itself. */
  limit: number;
  /** 0–255 per frequency band. */
  levels: Uint8Array | null;
  error: string | null;
}

export interface DictationRecorder {
  start: (owner: string, target: HTMLElement) => void;
  finish: () => void;
  cancel: () => void;
}

const IDLE: DictationState = { ready: null, owner: null, status: "idle", elapsed: 0, limit: 0, levels: null, error: null };
let state = IDLE;
let recorder: DictationRecorder | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function publishDictation(next: DictationState) {
  if ((Object.keys(next) as Array<keyof DictationState>).every((key) => next[key] === state[key])) return;
  state = next;
  listeners.forEach((listener) => listener());
}

export function connectDictation(next: DictationRecorder): () => void {
  recorder = next;
  return () => {
    if (recorder !== next) return;
    recorder = null;
    publishDictation(IDLE);
  };
}

export const dictation: DictationRecorder = {
  start: (owner, target) => recorder?.start(owner, target),
  finish: () => recorder?.finish(),
  cancel: () => recorder?.cancel(),
};

export const readDictation = () => state;
export const useDictation = () => useSyncExternalStore(subscribe, readDictation);
export const useDictationReady = () => useSyncExternalStore(subscribe, () => state.ready);
/** Changes only when this composer starts or ends dictating, not with every sound. */
const useDictating = (owner: string) => useSyncExternalStore(subscribe, () => state.owner === owner);

/** A composer's claim on the recorder. Ends with the composer, or when `scope` changes. */
export function useComposerDictation(scope = "") {
  const owner = `${useId()}${scope}`;
  const dictating = useDictating(owner);
  useEffect(() => {
    if (dictating) return () => dictation.cancel();
  }, [dictating, owner]);
  return { owner, dictating };
}

/** Words heard so far, standing in the field until the recording ends. */
export interface LiveText {
  update: (text: string) => void;
  /** Keep `text`, or what was heard when there is none. */
  commit: (text?: string) => void;
  /** Take the words out again and put back what they replaced. */
  remove: () => void;
}

interface LiveField {
  write: (text: string) => void;
  restore: () => void;
  /** Tells the field's owner once the text stays or is gone; an input tells it every time. */
  changed?: (inputType: string, data: string | null) => void;
}

/** Words apart; Chinese and Japanese run on. */
const gapAfter = (before: string) => /[\w.,!?;:)]$/.test(before) ? " " : "";

function liveInput(el: HTMLInputElement | HTMLTextAreaElement): LiveField {
  const original = el.value;
  const start = el.selectionStart ?? original.length;
  const before = original.slice(0, start);
  const after = original.slice(el.selectionEnd ?? original.length);
  const gap = gapAfter(before);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const set = (value: string, caret: number) => {
    // React hears of a change only past its own value setter.
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    // Moving the caret focuses the field, which on a phone brings the keyboard up.
    if (document.activeElement === el) el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (caret === value.length) el.scrollTop = el.scrollHeight;
  };
  return {
    write: (text) => set(before + gap + text + after, before.length + gap.length + text.length),
    restore: () => set(original, start),
  };
}

function liveEditable(el: HTMLElement): LiveField {
  const selection = window.getSelection();
  let range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !el.contains(range.commonAncestorContainer)) {
    range = document.createRange();
    range.selectNodeContents(el);
    // Browsers keep a <br> at the end of an emptied or multi-line field.
    if (el.lastChild?.nodeName === "BR") range.setEndBefore(el.lastChild);
    range.collapse(false);
  }
  const replaced = range.extractContents();
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  const gap = gapAfter(before.toString());
  const node = document.createTextNode("");
  range.insertNode(node);
  const changed = (inputType: string, data: string | null) => el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data }));
  return {
    write: (text) => {
      node.data = gap + text;
      if (!el.contains(node)) return;
      // Moving the caret focuses the field, which on a phone brings the keyboard up.
      if (document.activeElement === el) window.getSelection()?.collapse(node, node.length);
      if (!node.nextSibling || node.nextSibling === el.lastChild) el.scrollTop = el.scrollHeight;
    },
    restore: () => {
      node.replaceWith(replaced);
      el.normalize();
    },
    changed,
  };
}

/** Starts text at the caret, or at the end when the caret is elsewhere. */
export function startLiveText(el: HTMLElement): LiveText {
  const field = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? liveInput(el) : liveEditable(el);
  let heard = "";

  // The next words heard rewrite this text, so it can't be edited meanwhile. Enter ends the recording.
  const block = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || !(event.key.length === 1 || ["Enter", "Backspace", "Delete"].includes(event.key))) return;
    block(event);
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && state.status === "recording") dictation.finish();
  };
  const blocked = ["beforeinput", "paste", "drop"];
  blocked.forEach((name) => el.addEventListener(name, block, true));
  el.addEventListener("keydown", onKeyDown, true);
  // The field's own state only learns of the text once it stays; this hides the placeholder until then.
  el.dataset.dictating = "";

  const write = (text: string) => {
    heard = text;
    field.write(text);
  };
  const end = (inputType: string, data: string | null) => {
    blocked.forEach((name) => el.removeEventListener(name, block, true));
    el.removeEventListener("keydown", onKeyDown, true);
    field.changed?.(inputType, data);
    delete el.dataset.dictating;
  };
  return {
    update: write,
    commit: (text = heard) => {
      write(text);
      end("insertText", text);
    },
    remove: () => {
      field.restore();
      end("deleteContentBackward", null);
    },
  };
}

/** Put text at the caret, or at the end when the caret is elsewhere. */
export function insertIntoEditable(el: HTMLElement, text: string) {
  startLiveText(el).commit(text);
}
