import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";

type Node = { type: string; value?: string; children?: Node[] };
const text = (node: Node): string => node.value ?? (node.children ?? []).map(text).join("");
/** The text of every bold run in `md`, as Grove's renderer parses it. */
const bold = (md: string) => {
  const found: string[] = [];
  const walk = (node: Node) => { if (node.type === "strong") found.push(text(node)); node.children?.forEach(walk); };
  walk(unified().use(remarkParse).use(remarkGfm).use(remarkCjkFriendly).parse(md) as Node);
  return found;
};

describe("bold next to CJK text", () => {
  it("opens after a CJK letter before code", () => {
    expect(bold("GW 均分**`0.5596`**（3 个）")).toEqual(["0.5596"]);
  });
  it("closes before CJK punctuation", () => {
    expect(bold("排队到**`18.70s` / `18.75s`**。")).toEqual(["18.70s / 18.75s"]);
  });
  it("still reads plain bold", () => {
    expect(bold("优先用**OpenRouter**，必要时")).toEqual(["OpenRouter"]);
  });
});
