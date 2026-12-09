import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { normalizeStrongEmphasis } from "./markdownPreprocess";
import { MarkdownRenderer } from "./MarkdownRenderer";

/** Bold runs as the chat renders them, and any `**` left showing. */
function rendered(markdown: string) {
  const html = renderToStaticMarkup(<MarkdownRenderer content={markdown} />);
  const bold = [...html.matchAll(/<strong[^>]*>(.*?)<\/strong>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  return { bold, stray: (html.replace(/data-grove-markdown-source="[^"]*"/g, "").match(/\*\*/g) ?? []).length };
}

describe("normalizeStrongEmphasis", () => {
  it("moves whitespace outside a closing strong delimiter", () => {
    expect(normalizeStrongEmphasis("**解法： **将领域 SOP 工具化")).toBe("**解法：** 将领域 SOP 工具化");
  });

  it("moves whitespace outside an opening strong delimiter", () => {
    expect(normalizeStrongEmphasis("优先用** OpenRouter**，必要时")).toBe("优先用 **OpenRouter**，必要时");
    expect(normalizeStrongEmphasis("** 服务采用：**诊断机器人")).toBe("**服务采用：**诊断机器人");
  });

  it("does not rewrite inline or fenced code", () => {
    const markdown = "`**解法： **`\n```md\n**解法： **\n```";
    expect(normalizeStrongEmphasis(markdown)).toBe(markdown);
  });

  it("leaves bold around inline code as it is", () => {
    const markdown = "均值 **`4.53s`**（P90 **`16.26s`**，最大 **`18.75s`**）";
    expect(normalizeStrongEmphasis(markdown)).toBe(markdown);
  });

  it("leaves a line whose delimiters don't pair up", () => {
    const markdown = "a ** b **c** d";
    expect(normalizeStrongEmphasis(markdown)).toBe(markdown);
  });

  it("keeps the blank line between consecutive bold-led paragraphs", () => {
    const markdown = "**S1 划分样本组：** 按标签划分，参见 S2。\n\n**S2 计算组级利用率：** 选取模型";
    expect(normalizeStrongEmphasis(markdown)).toBe(markdown);
  });

  it("does not pair delimiters across a line break", () => {
    const markdown = "**a：** 正文\n**b：** 正文";
    expect(normalizeStrongEmphasis(markdown)).toBe(markdown);
  });
});

describe("bold in the chat", () => {
  it("reads every bold run of an agent's Chinese report", () => {
    const { bold, stray } = rendered([
      "1. **智力与基础协议完全达标**：10 道能力题（含 SemVer 与区间合并编码）**GW 与 OpenRouter 均 10/10 全对**，且 28 次请求 **HTTP 200 成功率 100%**。",
      "2. **核心问题一（P0）— TTFT 偏慢**：GW 全量 TTFT 均值 **`4.53s`**（P90 **`16.26s`**，最大 **`18.75s`**，标准差 **`4.89s`**）；对比 OpenRouter 均值 **`0.57s`**（最大 `1.21s`）。",
    ].join("\n"));
    expect(stray).toBe(0);
    expect(bold).toEqual([
      "智力与基础协议完全达标", "GW 与 OpenRouter 均 10/10 全对", "HTTP 200 成功率 100%",
      "核心问题一（P0）— TTFT 偏慢", "4.53s", "16.26s", "18.75s", "4.89s", "0.57s",
    ]);
  });

  it("reads bold that ends in CJK punctuation before Chinese text", () => {
    expect(rendered("**商家上下文分散：**集成方案")).toEqual({ bold: ["商家上下文分散："], stray: 0 });
    expect(rendered("** 服务采用：**诊断机器人")).toEqual({ bold: ["服务采用："], stray: 0 });
  });

  it("reads bold with stray spaces inside", () => {
    expect(rendered("优先用** OpenRouter**，必要时")).toEqual({ bold: ["OpenRouter"], stray: 0 });
    expect(rendered("**解法： **将领域 SOP 工具化")).toEqual({ bold: ["解法："], stray: 0 });
  });
});
