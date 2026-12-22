/**
 * Splits a growing Markdown text into its top-level blocks, so a streamed
 * reply re-renders only the end of the text instead of all of it.
 */
import type { Nodes, RootContent } from "mdast";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

export interface MarkdownBlock {
  text: string;
  /** Where `text` starts in the whole document. */
  start: number;
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkCjkFriendly).use(remarkMath);

/** HTML that is complete on its own, so it can't reach into the next block. */
const SELF_CONTAINED_HTML = /^(?:<(?:br|hr|img|wbr)\b[^>]*>|<!--[\s\S]*?-->|\s)*$/i;

function some(node: Nodes, test: (node: Nodes) => boolean): boolean {
  return test(node) || ("children" in node && node.children.some((child) => some(child, test)));
}

/** Text elsewhere in the document can refer to it. */
const isDefinition = (node: Nodes) => node.type === "definition" || node.type === "footnoteDefinition";
const isOpenHtml = (node: Nodes) => node.type === "html" && !SELF_CONTAINED_HTML.test(node.value);

/**
 * The last two blocks are parsed again each time: more text can still change
 * them, and can join them ("1. a", "2" is a list and a paragraph until the
 * "." arrives). Blocks before those are closed.
 */
const OPEN_BLOCKS = 2;

export function createMarkdownSplitter(): (content: string) => MarkdownBlock[] {
  let previous: MarkdownBlock[] = [];

  return (content) => {
    const closed = Math.max(0, previous.length - OPEN_BLOCKS);
    let kept = 0;
    while (kept < closed && content.startsWith(previous[kept].text, previous[kept].start)) kept += 1;
    const blocks = previous.slice(0, kept);
    const last = blocks[kept - 1];
    const offset = last ? last.start + last.text.length : 0;

    const nodes: RootContent[] = parser.parse(content.slice(offset)).children;
    if (nodes.some((node) => some(node, isDefinition))) {
      previous = [{ text: content, start: 0 }];
      return previous;
    }
    let start = offset;
    for (const [index, node] of nodes.entries()) {
      // Unclosed HTML can wrap everything after it, so the rest stays together.
      const isLast = index === nodes.length - 1 || some(node, isOpenHtml);
      const end = isLast ? content.length : offset + (node.position?.end.offset ?? 0);
      blocks.push({ text: content.slice(start, end), start });
      start = end;
      if (isLast) break;
    }
    previous = blocks;
    return blocks;
  };
}

interface PositionedNode {
  position?: Nodes["position"];
  children?: PositionedNode[];
}

/** rehype plugin: a block's positions, as positions in the whole document. */
export function rehypeShiftPositions(offset: number) {
  const visit = (node: PositionedNode) => {
    const { start, end } = node.position ?? {};
    if (start?.offset !== undefined && end?.offset !== undefined) {
      node.position = {
        start: { ...start, offset: start.offset + offset },
        end: { ...end, offset: end.offset + offset },
      };
    }
    node.children?.forEach(visit);
  };
  return (tree: PositionedNode) => visit(tree);
}
