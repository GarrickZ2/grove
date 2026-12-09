import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "./frontmatter";

describe("splitFrontmatter", () => {
  it("reads a memory file's frontmatter with a nested block", () => {
    const md = "---\nname: tester\ndescription: 只测试和报告\nmetadata:\n  type: feedback\n  modified: 2026-11-07\n---\n\nBody **text**\n";
    const split = splitFrontmatter(md)!;
    expect(split.body).toBe("\nBody **text**\n");
    expect(split.entries).toEqual([
      { key: "name", value: "tester" },
      { key: "description", value: "只测试和报告" },
      { key: "metadata", value: [{ key: "type", value: "feedback" }, { key: "modified", value: "2026-11-07" }] },
    ]);
  });

  it("reads MDC rule lists and quoted values", () => {
    const md = '---\ndescription: "Use for React"\nglobs: [src/**/*.tsx, "*.ts"]\nalwaysApply: false\ntags:\n  - ui\n  - react\n---\n# Rule';
    expect(splitFrontmatter(md)!.entries).toEqual([
      { key: "description", value: "Use for React" },
      { key: "globs", value: ["src/**/*.tsx", "*.ts"] },
      { key: "alwaysApply", value: "false" },
      { key: "tags", value: ["ui", "react"] },
    ]);
  });

  it("leaves a document without frontmatter alone", () => {
    expect(splitFrontmatter("# Title\n---\nnot frontmatter")).toBeNull();
    expect(splitFrontmatter("---\n\n---\n")).toBeNull();
  });
});
