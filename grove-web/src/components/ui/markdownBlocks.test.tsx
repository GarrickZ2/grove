// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { createMarkdownSplitter } from "./markdownBlocks";

vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn(async () => ({ svg: "" })) } }));

const { MarkdownRenderer } = await import("./MarkdownRenderer");
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const documents: Record<string, string> = {
  mixed: "# Title\n\nSome **bold** and `code`.\nSetext\n---\n\n- a\n- b\n\n  more b\n\n- c\n\n1. one\n\n2. two\n\nend\n\n> quote\nlazy\n\n***\n\nmore\n\n    indented\n\nlast",
  code: "Before\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter\n\n~~~\nopen fence\n\n# not a heading",
  table: "Intro\n\n| a | b |\n|---|---|\n| 1<br>2 | **x** |\n\nafter\n\n- [x] done\n- [ ] todo",
  math: "Price $5 and $10.\n\n\\[\nx^2\n\\]\n\nInline \\(a+b\\) here.\n\n$$\ny\n$$\n\nend",
  html: "One\n\nTwo <b>open\n\nthree\n\n<details>\n\ninside **bold**\n\n</details>\n\nfour",
  references: "See [docs] and note[^1].\n\nMiddle\n\n[docs]: https://example.com\n\nMore\n\n[^1]: The note.\n\nEnd",
  chinese: "均分**`0.5596`**（说明）。\n\n1. 第一\n2. 第二\n\n**结论：**好的\n\n完",
};

describe("streamed Markdown", () => {
  it.each(Object.entries(documents))("renders every prefix like the whole text: %s", (_name, text) => {
    const streamed = document.createElement("div");
    const whole = document.createElement("div");
    const streamedRoot = createRoot(streamed);
    const wholeRoot = createRoot(whole);
    for (let end = 1; end <= text.length; end += 1) {
      const content = text.slice(0, end);
      act(() => {
        streamedRoot.render(<MarkdownRenderer content={content} streaming />);
        wholeRoot.render(<MarkdownRenderer content={content} />);
      });
      expect(streamed.innerHTML, JSON.stringify(content)).toBe(whole.innerHTML);
    }
    act(() => { streamedRoot.unmount(); wholeRoot.unmount(); });
  });

  it("keeps finished blocks and parses only the end again", () => {
    const split = createMarkdownSplitter();
    const before = split("one\n\ntwo\n\nthree\n\nfour");
    const after = split("one\n\ntwo\n\nthree\n\nfour and more\n\nfive");
    expect(after.map((block) => block.text.trim())).toEqual(["one", "two", "three", "four and more", "five"]);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });

  it("starts over when earlier text changes", () => {
    const split = createMarkdownSplitter();
    split("one\n\ntwo\n\nthree\n\nfour");
    expect(split("other\n\ntwo").map((block) => block.text.trim())).toEqual(["other", "two"]);
  });
});
