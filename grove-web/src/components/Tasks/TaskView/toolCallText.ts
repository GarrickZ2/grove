import type { ToolCallContentData, ToolCallInputData } from "./toolCallReducer";

/** Lay JSON out over lines. Numbers keep the digits they came with, so long ids are not rounded. */
export function prettyJson(text: string): string | undefined {
  const source = text.trim();
  if (!/^[[{]/.test(source)) return undefined;
  try {
    JSON.parse(source);
  } catch {
    return undefined;
  }
  const tokens = source.match(/"(?:[^"\\]|\\[\s\S])*"|[[\]{},:]|[^\s[\]{},:"]+/g) ?? [];
  let out = "";
  let depth = 0;
  const newline = () => `\n${"  ".repeat(depth)}`;
  tokens.forEach((token, index) => {
    if (token === "{" || token === "[") {
      depth += 1;
      const next = tokens[index + 1];
      out += next === "}" || next === "]" ? token : token + newline();
    } else if (token === "}" || token === "]") {
      depth -= 1;
      const previous = tokens[index - 1];
      out += previous === "{" || previous === "[" ? token : newline() + token;
    } else if (token === ",") out += token + newline();
    else if (token === ":") out += ": ";
    else out += token.startsWith('"') ? JSON.stringify(JSON.parse(token)) : token;
  });
  return out;
}

/** The texts inside an MCP result that an Agent passed on as JSON. */
function mcpResultTexts(text: string): string[] | undefined {
  if (!text.trimStart().startsWith("{")) return undefined;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return undefined;
  }
  const record = root as { result?: unknown; content?: unknown };
  const result = (record.result && typeof record.result === "object" ? record.result : record) as { content?: unknown };
  if (!Array.isArray(result.content) || result.content.length === 0) return undefined;
  const texts = result.content.map((block: unknown) => {
    const item = block as { type?: unknown; text?: unknown } | null;
    return item?.type === "text" && typeof item.text === "string" ? item.text : undefined;
  });
  return texts.every((item) => item !== undefined) ? texts : undefined;
}

/** What a tool printed, without the wrapping an Agent put around it. */
export function toolOutputTexts(text: string): string[] {
  const fence = /^\s*(`{3,})[^\n`]*\n([\s\S]*?)\n?\1\s*$/.exec(text);
  const body = fence && !fence[2].includes(fence[1]) ? fence[2] : text;
  return (mcpResultTexts(body) ?? [body]).map((part) => prettyJson(part) ?? part);
}

/** Make the web addresses in escaped HTML text links. */
export function linkUrls(html: string): string {
  return html.replace(/<[^>]*>|https?:\/\/(?:(?!&(?:quot|lt|gt|#x27);)[^\s<>"'`()[\]{}\\，。；：、！？（）《》「」“”])+/g, (match) => {
    if (match.startsWith("<")) return match;
    const url = match.replace(/[.,;:!?*]+$/, (end) => (/&\w+;$/.test(match) ? end : ""));
    return `<a href="${url}">${url}</a>${match.slice(url.length)}`;
  });
}

type TerminalOutput = Extract<ToolCallContentData, { type: "terminal" }>;

/** The input fields, with the command and directory only the terminal knows. */
export function toolDetailInput(input: ToolCallInputData[] | undefined, output: ToolCallContentData[] | undefined): ToolCallInputData[] {
  const fields = (input ?? []).filter((field) => field.value.trim().length > 0);
  for (const item of output ?? []) {
    if (item.type !== "terminal") continue;
    if (item.command && !fields.some((field) => /^(command|cmd)$/i.test(field.label))) fields.push({ label: "Command", value: item.command });
    if (item.cwd && !fields.some((field) => field.value === item.cwd)) fields.push({ label: "Directory", value: item.cwd });
  }
  return fields;
}

export function terminalExitLabel({ exit_status: exit }: TerminalOutput): string | undefined {
  if (!exit) return undefined;
  if (exit.signal) return `Signal ${exit.signal}`;
  return exit.exit_code !== undefined ? `Exit ${exit.exit_code}` : "Exited";
}
