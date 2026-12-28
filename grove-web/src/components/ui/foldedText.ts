export const REVEAL_FOLDED = "grove:reveal-folded";

/** Opens the folded message `node` is in. False when nothing hides it. */
export function revealFolded(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  const body = element?.closest(".foldable-text-body.is-folded");
  if (!body) return false;
  body.dispatchEvent(new CustomEvent(REVEAL_FOLDED, { bubbles: true }));
  return true;
}
