import { useSyncExternalStore } from "react";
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
  /** 0–255 per frequency band. */
  levels: Uint8Array | null;
  error: string | null;
}

export interface DictationRecorder {
  start: (owner: string, target: HTMLElement) => void;
  finish: () => void;
  cancel: () => void;
}

const IDLE: DictationState = { ready: null, owner: null, status: "idle", elapsed: 0, levels: null, error: null };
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
export const useDictating = (owner: string) => useSyncExternalStore(subscribe, () => state.owner === owner);

/** Words heard so far, standing in the field until the recording ends. */
export interface LiveText {
  update: (text: string) => void;
  /** Keep `text`, or what was heard when there is none. */
  commit: (text?: string) => void;
  /** Take the words out again and put back what they replaced. */
  remove: () => void;
}

/** Starts text at the caret, or at the end when the caret is elsewhere. */
export function startLiveText(el: HTMLElement): LiveText {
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
  // Words apart; Chinese and Japanese run on.
  const gap = /[\w.,!?;:)]$/.test(before.toString()) ? " " : "";
  const node = document.createTextNode("");
  range.insertNode(node);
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
    node.data = gap + text;
    if (!el.contains(node)) return;
    // Moving the caret focuses the field, which on a phone brings the keyboard up.
    if (document.activeElement === el) window.getSelection()?.collapse(node, node.length);
    if (!node.nextSibling || node.nextSibling === el.lastChild) el.scrollTop = el.scrollHeight;
  };
  const end = (inputType: string, data: string | null) => {
    blocked.forEach((name) => el.removeEventListener(name, block, true));
    el.removeEventListener("keydown", onKeyDown, true);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data }));
    delete el.dataset.dictating;
  };
  return {
    update: write,
    commit: (text = heard) => {
      write(text);
      end("insertText", text);
    },
    remove: () => {
      node.replaceWith(replaced);
      el.normalize();
      end("deleteContentBackward", null);
    },
  };
}

/** Put text at the caret, or at the end when the caret is elsewhere. */
export function insertIntoEditable(el: HTMLElement, text: string) {
  startLiveText(el).commit(text);
}
