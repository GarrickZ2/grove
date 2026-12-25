// Which key does what on the Design board. One list for the panel and for the
// pages' frames, where it is inlined as text ahead of the bridge: plain
// script, one export, no imports.

/** What a key press asks of the board, or null. */
export function shortcutOf(event) {
  var key = String(event.key).toLowerCase();
  if (event.altKey) return null;
  if (event.metaKey || event.ctrlKey) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    if (event.shiftKey) return null;
    return { y: 'redo', c: 'copy', x: 'cut', v: 'paste' }[key] || null;
  }
  return key === 'delete' || key === 'backspace' ? 'delete' : null;
}
