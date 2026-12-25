export type BoardShortcut = "undo" | "redo" | "copy" | "cut" | "paste" | "delete";
export function shortcutOf(event: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): BoardShortcut | null;
