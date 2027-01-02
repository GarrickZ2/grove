import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolCallDetail } from "./ToolCallDetail";
import { linkUrls, prettyJson, toolDetailInput, toolOutputTexts } from "./toolCallText";
import type { ToolCallContentData } from "./toolCallReducer";

const text = (value: string): ToolCallContentData => ({ type: "content", content: { type: "text", text: value } });
const render = (output: ToolCallContentData[], status = "completed") =>
  renderToStaticMarkup(<ToolCallDetail status={status} output={output} renderMedia={(block) => <i>{block.type}</i>} />);

describe("tool call detail", () => {
  it("lays JSON out without rounding numbers", () => {
    expect(prettyJson('{"id":12345678901234567890,"rate":1.50,"list":[],"name":"\\u6301\\u4ed3, {a}"}'))
      .toBe('{\n  "id": 12345678901234567890,\n  "rate": 1.50,\n  "list": [],\n  "name": "持仓, {a}"\n}');
    expect(prettyJson("[codex] not JSON")).toBeUndefined();
    const nested = { a: [{ b: null, c: [1, [2]] }], d: {}, e: 'say "hi"\n' };
    expect(prettyJson(JSON.stringify(nested))).toBe(JSON.stringify(nested, null, 2));
  });

  it("takes off the fence and the MCP envelope", () => {
    expect(toolOutputTexts("```sh\nls\n```")).toEqual(["ls"]);
    expect(toolOutputTexts("# Title\n```sh\nls\n```")).toEqual(["# Title\n```sh\nls\n```"]);
    expect(toolOutputTexts("```\na\n```\nb\n```\nc\n```")).toEqual(["```\na\n```\nb\n```\nc\n```"]);
    const envelope = { result: { content: [{ type: "text", text: '{"items":[]}' }], structuredContent: null } };
    expect(toolOutputTexts(JSON.stringify(envelope))).toEqual(['{\n  "items": []\n}']);
    expect(toolOutputTexts('{"result":{"content":[]}}')[0]).toContain('"content": []');
  });

  it("links web addresses and nothing around them", () => {
    expect(linkUrls("(https://a.dev/x?a=1&amp;b=2), https://b.dev.")).toBe(
      '(<a href="https://a.dev/x?a=1&amp;b=2">https://a.dev/x?a=1&amp;b=2</a>), <a href="https://b.dev">https://b.dev</a>.',
    );
    expect(linkUrls("&quot;https://a.dev&quot;")).toBe('&quot;<a href="https://a.dev">https://a.dev</a>&quot;');
    expect(linkUrls('<span style="x">https://a.dev，好</span>')).toBe('<span style="x"><a href="https://a.dev">https://a.dev</a>，好</span>');
  });

  it("names the command and directory once", () => {
    const output: ToolCallContentData[] = [{ type: "terminal", terminal_id: "t", command: "ls", cwd: "/tmp" }];
    expect(toolDetailInput([{ label: "command", value: "ls" }], output).map((field) => field.label)).toEqual(["command", "Directory"]);
    expect(toolDetailInput([], output).map((field) => field.label)).toEqual(["Command", "Directory"]);
  });

  it("puts every kind of output in the same scrolling frame, as plain text", () => {
    const outputs: ToolCallContentData[] = [
      text("# Heading\n<b>"),
      text('{"a":1}'),
      { type: "diff", path: "a", new_text: "", display_text: "+a" },
      { type: "terminal", terminal_id: "toolu_1", output: "done", exit_status: { exit_code: 0 } },
      { type: "content", content: { type: "image", data: "x", mime_type: "image/png" } },
    ];
    const frame = (html: string) => /<div role="region"[^>]*>/.exec(html)?.[0];
    const frames = outputs.map((output) => frame(render([output])));
    expect(new Set(frames).size).toBe(1);
    expect(frames[0]).toContain("max-h-72");
    expect(render([outputs[0]])).toContain("# Heading\n&lt;b&gt;");
    expect(render([outputs[3]])).toContain("Exit 0");
    expect(render([outputs[3]])).not.toContain("toolu_1");
  });

  it("says when there is nothing to show", () => {
    expect(render([])).toContain("No output");
    expect(render([], "running")).toContain("Waiting for output…");
  });
});
