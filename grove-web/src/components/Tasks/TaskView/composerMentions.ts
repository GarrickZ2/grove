import type { FilteredMentionItem, MentionItem } from "../../../utils/fileMention";
import { filterMentionItems } from "../../../utils/fileMention";
import { buildGroveMetaTag, parseGroveMetaSegments } from "../../../utils/groveMeta";
import type { ProjectListItem } from "../../../api/projects";
import type { ProjectMentionContent } from "./projectMentions";
import { mentionStatus, projectMentionItems } from "./projectMentions";
import { createFileChip } from "./fileMentionChip";
import { envelopeLabel, fileMentionTag, mentionChipSpec, promptPieces, type ChipSpec, type PromptTokens } from "./chipSpec";
import { createAttachmentChip, createCommandChip, createComposerChip } from "./composerChip";

/*
 * The composer's @-mention pieces, shared by TaskChat and Orbit's New page:
 * chip DOM, how chips serialize into the prompt, the `@category:` trigger,
 * and what the picker lists for a query.
 */

/** Categories reachable with `@category:`; Sketches only in Studio projects. */
export type MentionCategory = "conversation" | "file" | "agent" | "project" | "browsertabs" | "sketch";

export function mentionCategories(studio: boolean): MentionCategory[] {
  return studio
    ? ["conversation", "file", "agent", "project", "browsertabs", "sketch"]
    : ["conversation", "file", "agent", "project", "browsertabs"];
}

/** The category rows shown for a bare `@`. */
export function mentionCategorySelectors(options: { studio: boolean; browserTabs: boolean }): MentionItem[] {
  const base: MentionItem[] = [
    { path: "conversation", displayName: "Conversation", category: "category_selector", kind: "chat_history", isDir: false },
    { path: "file", displayName: "Files", category: "category_selector", kind: "file", isDir: true },
    { path: "agent", displayName: "Agents", category: "category_selector", kind: "agent_spawn", isDir: false },
    { path: "project", displayName: "Projects", category: "category_selector", kind: "file", isDir: true },
  ];
  if (options.studio) {
    base.push({ path: "sketch", displayName: "Sketches", category: "category_selector", kind: "file", isDir: true });
  }
  if (options.browserTabs) {
    base.push({ path: "browsertabs", displayName: "Browser Tabs", category: "category_selector", kind: "browsertabs", isDir: false });
  }
  return base;
}

/** Index of the `@` that starts the mention being typed at `offset`, or -1. */
export function mentionStartIndex(text: string, offset: number, studio: boolean): number {
  const lastAt = text.lastIndexOf("@", offset - 1);
  if (lastAt < 0 || (lastAt > 0 && !/\s/.test(text[lastAt - 1]))) return -1;
  const segment = text.slice(lastAt, offset);
  const hasCategory = mentionCategories(studio).some((category) => segment.startsWith(`@${category}:`));
  return hasCategory || !/\s/.test(segment) ? lastAt : -1;
}

/** The mention being typed at `offset`: its `@` index, `@category:` and query. */
export function parseMentionQuery(text: string, offset: number, studio: boolean): { atIdx: number; category: MentionCategory | null; filter: string } | null {
  const atIdx = mentionStartIndex(text, offset, studio);
  if (atIdx < 0) return null;
  const mentionText = text.slice(atIdx + 1, offset);
  const colonIdx = mentionText.indexOf(":");
  if (colonIdx >= 0) {
    const possible = mentionText.slice(0, colonIdx).toLowerCase() as MentionCategory;
    if (mentionCategories(studio).includes(possible)) {
      return { atIdx, category: possible, filter: mentionText.slice(colonIdx + 1) };
    }
  }
  return { atIdx, category: null, filter: mentionText };
}

export interface MentionFilterInput {
  /** Agent-graph and chat-history candidates followed by the task's files. */
  items: MentionItem[];
  browserTabs: MentionItem[];
  selectors: MentionItem[];
  activeCategory: string | null;
  /** The live query, used where a stale list would act on the wrong project. */
  filter: string;
  /** The deferred query, for the heavier lists. */
  deferredFilter: string;
  projects: ProjectListItem[];
  projectContents: Record<string, ProjectMentionContent | undefined>;
  projectsLoading: boolean;
  projectsError: boolean;
}

/** What the @ picker lists for the current category and query. */
export function filterComposerMentions(input: MentionFilterInput): FilteredMentionItem[] {
  const { items, browserTabs, selectors, activeCategory, filter, deferredFilter, projects, projectContents, projectsLoading, projectsError } = input;
  const conversationItems = items.filter((item) => item.kind === "chat_history");
  const agentItems = items.filter((item) =>
    item.kind === "agent_spawn" || item.kind === "agent_send");
  const fileItems = items.filter((item) => !conversationItems.includes(item) && !agentItems.includes(item));

  if (activeCategory === "conversation") return filterMentionItems(conversationItems, deferredFilter, 20);
  if (activeCategory === "agent") return filterMentionItems(agentItems, deferredFilter, 20);
  if (activeCategory === "file") return filterMentionItems(fileItems, deferredFilter, 20);
  if (activeCategory === "browsertabs") return filterMentionItems(browserTabs, deferredFilter, 20);
  if (activeCategory === "sketch") {
    return filterMentionItems(fileItems.filter((item) => item.category === "Sketch"), deferredFilter, 20);
  }
  if (activeCategory === "project") {
    // Use the current input here so Enter immediately after choosing a project
    // cannot act on the previous, deferred project list.
    const slashIdx = filter.indexOf("/");
    if (slashIdx >= 0) {
      const projectName = filter.slice(0, slashIdx).toLowerCase();
      const project = projects.find((p) => p.name.toLowerCase() === projectName);
      if (project) return projectMentionItems(project, projectContents[project.id], filter.slice(slashIdx + 1));
    }
    // No project chosen yet: list the matching projects.
    const projectItems: MentionItem[] = projects.map((p) => ({
      path: p.name, // path holds project name for Category trigger
      isDir: p.project_type === "studio",
      displayName: p.name,
      category: p.project_type === "studio" ? "Studio Project" : "Coding Project",
      kind: p.project_type === "studio" ? "agent_spawn" : "file",
      sessionId: p.id,
    }));
    const listed = filterMentionItems(projectItems, filter, 20);
    if (projectsLoading) listed.push(mentionStatus("loading-projects", "Refreshing projects…"));
    else if (projectsError) listed.push(mentionStatus("error-projects", "Could not refresh projects. Reopen Projects to retry.", "Error"));
    return listed;
  }

  // Aggregated search (no category yet).
  if (!deferredFilter) {
    // Empty query: the category rows first, then a few quick picks.
    const unscored = (item: MentionItem): FilteredMentionItem => ({ ...item, score: 0, indices: [] });
    return [
      ...selectors.map(unscored),
      ...conversationItems.slice(0, 3).map(unscored),
      ...agentItems.slice(0, 3).map(unscored),
    ];
  }
  // Non-empty query: search every category, with files capped to avoid noise.
  const matchedSelectors = filterMentionItems(selectors, deferredFilter, 4);
  const combined = [
    ...filterMentionItems(conversationItems, deferredFilter, 20),
    ...filterMentionItems(agentItems, deferredFilter, 20),
    ...filterMentionItems(fileItems, deferredFilter, 20),
  ].sort((a, b) => b.score - a.score);
  return [...matchedSelectors, ...combined];
}

/** The chip for a picked mention: browser tab, agent-graph / history, or file. */
export function createMentionChip(
  matched: MentionItem | undefined,
  path: string,
  isDir: boolean | undefined,
  displayLabel: string | undefined,
  category: string | undefined,
  accentPalette?: string[],
): HTMLSpanElement {
  if (matched?.kind === "browsertabs") {
    return createBrowserTabChip(path, displayLabel || path, matched.sessionId);
  }
  if (matched?.kind && matched.kind !== "file") return createAgentMentionChip(matched);
  return createFileChip(
    path,
    isDir,
    displayLabel || (matched?.displayName ?? ""),
    category,
    matched?.favIconUrl,
    matched?.category === "Project Root" ? matched.sessionId : undefined,
    accentPalette,
  );
}

/** A browser tab. `targetId` is Chrome's CDP target id (when known), which an
 * agent can pass to the browser's `tab_switch`. */
export function createBrowserTabChip(url: string, title: string, targetId?: string): HTMLSpanElement {
  return createComposerChip(
    { icon: { kind: "favicon", url }, label: title, title: `${title} (${url})` },
    { mentionKind: "browsertabs", tabUrl: url, tabTitle: title, targetId: targetId || undefined },
  );
}

const MENTION_VERB: Partial<Record<NonNullable<MentionItem["kind"]>, string>> = {
  agent_spawn: "Spawn",
  agent_send: "Send To",
  chat_history: "Share History",
};

/** An agent-graph or chat-history mention. Its dataset is what
 * `getPromptFromEditable` expands into an envelope at send time. */
export function createAgentMentionChip(item: MentionItem): HTMLSpanElement {
  const name = item.displayName ?? item.agentName ?? "";
  const spec: ChipSpec = {
    icon: item.agentName ? { kind: "agent", agent: item.agentName } : undefined,
    verb: MENTION_VERB[item.kind ?? "file"] ?? "Reply To",
    label: name,
    title: item.kind === "agent_send" && item.duty ? `${name} — ${item.duty}`
      : item.kind === "chat_history" ? item.historyPath : undefined,
  };
  return createComposerChip(spec, {
    mentionKind: item.kind ?? "file",
    sessionId: item.sessionId || undefined,
    duty: item.duty ?? undefined,
    agentName: item.agentName || undefined,
    displayName: item.displayName || undefined,
    historyPath: item.historyPath || undefined,
  });
}

/**
 * Expand an agent-graph @-mention chip into a `<grove-meta>` envelope. The
 * envelope's `system-prompt` field carries the spec §6 instruction text the AI
 * reads; the `data` field carries the rendering metadata the receiving chat's
 * frontend uses to draw a pill. Grove never calls the underlying
 * `grove_agent_*` tools itself — the AI decides whether to act on the hint.
 */
function expandAgentMentionChip(node: HTMLElement): string {
  const kind = node.dataset.mentionKind;
  if (kind === "agent_spawn") {
    const agent = node.dataset.agentName ?? node.dataset.displayName ?? "";
    return buildGroveMetaTag(
      "mention_spawn",
      { agent },
      `@[agent=${agent} · use grove_agent_graph_spawn to create a Session, then grove_agent_graph_send to dispatch]`,
    );
  }
  if (kind === "agent_send") {
    const id = node.dataset.sessionId ?? "";
    const name = node.dataset.displayName ?? "";
    const duty = node.dataset.duty ?? "";
    const agent = node.dataset.agentName ?? "";
    const data: Record<string, unknown> = { sid: id, name };
    if (duty) data.duty = duty;
    if (agent) data.agent = agent;
    return buildGroveMetaTag(
      "mention_send",
      data,
      `@[session id=${id}, name=${name}, duty="${duty}" · use grove_agent_graph_send(to="${id}") to dispatch]`,
    );
  }
  if (kind === "chat_history") {
    const cid = node.dataset.sessionId ?? "";
    const name = node.dataset.displayName ?? "";
    const file = node.dataset.historyPath ?? "";
    const agent = node.dataset.agentName ?? "";
    const data: Record<string, unknown> = { chat_id: cid, name, file };
    if (agent) data.agent = agent;
    return buildGroveMetaTag(
      "mention_chat_history",
      data,
      `@[chat_history name="${name}" file="${file}" · this is another chat's history.jsonl in the same task; read the file to see the conversation]`,
    );
  }
  return "";
}

/** Load a sent prompt back into the composer with its chips. Envelopes go back
 * into the prompt unchanged; ones Grove added are kept but can't be removed. */
export function setPromptInEditable(el: HTMLElement, prompt: string, tokens: PromptTokens = {}, accentPalette?: string[]): void {
  el.replaceChildren(...parseGroveMetaSegments(prompt).flatMap((segment): (Node | string)[] => {
    if (segment.kind === "text") {
      return promptPieces(segment.content, tokens).map((piece) =>
        piece.kind === "text" ? piece.text
        : piece.kind === "command" ? createCommandChip(piece.name)
        : createAttachmentChip(piece.label));
    }
    const mention = mentionChipSpec(segment.envelope);
    return [createComposerChip(mention ?? { label: envelopeLabel(segment.envelope) }, { groveMeta: segment.raw }, { removable: !!mention, accentPalette })];
  }));
}

/** Extract prompt text from a contentEditable element, converting chips to /command */
export function getPromptFromEditable(el: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent || "");
    } else if (node instanceof HTMLElement) {
      if (node.dataset.groveMeta) {
        parts.push(node.dataset.groveMeta);
      } else if (node.dataset.mentionKind === "browsertabs") {
        const url = node.dataset.tabUrl || "";
        const title = node.dataset.tabTitle || "";
        const targetId = node.dataset.targetId;
        if (url) {
          const data: { url: string; title: string; target_id?: string } = {
            url,
            title,
          };
          if (targetId) data.target_id = targetId;
          const tabIdHint = targetId
            ? ` It is open in the user's own browser: use the browser tool with target "personal", and tool "tab_switch" with args {"tab": "${targetId}"} to work in it.`
            : "";
          parts.push(buildGroveMetaTag("browser_tab", data, `Browser tab reference: ${title || url} (${url}).${tabIdHint}`));
        }
      } else if (node.dataset.mentionKind && node.dataset.mentionKind !== "file") {
        parts.push(expandAgentMentionChip(node));
      } else if (node.dataset.command) {
        parts.push(`/${node.dataset.command}`);
      } else if (node.dataset.ref) {
        parts.push(`[${node.dataset.ref}]`);
      } else if (node.dataset.file) {
        parts.push(fileMentionTag({
          path: node.dataset.file,
          label: node.dataset.label,
          category: node.dataset.category,
          isDir: node.dataset.isDir === "true",
          projectId: node.dataset.projectId,
          favIconUrl: node.dataset.favIcon,
        }));
      } else if (node.tagName === "BR") {
        parts.push("\n");
      } else if (node.tagName === "DIV" || node.tagName === "P") {
        if (parts.length > 0 && parts[parts.length - 1] !== "\n")
          parts.push("\n");
        node.childNodes.forEach(walk);
      } else {
        node.childNodes.forEach(walk);
      }
    }
  };
  el.childNodes.forEach(walk);
  return parts.join("").trim();
}
