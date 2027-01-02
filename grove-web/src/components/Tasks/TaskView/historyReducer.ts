import type { ChatMessage, ServerEvent } from "./TaskChat";
import type { AcpElicitationSnapshot, AskFormDefinition } from "./formPillTypes";
import { reduceMessageChunk, reduceUserMessage } from "./messageChunks";
import { reduceV2Message } from "./v2Messages";
import { reduceV2Tool } from "./v2Tools";
import { reducePlanDocumentEvent } from "./executionPlans";
import { reduceSubagentEvent, resetSubagentActivity } from "./subagents";
import { applyCompactionEvent, interruptCompactions } from "./compactionReducer";
import { appendSessionNotice, sessionNoticeFromEvent } from "./sessionNotices";
import { appendCallLog, callLogFromEvent } from "./call/callLogs";
import { reduceForkPoint, reduceSessionRewound } from "./messageActions";
import type { Attachment } from "./chatAttachments";
import { applyTerminalOutputUpdate, applyToolCallCreated, applyToolCallUpdated, canApplyToolCallUpdate } from "./toolCallReducer";

export interface TurnUsageData {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedReadTokens?: number;
}

const REFUSAL_CONTEXT_NOTICE =
  "Agent declined this request. This turn won't be included in future conversation context.";

function completeThinking(messages: ChatMessage[]): ChatMessage[] {
  let changed = false;
  const result = messages.map((m) => {
    if (m.type === "thinking" && !m.complete) {
      changed = true;
      return { ...m, complete: true, collapsed: true };
    }
    return m;
  });
  return changed ? result : messages;
}

export function appendSystemMessage(
  messages: ChatMessage[],
  content: string,
): ChatMessage[] {
  const last = messages[messages.length - 1];
  if (last?.type === "system" && last.content === content) return messages;
  return [...messages, { type: "system", content }];
}

function resolveLatestPendingPermission(
  messages: ChatMessage[],
  optionId: string,
  fallbackResolvedName: string,
  /**
   * Request id (ACP tool_call_id). When present, exactly target the matching
   * permission so concurrent / out-of-order responses can't accidentally close
   * an unrelated dialog. Falls back to FIFO matching when empty (legacy
   * history events without ids).
   */
  requestId?: string,
): ChatMessage[] {
  let targetIndex = -1;

  if (requestId) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message.type !== "permission" || message.resolved) continue;
      if (message.id === requestId) {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex === -1) return messages;
  } else {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message.type !== "permission" || message.resolved) continue;
      if (message.options.some((option) => option.option_id === optionId)) {
        targetIndex = i;
        break;
      }
      if (targetIndex === -1) {
        targetIndex = i;
      }
    }
  }

  return messages.map((message, index) =>
    index === targetIndex && message.type === "permission"
      ? {
          ...message,
          resolved:
            message.options.find((option) => option.option_id === optionId)
              ?.name ?? fallbackResolvedName,
        }
      : message,
  );
}

export function attachmentFromContent(a: ServerEvent): Attachment {
  return {
    type: a.type === "resource_link" ? "resource" : (a.type as Attachment["type"]),
    data: a.data ?? a.blob ?? a.text ?? "",
    mimeType: a.mime_type ?? "",
    name: a.name ?? a.uri?.split("/").filter(Boolean).pop() ?? "",
    label: a.label ?? a.title ?? a.name ?? "",
    uri: a.uri ?? undefined,
    size: a.size ?? undefined,
    previewUrl: a.type === "image" && a.data
      ? `data:${a.mime_type};base64,${a.data}`
      : undefined,
    ...(typeof a.src === "string" ? { src: a.src } : {}),
  };
}

/** Apply one stored or live event to the messages of a session. */
export function reduceHistoryMessages(
  messages: ChatMessage[],
  msg: ServerEvent,
): ChatMessage[] {
  if (["permission_response", "elicitation_resolved", "elicitation_validation_error", "elicitation_complete"].includes(msg.type)) {
    messages = messages.map((message) => message.type === "subagent" ? { ...message, messages: reduceHistoryMessages(message.messages, msg) } : message);
  }
  switch (msg.type) {
    case "session_ready":
      return resetSubagentActivity(messages);
    case "subagent_update":
    case "subagent_event":
    case "subagent_activity":
    case "session_message":
      return reduceSubagentEvent(messages, msg, reduceHistoryMessages);
    case "plan_document_update":
    case "plan_document_removed":
      return reducePlanDocumentEvent(messages, msg);
    case "session_ended":
      return interruptCompactions(messages, true);
    case "busy":
      return msg.value === false ? interruptCompactions(messages) : messages;
    case "compaction_update":
    case "compaction_summary_chunk":
      return applyCompactionEvent(messages, msg);
    case "call_log": {
      const log = callLogFromEvent(msg);
      return log ? appendCallLog(messages, log) : messages;
    }
    case "session_notice": {
      const notice = sessionNoticeFromEvent(msg);
      return notice ? appendSessionNotice(messages, notice) : messages;
    }
    case "usage_update":
      // A cost closes a stretch of work. For one the Agent started without a
      // prompt it is all an older transcript has to say so.
      return msg.cost && messages.some((m) => m.type === "assistant" && !m.complete)
        ? completeThinking(messages).map((m) => m.type === "assistant" && !m.complete ? { ...m, complete: true } : m)
        : messages;
    case "message_chunk":
    case "message_content_chunk":
    case "thought_chunk":
      return reduceMessageChunk(messages, msg);
    case "v2_message_update":
    case "v2_message_bind":
      return reduceV2Message(messages, msg);
    case "v2_tool_update":
      return reduceV2Tool(messages, msg);
    case "tool_call": {
      const prev = completeThinking(messages);
      if (prev.some((m) => m.type === "tool" && m.id === msg.id)) {
        return prev.map((m) =>
          m.type === "tool" && m.id === msg.id
            ? applyToolCallCreated(m, msg)
            : m,
        );
      }
      const completed = prev.map((m) =>
        m.type === "assistant" && !m.complete ? { ...m, complete: true } : m,
      );
      return [
        ...completed,
        applyToolCallCreated(undefined, msg),
      ];
    }
    case "tool_call_update": {
      const exists = messages.some((m) => m.type === "tool" && m.id === msg.id);
      if (exists) {
        return messages.map((m) =>
          m.type === "tool" && m.id === msg.id
            ? applyToolCallUpdated(m, msg)
            : m,
        );
      }
      // ACP can only construct a missing ToolCall from an update when the
      // required title is present. Keep malformed v1 updates out of the UI;
      // a later complete ToolCall event can still create the item normally.
      if (!canApplyToolCallUpdate(undefined, msg)) {
        return messages;
      }
      return [...messages, applyToolCallUpdated(undefined, msg)];
    }
    case "terminal_output_update":
      return messages.map((message) =>
        message.type === "tool"
          ? applyTerminalOutputUpdate(message, msg)
          : message,
      );
    case "permission_request":
      return [
        ...messages,
        {
          type: "permission",
          id: typeof msg.id === "string" ? msg.id : "",
          description: msg.description,
          title: typeof msg.title === "string" ? msg.title : undefined,
          detail: typeof msg.detail === "string" ? msg.detail : undefined,
          options: msg.options ?? [],
        },
      ];
    case "ask_form": {
      // grove_ask_form MCP tool pushes this directly via AcpUpdate::AskForm.
      // Idempotent on form_id: duplicate broadcasts (e.g. reconnect replay
      // before the history-persistence exclusion takes effect) merge in
      // place instead of stacking pills.
      const formId = typeof msg.form_id === "string" ? msg.form_id : "";
      // Empty form_id can't dedup correctly — the first empty-id form would
      // block every subsequent form. Drop malformed payloads outright.
      if (!formId) return messages;
      if (messages.some((m) => m.type === "ask_form" && m.id === formId)) {
        return messages;
      }
      return [
        ...messages,
        {
          type: "ask_form",
          id: formId,
          definition: msg.definition as AskFormDefinition,
        },
      ];
    }
    case "elicitation_request": {
      const snapshot = msg as AcpElicitationSnapshot & { type: string };
      if (!snapshot.request_id || !snapshot.request || !snapshot.agent_name) return messages;
      const existing = messages.findIndex(
        (message) => message.type === "elicitation" && message.id === snapshot.request_id,
      );
      if (existing >= 0) {
        return messages.map((message, index) =>
          index === existing && message.type === "elicitation"
            ? { ...message, snapshot: { ...snapshot, opened: snapshot.opened || message.snapshot.opened } }
            : message,
        );
      }
      return [...messages, { type: "elicitation", id: snapshot.request_id, snapshot }];
    }
    case "elicitation_resolved":
      return messages.map((message) => {
        if (message.type !== "elicitation" || message.id !== msg.request_id) return message;
        if (msg.action === "accept" && message.snapshot.request.mode === "url") {
          return { ...message, snapshot: { ...message.snapshot, opened: true } };
        }
        return { ...message, resolved: msg.action };
      });
    case "elicitation_validation_error":
      return messages.map((message) =>
        message.type === "elicitation" && message.id === msg.request_id
          ? { ...message, error: msg.message }
          : message,
      );
    case "elicitation_complete":
      return messages.map((message) =>
        message.type === "elicitation"
          && message.snapshot.request.elicitationId === msg.elicitation_id
          ? { ...message, resolved: "complete" }
          : message,
      );
    case "permission_response":
      return resolveLatestPendingPermission(
        messages,
        msg.option_id,
        msg.option_id,
        typeof msg.id === "string" ? msg.id : undefined,
      );
    case "complete":
    case "turn_interrupted": {
      const completed = completeThinking(interruptCompactions(messages));
      const usage: TurnUsageData | undefined = msg.usage
        ? {
            inputTokens: Number(msg.usage.input_tokens) || 0,
            outputTokens: Number(msg.usage.output_tokens) || 0,
            totalTokens: Number(msg.usage.total_tokens) || 0,
            cachedReadTokens:
              msg.usage.cached_read_tokens != null
                ? Number(msg.usage.cached_read_tokens)
                : undefined,
          }
        : undefined;
      const startTs =
        typeof msg.start_ts === "number" ? msg.start_ts : undefined;
      const endTs = typeof msg.end_ts === "number" ? msg.end_ts : undefined;
      let lastAssistant = -1;
      for (let i = completed.length - 1; i >= 0; i--) {
        if (completed[i].type === "user") break;
        const message = completed[i];
        if (message.type === "assistant" && (message.content.trim() || message.blocks?.some((block) => block.type !== "text"))) { lastAssistant = i; break; }
      }
      const completedTurn = completed.map((m, i) =>
        m.type === "assistant" && (i === lastAssistant || !m.complete)
          ? { ...m, complete: true, ...(i === lastAssistant ? { usage, startTs, endTs } : {}) }
          : m,
      );
      return String(msg.stop_reason).toLowerCase() === "refusal"
        ? appendSystemMessage(completedTurn, REFUSAL_CONTEXT_NOTICE)
        : completedTurn;
    }
    case "user_message":
      return reduceUserMessage(messages, msg, msg.attachments?.map(attachmentFromContent) ?? []);
    case "fork_point":
      return reduceForkPoint(messages, msg);
    case "session_rewound":
      return reduceSessionRewound(messages, msg);
    case "user_message_time": {
      let index = messages.length - 1;
      while (index >= 0) {
        const message = messages[index];
        if (message.type === "user" && (!msg.client_message_id || message.clientMessageId === msg.client_message_id)) break;
        index--;
      }
      return typeof msg.sent_at === "number" && index >= 0
        ? messages.map((message, i) => i === index && message.type === "user" ? { ...message, sentAt: msg.sent_at } : message)
        : messages;
    }
    case "terminal_execute":
      return [
        ...messages,
        { type: "user", content: msg.command, terminal: true },
        { type: "terminal_output", chunks: [], exitCode: undefined },
      ];
    case "terminal_chunk": {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].type === "terminal_output") {
          const updated = [...messages];
          const terminalMessage = messages[i] as {
            type: "terminal_output";
            chunks: string[];
            exitCode?: number | null;
          };
          updated[i] = {
            ...terminalMessage,
            chunks: [...terminalMessage.chunks, msg.output],
          };
          return updated;
        }
      }
      return [...messages, { type: "terminal_output", chunks: [msg.output] }];
    }
    case "terminal_complete": {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].type === "terminal_output") {
          const updated = [...messages];
          const terminalMessage = messages[i] as {
            type: "terminal_output";
            chunks: string[];
            exitCode?: number | null;
          };
          updated[i] = { ...terminalMessage, exitCode: msg.exit_code ?? 0 };
          return updated;
        }
      }
      return messages;
    }
    default:
      return messages;
  }
}
