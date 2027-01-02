//! ACP WebSocket handler for Grove Web

use crate::api::device_auth::RevocableWebSocketUpgrade as WebSocketUpgrade;
use crate::radio::{TurnAction, TurnActionKind};
use axum::{
    extract::{
        ws::{Message, WebSocket},
        Path, Query,
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::acp::{
    self, AcpStartConfig, AcpUpdate, ConfigOptionValue, ContentBlockData,
    ElicitationRequestSnapshot, ElicitationResponseData, ElicitationResponseResult,
    PromptCapabilitiesData, QueueMode, QueuedConfig, QueuedMessage, SessionConfigOptionData,
    ToolCallContentData, ToolCallInputData,
};
use crate::storage::{chat_attachments, chat_history, config, tasks, workspace};

/// Client-to-server messages
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ClientMessage {
    Prompt {
        text: String,
        #[serde(default)]
        client_message_id: Option<String>,
        #[serde(default)]
        sent_at: Option<i64>,
        #[serde(default)]
        retry: bool,
        #[serde(default)]
        attachments: Vec<ContentBlockData>,
        #[serde(default)]
        sender: Option<String>,
        #[serde(default)]
        terminal: bool,
        /// Per-prompt config bundle (model / mode / thought_level). Cmd loop applies
        /// it BEFORE the prompt; replaces the old standalone SetMode/SetModel/
        /// SetThoughtLevel client messages.
        #[serde(default)]
        config: Option<QueuedConfig>,
    },
    Cancel,
    /// Send everything this Subagent does from now on. Answered with
    /// `subagent_watching`; what came before is in its history.
    WatchSubagent {
        session_id: String,
    },
    UnwatchSubagent {
        session_id: String,
    },
    CancelSubagent {
        session_id: String,
    },
    /// Cancel one listed piece of background work (`kind` as the list gives it).
    CancelBackground {
        kind: String,
        id: String,
    },
    /// Explicitly kill the ACP session
    Kill,
    /// Respond to a permission request. `id` is the request id (ACP tool_call_id)
    /// so the server can verify the response targets the live pending tx and not
    /// a stale dialog the frontend was still rendering from history.
    PermissionResponse {
        #[serde(default)]
        id: String,
        option_id: String,
    },
    ElicitationResponse {
        id: String,
        #[serde(flatten)]
        response: ElicitationResponseData,
    },
    AskFormResolved {
        id: String,
    },
    /// Add a message to the pending queue
    QueueMessage {
        text: String,
        #[serde(default)]
        client_message_id: Option<String>,
        #[serde(default)]
        sent_at: Option<i64>,
        #[serde(default)]
        retry: bool,
        #[serde(default)]
        attachments: Vec<ContentBlockData>,
        /// Per-message config bundle captured at the moment the user clicked
        /// queue. Front-end snapshots the dropdowns it currently shows so a
        /// later model/mode switch during the busy turn doesn't retroactively
        /// rewrite this queued message's settings. Old clients that don't
        /// send the field fall back to a server-side snapshot of the agent's
        /// current state (legacy behaviour).
        #[serde(default)]
        config: Option<QueuedConfig>,
    },
    /// Remove a queued message by its stable id (assigned by the server when
    /// the message was enqueued, surfaced in `QueueUpdate.messages[].id`).
    /// 用 id 而非 index 是为了在编辑/删除请求往返期间,即使队首被 drain 也能
    /// 精确定位用户原本想动的那条消息(找不到 → MessageGone 通知前端)。
    DequeueMessage {
        id: String,
    },
    /// Edit a queued message by id. Same id semantics as DequeueMessage.
    UpdateQueuedMessage {
        id: String,
        text: String,
        /// Omitted by older clients, which edit text without changing attachments.
        #[serde(default)]
        attachments: Option<Vec<ContentBlockData>>,
        #[serde(default)]
        edit_id: Option<String>,
    },
    /// Clear all pending messages
    ClearQueue,
    /// 暂停队列 auto-send（用户正在编辑某条排队消息）
    PauseQueue,
    /// 恢复队列 auto-send（用户结束/取消编辑排队消息）
    ResumeQueue,
    /// 设置队列合并发送模式（Separate / Compact）
    SetQueueMode {
        mode: QueueMode,
    },
    /// React to a message a Buddy sent with `say`; no emoji takes the reaction back.
    React {
        message_id: String,
        #[serde(default)]
        emoji: Option<String>,
    },
    /// Execute a terminal command directly (Shell mode, bypasses AI)
    TerminalExecute {
        command: String,
    },
    /// Kill a running user terminal command
    TerminalKill,
    /// 用户在 AuthRequired 横幅上点击登录按钮。method_id 来自前端从
    /// `auth_required` server message 拿到的同名字段,原样回传。
    Authenticate {
        method_id: String,
    },
    /// Agent 没有声明认证方法时，用户在外部完成登录后重试原请求。
    RetryAuthentication,
    /// Agent 声明 auth.logout capability 时，调用 ACP v1 logout。
    Logout,
    SetMode {
        mode_id: String,
    },
    SetConfigOption {
        config_id: String,
        value: ConfigOptionValue,
    },
    /// Frontend-owned Session Agent Voice state. It is persisted in browser
    /// localStorage and mirrored into the application-level voice runtime.
    AgentVoiceState {
        enabled: bool,
        #[serde(default)]
        profile_id: Option<String>,
        /// Socket reconnects restore delivery routing without changing the
        /// Agent's instructions. Only an explicit UI state change sets this.
        #[serde(default)]
        notify_agent: bool,
    },
}

/// Server-to-client messages (serialized AcpUpdate)
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMessage {
    BackgroundWork {
        items: Vec<crate::acp::BackgroundItem>,
    },
    ForkPoint {
        cursor_id: String,
        available: bool,
        rewind: bool,
        end: bool,
    },
    SessionRewound {
        cursor_id: String,
        placed: bool,
    },
    PromptSuggestions {
        suggestions: Vec<String>,
    },
    SubagentUpdate {
        #[serde(flatten)]
        update: crate::acp::SubagentUpdateData,
    },
    SubagentEvent {
        session_id: String,
        event: Box<ServerMessage>,
        #[serde(skip_serializing_if = "Option::is_none")]
        seq: Option<u64>,
    },
    /// What a Subagent nobody has open is doing, for its card.
    SubagentActivity {
        session_id: String,
        text: String,
        /// Goes on with the text of the activity before it.
        append: bool,
    },
    /// From here on this connection gets every event of the Subagent.
    SubagentWatching {
        session_id: String,
    },
    SessionMessage {
        id: String,
        sender: Option<String>,
        recipient: Option<String>,
        #[serde(
            skip_serializing_if = "agent_client_protocol::schema::MaybeUndefined::is_undefined"
        )]
        content: agent_client_protocol::schema::MaybeUndefined<Vec<ContentBlockData>>,
        append: bool,
    },
    SessionReady {
        session_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        protocol_version: Option<u8>,
        agent_name: String,
        agent_version: String,
        mcp_warnings: Vec<crate::acp::McpWarning>,
        available_modes: Vec<ModeOption>,
        current_mode_id: Option<String>,
        available_models: Vec<ModelOption>,
        current_model_id: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        available_thought_levels: Vec<ThoughtLevelOption>,
        #[serde(skip_serializing_if = "Option::is_none")]
        current_thought_level_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        thought_level_config_id: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        config_options: Vec<SessionConfigOptionData>,
        uses_config_options: bool,
        prompt_capabilities: PromptCapabilitiesData,
        /// agent 是否声明了 `session.fork` 能力 — 前端据此显示 Fork 按钮
        fork_capable: bool,
        /// Messages sent while the agent works join the running turn.
        steering_capable: bool,
        import_capable: bool,
        delete_capable: bool,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        auth_methods: Vec<AuthMethodMsg>,
        logout_capable: bool,
    },
    ConfigOptionsUpdate {
        config_options: Vec<SessionConfigOptionData>,
    },
    ConfigOptionError {
        config_id: String,
        message: String,
    },
    PromptStarted {
        message_ids: Vec<String>,
    },
    UserMessageTime {
        sent_at: i64,
        client_message_id: Option<String>,
    },
    QuietTurn {
        reason: String,
    },
    BuddyReaction {
        message_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        emoji: Option<String>,
    },
    BuddyLook {
        #[serde(skip_serializing_if = "Option::is_none")]
        before: Option<String>,
        after: String,
    },
    BuddySay {
        id: String,
        #[serde(skip_serializing_if = "String::is_empty")]
        text: String,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        choices: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        react: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        card: Option<crate::acp::BuddyCard>,
    },
    TurnInterrupted {
        start_ts: i64,
        end_ts: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<crate::acp::TurnUsage>,
    },
    InputAccepted {
        client_message_id: String,
    },
    InputRejected {
        client_message_id: String,
        message: String,
    },
    PromptCompleted {
        message_ids: Vec<String>,
        stop_reason: String,
    },
    PromptFailed {
        message_ids: Vec<String>,
        message: String,
    },
    MessageChunk {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
        text: String,
    },
    MessageContentChunk {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
        content: ContentBlockData,
    },
    V2MessageUpdate {
        update: agent_client_protocol::v2::schema::SessionUpdate,
    },
    V2MessageBind {
        client_message_id: String,
        message_id: String,
    },
    V2ToolUpdate {
        update: agent_client_protocol::v2::schema::SessionUpdate,
    },
    ThoughtChunk {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
        text: String,
    },
    ToolCall {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        content: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        input: Vec<ToolCallInputData>,
        #[serde(skip_serializing_if = "Option::is_none")]
        output: Option<Vec<ToolCallContentData>>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        locations: Vec<LocationMsg>,
    },
    ToolCallUpdate {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        status: String,
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        input: Option<Vec<ToolCallInputData>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        output: Option<Vec<ToolCallContentData>>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        locations: Vec<LocationMsg>,
        locations_replace: bool,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        protocol_v1: bool,
    },
    TerminalOutputUpdate {
        terminal_id: String,
        output: String,
        truncated: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        exit_status: Option<crate::acp::TerminalExitStatusData>,
        command: Option<String>,
        cwd: Option<String>,
    },
    PermissionRequest {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        description: String,
        options: Vec<PermOptionMsg>,
    },
    /// Structured form pushed from the backend's `ask_form` MCP tool. Carries
    /// the full form definition inline; frontend renders a FormPill from it.
    /// Mirrors `AcpUpdate::AskForm` on the wire.
    AskForm {
        form_id: String,
        definition: crate::agent_graph::ask_form::AskFormInput,
    },
    ElicitationRequest {
        #[serde(flatten)]
        snapshot: ElicitationRequestSnapshot,
    },
    ElicitationResolved {
        request_id: String,
        action: String,
    },
    ElicitationValidationError {
        request_id: String,
        message: String,
    },
    ElicitationComplete {
        elicitation_id: String,
    },
    PermissionResponse {
        id: String,
        option_id: String,
    },
    Complete {
        stop_reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<crate::acp::TurnUsage>,
        #[serde(skip_serializing_if = "Option::is_none")]
        start_ts: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        end_ts: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cost: Option<crate::acp::UsageCost>,
    },
    Busy {
        value: bool,
    },
    Error {
        message: String,
    },
    CompactionUpdate {
        #[serde(flatten)]
        update: crate::acp::CompactionUpdateData,
    },
    CompactionSummaryChunk {
        id: String,
        content: ContentBlockData,
        #[serde(skip_serializing_if = "Option::is_none")]
        metadata: Option<serde_json::Value>,
    },
    SessionNotice {
        severity: String,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
    },
    CallLog {
        started_at: i64,
        ended_at: i64,
        lines: Vec<acp::CallLogLine>,
        requests: Vec<acp::CallLogRequest>,
        conversation_id: String,
    },
    UserMessage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        client_message_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<ContentBlockData>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sender: Option<String>,
        /// Grove's name for `sender`, when the message doesn't carry one.
        #[serde(skip_serializing_if = "Option::is_none")]
        sender_name: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        terminal: bool,
    },
    /// Session is owned by another process (read-only observation mode)
    RemoteSession {
        owner_pid: u32,
        agent_name: String,
        /// Which Grove that is; none when it doesn't say.
        #[serde(skip_serializing_if = "Option::is_none")]
        owner: Option<acp::owner::SessionOwner>,
    },
    ModeChanged {
        mode_id: String,
    },
    ModelChanged {
        model_id: String,
    },
    ThoughtLevelsUpdate {
        #[serde(skip_serializing_if = "Vec::is_empty")]
        available: Vec<ThoughtLevelOption>,
        #[serde(skip_serializing_if = "Option::is_none")]
        current: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        config_id: Option<String>,
    },
    PlanUpdate {
        entries: Vec<PlanEntryMsg>,
    },
    PlanDocumentUpdate {
        plan: acp::PlanDocument,
    },
    PlanDocumentRemoved {
        plan_id: String,
    },
    AvailableCommands {
        commands: Vec<CommandMsg>,
    },
    QueueUpdate {
        messages: Vec<QueuedMessage>,
    },
    /// 前端通过 id 请求 edit/delete pending 消息,但该 id 已不在队列(通常是
    /// 网络往返期间被 drain 出去发给了 agent)。前端收到后应关闭编辑态并
    /// 提示用户"消息已发送,无法编辑"。
    QueueMessageGone {
        id: String,
    },
    QueueEditResult {
        id: String,
        edit_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    PlanFileUpdate {
        path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        content: Option<String>,
    },
    SessionEnded,
    /// This socket fell behind and skipped updates. Busy and the queue follow
    /// it with their live values; the client reloads history for the rest.
    HistoryGap,
    /// 用户直接执行终端命令（Shell 模式）
    TerminalExecute {
        command: String,
    },
    /// 终端输出片段
    TerminalChunk {
        output: String,
    },
    /// 终端命令执行完成
    TerminalComplete {
        exit_code: Option<i32>,
    },
    /// Pre-spawn UI hint — see `AcpUpdate::ConnectPhase`.
    ConnectPhase {
        phase: String,
    },
    /// Context window usage update — see `AcpUpdate::UsageUpdate`.
    UsageUpdate {
        used: u64,
        size: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        cost: Option<crate::acp::UsageCost>,
    },
    /// agent 通过 -32000 报需登录。`methods` 是 agent 在 initialize 时声明的
    /// 全部登录方法 — 前端为每个渲染一个按钮,用户点哪个就用哪个 method_id
    /// 走 ClientMessage::Authenticate 回传。空数组表示 agent 没声明任何方法,
    /// UI 显示提示让用户在终端里用 agent 自己的 CLI 登录。
    AuthRequired {
        #[serde(skip_serializing_if = "Vec::is_empty")]
        methods: Vec<AuthMethodMsg>,
        #[serde(skip_serializing_if = "Option::is_none")]
        agent_name: Option<String>,
    },
    /// authenticate 调用成功。前端把 banner 状态切到"登录成功,正在重试...",
    /// 后续会自动收到原 prompt 的 UserMessage / Busy 流。
    AuthSucceeded,
    /// authenticate 调用失败。前端恢复认证面板供用户重试。
    AuthFailed {
        message: String,
    },
    AuthLoggedOut,
}

#[derive(Debug, Serialize, Clone)]
struct AuthMethodMsg {
    #[serde(rename = "type")]
    kind: acp::AuthMethodKind,
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
struct ModeOption {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
struct ModelOption {
    id: String,
    name: String,
}

#[derive(Debug, Serialize, Clone)]
struct ThoughtLevelOption {
    id: String,
    name: String,
}

#[derive(Debug, Serialize, Clone)]
struct PlanEntryMsg {
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    priority: Option<String>,
    status: String,
}

#[derive(Debug, Serialize, Clone)]
struct CommandMsg {
    name: String,
    description: String,
    input_hint: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
struct LocationMsg {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
}

#[derive(Debug, Serialize, Clone)]
struct PermOptionMsg {
    option_id: String,
    name: String,
    kind: String,
}

#[derive(Debug, Deserialize)]
pub struct UploadAttachmentRequest {
    name: String,
    #[serde(default)]
    mime_type: Option<String>,
    data: String,
}

// Allow a 100 MiB file plus base64 expansion and JSON metadata.
pub const CHAT_ATTACHMENT_MAX_BYTES: usize = 100 * 1024 * 1024;
pub const CHAT_ATTACHMENT_BODY_LIMIT: usize =
    CHAT_ATTACHMENT_MAX_BYTES.div_ceil(3) * 4 + 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct UploadAttachmentResponse {
    r#type: String,
    uri: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime_type: Option<String>,
    size: i64,
}

impl From<AcpUpdate> for ServerMessage {
    fn from(update: AcpUpdate) -> Self {
        match update {
            AcpUpdate::SubagentUpdate { update } => Self::SubagentUpdate { update },
            AcpUpdate::BackgroundWork { items } => Self::BackgroundWork { items },
            AcpUpdate::ForkPoint {
                cursor_id,
                available,
                rewind,
                end,
                session_id: _,
            } => Self::ForkPoint {
                cursor_id,
                available,
                rewind,
                end,
            },
            AcpUpdate::SessionRewound { cursor_id, placed } => {
                Self::SessionRewound { cursor_id, placed }
            }
            AcpUpdate::PromptSuggestions { suggestions } => Self::PromptSuggestions { suggestions },
            AcpUpdate::SubagentEvent {
                session_id,
                event,
                seq,
            } => Self::SubagentEvent {
                session_id,
                event: Box::new((*event).into()),
                seq,
            },
            AcpUpdate::SessionMessage {
                id,
                sender,
                recipient,
                content,
                append,
            } => Self::SessionMessage {
                id,
                sender,
                recipient,
                content,
                append,
            },
            AcpUpdate::SessionReady {
                session_id,
                protocol_version,
                agent_name,
                agent_version,
                mcp_warnings,
                available_modes,
                mode_descriptions,
                current_mode_id,
                available_models,
                current_model_id,
                available_thought_levels,
                current_thought_level_id,
                thought_level_config_id,
                config_options,
                uses_config_options,
                prompt_capabilities,
                fork_capable,
                steering_capable,
                import_capable,
                delete_capable,
                auth_methods,
                logout_capable,
            } => ServerMessage::SessionReady {
                session_id,
                protocol_version,
                agent_name,
                agent_version,
                mcp_warnings,
                available_modes: available_modes
                    .into_iter()
                    .map(|(id, name)| ModeOption {
                        description: mode_descriptions.get(&id).cloned(),
                        id,
                        name,
                    })
                    .collect(),
                current_mode_id,
                available_models: available_models
                    .into_iter()
                    .map(|(id, name)| ModelOption { id, name })
                    .collect(),
                current_model_id,
                available_thought_levels: available_thought_levels
                    .into_iter()
                    .map(|(id, name)| ThoughtLevelOption { id, name })
                    .collect(),
                current_thought_level_id,
                thought_level_config_id,
                config_options,
                uses_config_options,
                prompt_capabilities,
                fork_capable,
                steering_capable,
                import_capable,
                delete_capable,
                auth_methods: auth_methods
                    .into_iter()
                    .map(|method| AuthMethodMsg {
                        kind: method.kind,
                        id: method.id,
                        name: method.name,
                        description: method.description,
                    })
                    .collect(),
                logout_capable,
            },
            AcpUpdate::ConfigOptionsUpdate { config_options } => {
                ServerMessage::ConfigOptionsUpdate { config_options }
            }
            AcpUpdate::ConfigOptionError { config_id, message } => {
                ServerMessage::ConfigOptionError { config_id, message }
            }
            AcpUpdate::PromptStarted { message_ids } => {
                ServerMessage::PromptStarted { message_ids }
            }
            AcpUpdate::UserMessageTime {
                sent_at,
                client_message_id,
            } => ServerMessage::UserMessageTime {
                sent_at,
                client_message_id,
            },
            AcpUpdate::QuietTurn { reason } => ServerMessage::QuietTurn { reason },
            AcpUpdate::BuddyReaction { message_id, emoji } => {
                ServerMessage::BuddyReaction { message_id, emoji }
            }
            AcpUpdate::BuddyLook { before, after } => ServerMessage::BuddyLook { before, after },
            AcpUpdate::BuddySay {
                id,
                text,
                choices,
                react,
                card,
            } => ServerMessage::BuddySay {
                id,
                text,
                choices,
                react,
                card,
            },
            AcpUpdate::TurnInterrupted {
                start_ts,
                end_ts,
                usage,
            } => ServerMessage::TurnInterrupted {
                start_ts,
                end_ts,
                usage,
            },
            AcpUpdate::InputAccepted { client_message_id } => {
                ServerMessage::InputAccepted { client_message_id }
            }
            AcpUpdate::InputRejected {
                client_message_id,
                message,
            } => ServerMessage::InputRejected {
                client_message_id,
                message,
            },
            AcpUpdate::PromptCompleted {
                message_ids,
                stop_reason,
            } => ServerMessage::PromptCompleted {
                message_ids,
                stop_reason,
            },
            AcpUpdate::PromptFailed {
                message_ids,
                message,
            } => ServerMessage::PromptFailed {
                message_ids,
                message,
            },
            AcpUpdate::MessageChunk { text, message_id } => {
                ServerMessage::MessageChunk { text, message_id }
            }
            AcpUpdate::MessageContentChunk {
                content,
                message_id,
            } => ServerMessage::MessageContentChunk {
                content,
                message_id,
            },
            AcpUpdate::V2MessageUpdate { update } => ServerMessage::V2MessageUpdate { update },
            AcpUpdate::V2MessageBind {
                client_message_id,
                message_id,
            } => ServerMessage::V2MessageBind {
                client_message_id,
                message_id,
            },
            AcpUpdate::V2ToolUpdate { update } => ServerMessage::V2ToolUpdate { update },
            AcpUpdate::ThoughtChunk { text, message_id } => {
                ServerMessage::ThoughtChunk { text, message_id }
            }
            AcpUpdate::ToolCall {
                id,
                title,
                locations,
                raw_input,
                ..
            } => ServerMessage::ToolCall {
                id,
                name: None,
                title,
                kind: None,
                status: None,
                content: None,
                input: acp::tool_input_to_data(raw_input.as_ref()),
                output: None,
                locations: locations
                    .into_iter()
                    .map(|(path, line)| LocationMsg { path, line })
                    .collect(),
            },
            AcpUpdate::ToolCallUpdate {
                id,
                status,
                content,
                locations,
                raw_input,
            } => ServerMessage::ToolCallUpdate {
                id,
                name: None,
                title: None,
                kind: None,
                status,
                content,
                input: raw_input
                    .as_ref()
                    .map(|value| acp::tool_input_to_data(Some(value))),
                output: None,
                locations: locations
                    .into_iter()
                    .map(|(path, line)| LocationMsg { path, line })
                    .collect(),
                locations_replace: false,
                protocol_v1: false,
            },
            AcpUpdate::ToolCallV1 {
                id,
                name,
                title,
                kind,
                status,
                content,
                input,
                output,
                legacy_raw_input,
                legacy_raw_output,
                locations,
                ..
            } => {
                let input = if input.is_empty() {
                    acp::tool_input_to_data(legacy_raw_input.as_ref())
                } else {
                    input
                };
                let output = if output.is_empty() {
                    acp::legacy_tool_output_to_data(None, legacy_raw_output.as_ref())
                        .unwrap_or(output)
                } else {
                    output
                };
                ServerMessage::ToolCall {
                    id,
                    name,
                    title,
                    kind: Some(kind),
                    status: Some(status),
                    content,
                    input,
                    output: Some(output),
                    locations: locations
                        .into_iter()
                        .map(|(path, line)| LocationMsg { path, line })
                        .collect(),
                }
            }
            AcpUpdate::ToolCallUpdateV1 {
                id,
                name,
                title,
                kind,
                status,
                output,
                display_content,
                locations,
                input,
                legacy_raw_input,
                legacy_raw_output,
                legacy_content,
            } => {
                let input = input.or_else(|| {
                    legacy_raw_input
                        .as_ref()
                        .map(|value| acp::tool_input_to_data(Some(value)))
                });
                let output = output.or_else(|| {
                    acp::legacy_tool_output_to_data(
                        legacy_content.as_ref(),
                        legacy_raw_output.as_ref(),
                    )
                });
                ServerMessage::ToolCallUpdate {
                    id,
                    name,
                    title,
                    kind,
                    status: status.unwrap_or_default(),
                    content: display_content,
                    input,
                    output,
                    locations_replace: locations.is_some(),
                    protocol_v1: true,
                    locations: locations
                        .unwrap_or_default()
                        .into_iter()
                        .map(|(path, line)| LocationMsg { path, line })
                        .collect(),
                }
            }
            AcpUpdate::PermissionRequest {
                id,
                title,
                detail,
                description,
                options,
                ..
            } => ServerMessage::PermissionRequest {
                id,
                title,
                detail,
                description,
                options: options
                    .into_iter()
                    .map(|o| PermOptionMsg {
                        option_id: o.option_id,
                        name: o.name,
                        kind: o.kind,
                    })
                    .collect(),
            },
            AcpUpdate::PermissionResponse { id, option_id } => {
                ServerMessage::PermissionResponse { id, option_id }
            }
            AcpUpdate::AskForm {
                form_id,
                definition,
            } => ServerMessage::AskForm {
                form_id,
                definition,
            },
            AcpUpdate::ElicitationRequest { snapshot } => {
                ServerMessage::ElicitationRequest { snapshot }
            }
            AcpUpdate::ElicitationResolved { request_id, action } => {
                ServerMessage::ElicitationResolved { request_id, action }
            }
            AcpUpdate::ElicitationValidationError {
                request_id,
                message,
            } => ServerMessage::ElicitationValidationError {
                request_id,
                message,
            },
            AcpUpdate::ElicitationComplete { elicitation_id } => {
                ServerMessage::ElicitationComplete { elicitation_id }
            }
            AcpUpdate::Complete {
                stop_reason,
                usage,
                start_ts,
                end_ts,
                cost,
            } => ServerMessage::Complete {
                stop_reason,
                usage,
                start_ts,
                end_ts,
                cost,
            },
            AcpUpdate::Busy { value } => ServerMessage::Busy { value },
            AcpUpdate::Error { message } => ServerMessage::Error { message },
            AcpUpdate::CompactionUpdate { update } => ServerMessage::CompactionUpdate { update },
            AcpUpdate::CompactionSummaryChunk {
                id,
                content,
                metadata,
            } => ServerMessage::CompactionSummaryChunk {
                id,
                content,
                metadata,
            },
            AcpUpdate::SessionNotice {
                severity,
                title,
                description,
            } => ServerMessage::SessionNotice {
                severity,
                title,
                description,
            },
            AcpUpdate::CallLog {
                started_at,
                ended_at,
                lines,
                requests,
                conversation_id,
            } => ServerMessage::CallLog {
                started_at,
                ended_at,
                lines,
                requests,
                conversation_id,
            },
            AcpUpdate::UserMessage {
                text,
                message_id,
                client_message_id,
                attachments,
                sender,
                terminal,
            } => ServerMessage::UserMessage {
                text,
                message_id,
                client_message_id,
                attachments,
                sender_name: sender.as_deref().and_then(crate::grove_meta::sender_name),
                sender,
                terminal,
            },
            AcpUpdate::ModeChanged { mode_id } => ServerMessage::ModeChanged { mode_id },
            AcpUpdate::ModelChanged { model_id } => ServerMessage::ModelChanged { model_id },
            AcpUpdate::ThoughtLevelsUpdate {
                available,
                current,
                config_id,
            } => ServerMessage::ThoughtLevelsUpdate {
                available: available
                    .into_iter()
                    .map(|(id, name)| ThoughtLevelOption { id, name })
                    .collect(),
                current,
                config_id,
            },
            AcpUpdate::PlanDocumentUpdate { plan } => ServerMessage::PlanDocumentUpdate { plan },
            AcpUpdate::PlanDocumentRemoved { plan_id } => {
                ServerMessage::PlanDocumentRemoved { plan_id }
            }
            AcpUpdate::PlanUpdate { entries } => ServerMessage::PlanUpdate {
                entries: entries
                    .into_iter()
                    .map(|e| PlanEntryMsg {
                        content: e.content,
                        priority: e.priority,
                        status: e.status,
                    })
                    .collect(),
            },
            AcpUpdate::AvailableCommands { commands } => ServerMessage::AvailableCommands {
                commands: commands
                    .into_iter()
                    .map(|c| CommandMsg {
                        name: c.name,
                        description: c.description,
                        input_hint: c.input_hint,
                    })
                    .collect(),
            },
            AcpUpdate::QueueUpdate { messages } => ServerMessage::QueueUpdate { messages },
            AcpUpdate::QueueMessageGone { id } => ServerMessage::QueueMessageGone { id },
            AcpUpdate::QueueEditResult { id, edit_id, error } => {
                ServerMessage::QueueEditResult { id, edit_id, error }
            }
            AcpUpdate::PlanFileUpdate { path, content } => {
                ServerMessage::PlanFileUpdate { path, content }
            }
            AcpUpdate::SessionEnded => ServerMessage::SessionEnded,
            AcpUpdate::TerminalExecute { command } => ServerMessage::TerminalExecute { command },
            AcpUpdate::TerminalChunk { output } => ServerMessage::TerminalChunk { output },
            AcpUpdate::TerminalComplete { exit_code } => {
                ServerMessage::TerminalComplete { exit_code }
            }
            AcpUpdate::TerminalOutputUpdate {
                terminal_id,
                output,
                truncated,
                exit_status,
            } => ServerMessage::TerminalOutputUpdate {
                terminal_id,
                output,
                truncated,
                exit_status,
                command: None,
                cwd: None,
            },
            AcpUpdate::V2TerminalOutputUpdate {
                terminal_id,
                output,
                truncated,
                exit_status,
                command,
                cwd,
                ..
            } => ServerMessage::TerminalOutputUpdate {
                terminal_id,
                output,
                truncated,
                exit_status,
                command,
                cwd,
            },
            AcpUpdate::ConnectPhase { phase } => ServerMessage::ConnectPhase { phase },
            AcpUpdate::UsageUpdate { used, size, cost } => {
                ServerMessage::UsageUpdate { used, size, cost }
            }
            AcpUpdate::AuthRequired {
                methods,
                agent_name,
            } => ServerMessage::AuthRequired {
                methods: methods
                    .into_iter()
                    .map(|m| AuthMethodMsg {
                        kind: m.kind,
                        id: m.id,
                        name: m.name,
                        description: m.description,
                    })
                    .collect(),
                agent_name,
            },
            AcpUpdate::AuthSucceeded => ServerMessage::AuthSucceeded,
            AcpUpdate::AuthFailed { message } => ServerMessage::AuthFailed { message },
            AcpUpdate::AuthLoggedOut => ServerMessage::AuthLoggedOut,
        }
    }
}

/// Handle the ACP WebSocket connection
async fn handle_acp_ws(
    socket: WebSocket,
    session_key: String,
    config: AcpStartConfig,
    attach_only: bool,
) {
    let (mut ws_sender, mut ws_receiver) = socket.split();

    // Check if we're reattaching to an existing session
    let initial_handle = acp::get_session_handle(&session_key);
    let is_existing = initial_handle.is_some();
    if attach_only && !is_existing {
        let msg = ServerMessage::Error {
            message: "No live ACP session to refresh. Use Reconnect to start it again.".into(),
        };
        if let Ok(json) = serde_json::to_string(&msg) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
        return;
    }
    let should_cancel_replayed_unresolved_events = !is_existing
        && config.chat_id.as_ref().is_some_and(|chat_id| {
            tasks::get_chat_session(&config.project_key, &config.task_id, chat_id)
                .ok()
                .flatten()
                .and_then(|chat| chat.acp_session_id)
                .is_some()
        });

    // Guard: if session is owned by another process, notify frontend for read-only mode
    if !is_existing {
        if let Some(ref chat_id) = config.chat_id {
            let session_key_check =
                format!("{}:{}:{}", config.project_key, config.task_id, chat_id);
            if let Some(acp::SessionAccess::Remote { sock_path, .. }) = acp::discover_session(
                &config.project_key,
                &config.task_id,
                chat_id,
                &session_key_check,
            ) {
                // Read session metadata for owner info
                let metadata =
                    acp::read_session_metadata(&config.project_key, &config.task_id, chat_id);
                let msg = ServerMessage::RemoteSession {
                    owner_pid: metadata.as_ref().map(|m| m.pid).unwrap_or(0),
                    agent_name: metadata
                        .as_ref()
                        .map(|m| m.agent_name.clone())
                        .unwrap_or_else(|| "Unknown".to_string()),
                    owner: acp::owner::ask(&sock_path).await.map(|(owner, _)| owner),
                };
                if let Ok(json) = serde_json::to_string(&msg) {
                    let _ = ws_sender.send(Message::Text(json.into())).await;
                }
                return;
            }
        }
    }

    // Cancel unresolved events for new sessions
    if !is_existing {
        if let Some(ref chat_id) = config.chat_id {
            if should_cancel_replayed_unresolved_events {
                let _ = crate::storage::chat_history::cancel_unresolved_events(
                    &config.project_key,
                    &config.task_id,
                    chat_id,
                );
            }
        }
    }

    // History is loaded by the frontend via HTTP GET /history (separate path).
    // WS only handles real-time events going forward.

    // Snapshot fields we still need after config/session_key are moved into
    // get_or_start_session — including for the diagnostic logging further
    // down in this function.
    let history_project_key = config.project_key.clone();
    let history_task_id = config.task_id.clone();
    let history_chat_id = config.chat_id.clone();

    // Get or start ACP session (thread managed by acp module)
    let (handle, mut update_rx, _observer) = loop {
        let session = if attach_only {
            acp::get_session_handle(&session_key)
                .map(|handle| {
                    let rx = handle.subscribe();
                    (handle, rx)
                })
                .ok_or_else(|| {
                    crate::error::GroveError::Session(
                        "No live ACP session to refresh. Use Reconnect to start it again.".into(),
                    )
                })
        } else {
            acp::get_or_start_session(session_key.clone(), config.clone()).await
        };
        let attached = match session {
            Ok((handle, rx)) => match handle.attach_observer() {
                Ok(observer) => Ok((handle, rx, observer)),
                Err(_) if !attach_only => {
                    // Retirement won admission. Wait for cleanup before the
                    // normal single-flight start path restores this session.
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    continue;
                }
                Err(error) => Err(error),
            },
            Err(error) => Err(error),
        };
        match attached {
            Ok(attached) => break attached,
            Err(e) => {
                let msg = ServerMessage::Error {
                    message: format!("Failed to start ACP session: {}", e),
                };
                if let Ok(json) = serde_json::to_string(&msg) {
                    let _ = ws_sender.send(Message::Text(json.into())).await;
                }
                return;
            }
        }
    };

    // A retiring owner may have been replaced while we awaited admission.
    let is_existing = initial_handle
        .as_ref()
        .is_some_and(|existing| std::sync::Arc::ptr_eq(existing, &handle));

    // For existing sessions, construct SessionReady from metadata so frontend can interact.
    // History is already loaded via HTTP.
    if is_existing {
        // Reconnect 时 agent 还卡在 -32000 等登录:跳过假 SessionReady,
        // 改发 AuthRequired 让前端继续显示 banner。否则前端误以为已 Connected,
        // 用户发的 prompt 会落进 inner auth-wait loop 被静默丢弃。
        let pending_auth_snapshot = handle.pending_auth.lock().ok().and_then(|s| s.clone());
        let auth_pending = pending_auth_snapshot.is_some();
        if let Some(pending) = pending_auth_snapshot {
            let msg = ServerMessage::AuthRequired {
                methods: pending
                    .methods
                    .into_iter()
                    .map(|m| AuthMethodMsg {
                        kind: m.kind,
                        id: m.id,
                        name: m.name,
                        description: m.description,
                    })
                    .collect(),
                agent_name: pending.agent_name,
            };
            if let Ok(json) = serde_json::to_string(&msg) {
                let _ = ws_sender.send(Message::Text(json.into())).await;
            }
            // 保留 ws_sender / receiver 走主消息循环,不 return — 用户点登录的
            // ClientMessage::Authenticate 仍要进 cmd 通道。session/new 还没成功,
            // 后续 SessionReady / AvailableCommands 拉取也跳过。
        }
        let meta = (|| {
            let (persist_proj, persist_tsk, persist_cid) = handle.persist_info();
            let cid = persist_cid?;
            acp::read_session_metadata(&persist_proj, &persist_tsk, &cid)
        })();
        let meta_msg = meta
            .clone()
            .map(|meta| {
                let info = handle.agent_info.read().ok().and_then(|i| i.clone());
                let (sid, _name, _ver) = info.unwrap_or_default();
                ServerMessage::SessionReady {
                    session_id: sid,
                    protocol_version: match handle
                        .protocol_version
                        .load(std::sync::atomic::Ordering::Relaxed)
                    {
                        1 => Some(1),
                        2 => Some(2),
                        _ => None,
                    },
                    agent_name: meta.agent_name,
                    agent_version: meta.agent_version,
                    mcp_warnings: handle.mcp_warnings.lock().unwrap().clone(),
                    available_modes: meta
                        .available_modes
                        .iter()
                        .cloned()
                        .map(|(id, name)| ModeOption {
                            description: meta.mode_descriptions.get(&id).cloned(),
                            id,
                            name,
                        })
                        .collect(),
                    current_mode_id: meta.current_mode_id,
                    available_models: meta
                        .available_models
                        .into_iter()
                        .map(|(id, name)| ModelOption { id, name })
                        .collect(),
                    current_model_id: meta.current_model_id,
                    available_thought_levels: meta
                        .available_thought_levels
                        .into_iter()
                        .map(|(id, name)| ThoughtLevelOption { id, name })
                        .collect(),
                    current_thought_level_id: meta.current_thought_level_id,
                    thought_level_config_id: meta.thought_level_config_id,
                    config_options: meta.config_options,
                    uses_config_options: meta.uses_config_options,
                    prompt_capabilities: meta.prompt_capabilities,
                    fork_capable: handle
                        .fork_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    steering_capable: handle
                        .steering_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    import_capable: handle
                        .import_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    delete_capable: handle
                        .delete_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    auth_methods: handle
                        .auth_methods
                        .lock()
                        .map(|methods| {
                            methods
                                .iter()
                                .map(|method| AuthMethodMsg {
                                    kind: method.kind,
                                    id: method.id.clone(),
                                    name: method.name.clone(),
                                    description: method.description.clone(),
                                })
                                .collect()
                        })
                        .unwrap_or_default(),
                    logout_capable: handle
                        .logout_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                }
            })
            .unwrap_or_else(|| {
                // Fallback: metadata missing or corrupt — send minimal SessionReady with defaults
                let info = handle.agent_info.read().ok().and_then(|i| i.clone());
                let (sid, name, ver) = info.unwrap_or_default();
                ServerMessage::SessionReady {
                    session_id: sid,
                    protocol_version: match handle
                        .protocol_version
                        .load(std::sync::atomic::Ordering::Relaxed)
                    {
                        1 => Some(1),
                        2 => Some(2),
                        _ => None,
                    },
                    agent_name: name,
                    agent_version: ver,
                    mcp_warnings: handle.mcp_warnings.lock().unwrap().clone(),
                    available_modes: Vec::new(),
                    current_mode_id: None,
                    available_models: Vec::new(),
                    current_model_id: None,
                    available_thought_levels: Vec::new(),
                    current_thought_level_id: None,
                    thought_level_config_id: None,
                    config_options: Vec::new(),
                    uses_config_options: false,
                    prompt_capabilities: PromptCapabilitiesData::default(),
                    fork_capable: handle
                        .fork_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    steering_capable: handle
                        .steering_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    import_capable: handle
                        .import_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    delete_capable: handle
                        .delete_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                    auth_methods: handle
                        .auth_methods
                        .lock()
                        .map(|methods| {
                            methods
                                .iter()
                                .map(|method| AuthMethodMsg {
                                    kind: method.kind,
                                    id: method.id.clone(),
                                    name: method.name.clone(),
                                    description: method.description.clone(),
                                })
                                .collect()
                        })
                        .unwrap_or_default(),
                    logout_capable: handle
                        .logout_capable
                        .load(std::sync::atomic::Ordering::Relaxed),
                }
            });
        if !auth_pending {
            if let Ok(json) = serde_json::to_string(&meta_msg) {
                let _ = ws_sender.send(Message::Text(json.into())).await;
            }
        }
        if let Some(msg) = restored_available_commands_message(meta.as_ref()) {
            if let Ok(json) = serde_json::to_string(&msg) {
                let _ = ws_sender.send(Message::Text(json.into())).await;
            }
        }
        // Restore the persisted context-window snapshot. Hydrate the in-memory
        // mutex on cold reattach (process restart) so subsequent reads stay
        // consistent, and push a UsageUpdate to this WS so the pill renders
        // immediately without waiting for the next agent push.
        if let Some(snapshot) = meta.as_ref().and_then(|m| m.current_usage.clone()) {
            if let Ok(mut guard) = handle.current_usage.lock() {
                if guard.is_none() {
                    *guard = Some(snapshot.clone());
                }
            }
            let msg = ServerMessage::UsageUpdate {
                used: snapshot.used,
                size: snapshot.size,
                cost: snapshot.cost,
            };
            if let Ok(json) = serde_json::to_string(&msg) {
                let _ = ws_sender.send(Message::Text(json.into())).await;
            }
        }
    }

    // Reconcile permission state on every WS connect (both fresh and reattach).
    //
    // History 与 backend live state 之间唯一的对账规则：每条 history 中
    // unresolved 的 PermissionRequest，按 id 与 backend 的 live pending 比对：
    //   - 同 id → 它就是 live pending 本身，留给前端按 history 渲染并响应；
    //     前端 GET /history 里那条 PermissionRequest 就是 dialog 的来源。
    //   - 异 id 或 backend 无 pending → 真孤儿（进程崩、take-control kill、
    //     旧 session 没人响应就关闭等），通过 emit 落盘 + 广播 Cancelled，
    //     下次重连就不会再看到。
    //
    // 不再发 WS-only synthetic Cancelled —— 所有 cancel 都走 emit，确保多 WS
    // 视图状态一致。
    if let Some(ref chat_id) = history_chat_id {
        let history = chat_history::load_history(&history_project_key, &history_task_id, chat_id);
        let unresolved_ids = chat_history::unresolved_permission_ids(&history);
        let live_id = handle.pending_permission_id();
        for id in unresolved_ids {
            if Some(&id) == live_id.as_ref() {
                continue;
            }
            handle.emit(AcpUpdate::PermissionResponse {
                id,
                option_id: "Cancelled".to_string(),
            });
        }
    }

    // Native ACP elicitations are intentionally not written to chat history,
    // but a browser reconnect must not strand the Agent's live request.
    let mut elicitation_snapshots = handle.active_url_elicitation_snapshots();
    if let Some(snapshot) = handle.pending_elicitation_snapshot() {
        elicitation_snapshots.push(snapshot);
    }
    for event in handle.subagent_snapshots() {
        if let Ok(json) = serde_json::to_string(&ServerMessage::from(event)) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }
    let background = handle.background.lock().unwrap().clone();
    if !background.is_empty() {
        let event = AcpUpdate::BackgroundWork { items: background };
        if let Ok(json) = serde_json::to_string(&ServerMessage::from(event)) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }
    let suggestions = handle.prompt_suggestions.lock().unwrap().clone();
    if !suggestions.is_empty() {
        let event = AcpUpdate::PromptSuggestions { suggestions };
        if let Ok(json) = serde_json::to_string(&ServerMessage::from(event)) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }
    for snapshot in elicitation_snapshots {
        let msg = ServerMessage::from(
            handle.scope_subagent_event(AcpUpdate::ElicitationRequest { snapshot }),
        );
        if let Ok(json) = serde_json::to_string(&msg) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }

    // Ask forms are transient too; opening an orange-dot session must restore
    // the actual unanswered form even if no browser was attached when sent.
    for event in handle.pending_ask_form_snapshots() {
        if let Ok(json) = serde_json::to_string(&ServerMessage::from(event)) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }

    // A reconnect may have missed Busy(false) while the browser was suspended.
    // Always send the current value so the client can clear stale working UI.
    if is_existing {
        let msg = ServerMessage::Busy {
            value: handle.is_busy.load(std::sync::atomic::Ordering::Relaxed),
        };
        if let Ok(json) = serde_json::to_string(&msg) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }

    // An empty queue is also authoritative after a missed update while away.
    if is_existing {
        let msg = ServerMessage::QueueUpdate {
            messages: handle.get_queue(),
        };
        if let Ok(json) = serde_json::to_string(&msg) {
            let _ = ws_sender.send(Message::Text(json.into())).await;
        }
    }

    let handle_for_input = handle.clone();
    let voice_chat_id = history_chat_id.clone();

    // Subagents this connection has open. It gets the others' work only as a
    // line for their cards; the rest is read when one is opened.
    let watched = std::sync::Arc::new(std::sync::Mutex::new(
        std::collections::HashSet::<String>::new(),
    ));
    let watched_for_input = watched.clone();
    let (reply_tx, mut reply_rx) = tokio::sync::mpsc::unbounded_channel::<ServerMessage>();

    // Task: Forward ACP updates to WebSocket
    let handle_for_updates = handle.clone();
    let mut updates_to_ws = tokio::spawn(async move {
        let mut heartbeat = tokio::time::interval(std::time::Duration::from_secs(15));
        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    if ws_sender.send(Message::Text("{\"type\":\"heartbeat\"}".into())).await.is_err() {
                        break;
                    }
                }
                Some(reply) = reply_rx.recv() => {
                    if let Ok(json) = serde_json::to_string(&reply) {
                        if ws_sender.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                }
                update = update_rx.recv() => match update {
                    Ok(update) => {
                        let is_ended = matches!(update, AcpUpdate::SessionEnded);
                        // The receiver subscribed before the reconnect snapshot.
                        // Queued Busy/QueueUpdate events can therefore be older
                        // than their snapshots; send live values instead.
                        let msg: ServerMessage = if matches!(update, AcpUpdate::Busy { .. }) {
                            ServerMessage::Busy {
                                value: handle_for_updates
                                    .is_busy
                                    .load(std::sync::atomic::Ordering::Relaxed),
                            }
                        } else if matches!(update, AcpUpdate::QueueUpdate { .. }) {
                            ServerMessage::QueueUpdate {
                                messages: handle_for_updates.get_queue(),
                            }
                        } else {
                            let open = concerns_open_subagent(
                                &update,
                                &watched.lock().unwrap_or_else(|e| e.into_inner()),
                            );
                            match subagent_message(update, open) {
                                Some(message) => message,
                                None => continue,
                            }
                        };
                        if let Ok(json) = serde_json::to_string(&msg) {
                            if ws_sender.send(Message::Text(json.into())).await.is_err() {
                                break;
                            }
                        }
                        if is_ended {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        // Skipped updates may include the turn's end and the
                        // queue drain. Resend what the client cannot rebuild
                        // from history, then let it reload history.
                        let catch_up = [
                            ServerMessage::HistoryGap,
                            ServerMessage::Busy {
                                value: handle_for_updates
                                    .is_busy
                                    .load(std::sync::atomic::Ordering::Relaxed),
                            },
                            ServerMessage::QueueUpdate {
                                messages: handle_for_updates.get_queue(),
                            },
                        ];
                        let mut closed = false;
                        for msg in catch_up {
                            if let Ok(json) = serde_json::to_string(&msg) {
                                if ws_sender.send(Message::Text(json.into())).await.is_err() {
                                    closed = true;
                                    break;
                                }
                            }
                        }
                        if closed {
                            break;
                        }
                    }
                },
            }
        }
        // Always attempt a clean WS close so the browser's `onclose` fires
        // and the frontend's auto-reconnect logic (TaskChat.tsx) kicks in.
        // Without this, only this half (SplitSink) of the split socket goes
        // away — the sibling `ws_to_acp` task still holds the SplitStream
        // half and the underlying connection stays technically open, so the
        // browser never learns the session is gone and sits on "Connecting…"
        // forever until the user manually refreshes.
        let _ = ws_sender.send(Message::Close(None)).await;
        let _ = ws_sender.close().await;
    });

    // Task: Forward WebSocket messages to ACP
    let voice_chat_id_for_input = voice_chat_id.clone();
    let mut ws_to_acp = tokio::spawn(async move {
        while let Some(msg) = ws_receiver.next().await {
            match msg {
                Ok(Message::Text(text)) => {
                    if let Ok(client_msg) = serde_json::from_str::<ClientMessage>(&text) {
                        handle_for_input.record_activity();
                        match client_msg {
                            ClientMessage::Prompt {
                                text,
                                client_message_id,
                                sent_at,
                                retry,
                                attachments,
                                sender,
                                terminal,
                                config,
                            } => {
                                if let Some(id) = client_message_id {
                                    if id.len() > 128 || id.is_empty() {
                                        handle_for_input.emit(AcpUpdate::InputRejected {
                                            client_message_id: id,
                                            message: "Invalid message id".into(),
                                        });
                                        continue;
                                    }
                                    if !handle_for_input.claim_browser_input(&id, retry, sent_at) {
                                        handle_for_input.emit(AcpUpdate::InputAccepted {
                                            client_message_id: id,
                                        });
                                        continue;
                                    }
                                    match handle_for_input
                                        .send_tracked_prompt_with_id(
                                            id.clone(),
                                            text,
                                            attachments,
                                            sender,
                                            terminal,
                                            config,
                                        )
                                        .await
                                    {
                                        Ok(()) => handle_for_input.emit(AcpUpdate::InputAccepted {
                                            client_message_id: id,
                                        }),
                                        Err(e) => {
                                            handle_for_input.release_browser_input(&id);
                                            handle_for_input.emit(AcpUpdate::InputRejected {
                                                client_message_id: id,
                                                message: e.to_string(),
                                            });
                                        }
                                    }
                                } else if let Err(e) = handle_for_input
                                    .send_prompt(text, attachments, sender, terminal, config)
                                    .await
                                {
                                    handle_for_input.emit(AcpUpdate::Error {
                                        message: e.to_string(),
                                    });
                                }
                            }
                            ClientMessage::CancelBackground { kind, id } => {
                                if let Err(message) = handle_for_input.cancel_background(&kind, &id)
                                {
                                    handle_for_input.emit(AcpUpdate::SessionNotice {
                                        severity: "warning".into(),
                                        title: message,
                                        description: None,
                                    });
                                }
                            }
                            ClientMessage::WatchSubagent { session_id } => {
                                watched_for_input
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .insert(session_id.clone());
                                let _ =
                                    reply_tx.send(ServerMessage::SubagentWatching { session_id });
                            }
                            ClientMessage::UnwatchSubagent { session_id } => {
                                watched_for_input
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .remove(&session_id);
                            }
                            ClientMessage::CancelSubagent { session_id } => {
                                if let Err(message) = handle_for_input.cancel_subagent(&session_id)
                                {
                                    handle_for_input.emit(AcpUpdate::SessionNotice {
                                        severity: "warning".into(),
                                        title: message,
                                        description: None,
                                    });
                                }
                            }
                            ClientMessage::Cancel => {
                                // The composer's "send now" queues the prompt and
                                // then cancels, so something waiting means the
                                // Session is being redirected, not stopped.
                                let kind = if handle_for_input.get_queue().is_empty() {
                                    TurnActionKind::Cancel
                                } else {
                                    TurnActionKind::Interrupt
                                };
                                handle_for_input.attribute_action(TurnAction::user(kind));
                                let _ = handle_for_input.cancel().await;
                            }
                            ClientMessage::Kill => {
                                handle_for_input
                                    .attribute_action(TurnAction::user(TurnActionKind::EndSession));
                                let _ = handle_for_input.kill().await;
                                break;
                            }
                            ClientMessage::PermissionResponse { id, option_id } => {
                                // Reject responses targeting a stale dialog —
                                // when the frontend rendered it from history but
                                // the live pending has moved on or never matched.
                                let live_id = handle_for_input.pending_permission_id();
                                if !id.is_empty() && live_id.as_deref() != Some(id.as_str()) {
                                    handle_for_input.emit(AcpUpdate::Error {
                                        message: format!(
                                            "Permission request {} is no longer pending",
                                            id
                                        ),
                                    });
                                } else if !handle_for_input.respond_permission(option_id) {
                                    handle_for_input.emit(AcpUpdate::Error {
                                        message: "No pending permission request".to_string(),
                                    });
                                }
                            }
                            ClientMessage::AskFormResolved { id } => {
                                handle_for_input.resolve_ask_form(&id);
                            }
                            ClientMessage::ElicitationResponse { id, response } => {
                                match handle_for_input.respond_elicitation(&id, response) {
                                    ElicitationResponseResult::Accepted => {}
                                    ElicitationResponseResult::Stale => {
                                        handle_for_input.emit(AcpUpdate::Error {
                                            message: format!(
                                                "Elicitation request {} is no longer pending",
                                                id
                                            ),
                                        })
                                    }
                                    ElicitationResponseResult::Invalid(message) => handle_for_input
                                        .emit(AcpUpdate::ElicitationValidationError {
                                            request_id: id,
                                            message,
                                        }),
                                }
                            }
                            ClientMessage::QueueMessage {
                                text,
                                client_message_id,
                                sent_at,
                                retry,
                                attachments,
                                config: msg_config,
                            } => {
                                // 优先使用前端传入的 config（捕获用户点 queue 时
                                // 的下拉选项），未传则回退到 session 当前快照以
                                // 兼容旧客户端。
                                let config =
                                    msg_config.or_else(|| Some(handle_for_input.snapshot_config()));
                                if let Some(id) = client_message_id.as_deref() {
                                    if id.len() > 128 || id.is_empty() {
                                        handle_for_input.emit(AcpUpdate::InputRejected {
                                            client_message_id: id.to_owned(),
                                            message: "Invalid message id".into(),
                                        });
                                        continue;
                                    }
                                    if !handle_for_input.claim_browser_input(id, retry, sent_at) {
                                        handle_for_input.emit(AcpUpdate::InputAccepted {
                                            client_message_id: id.to_owned(),
                                        });
                                        continue;
                                    }
                                }
                                let mut queued =
                                    QueuedMessage::new(text, attachments, None, false, config);
                                if let Some(id) = client_message_id.as_ref() {
                                    queued.id = id.clone();
                                    queued.message_ids = vec![id.clone()];
                                }
                                let messages = handle_for_input.submit_queued_message(queued).await;
                                match messages {
                                    Ok(messages) => {
                                        handle_for_input.emit(AcpUpdate::QueueUpdate { messages });
                                        handle_for_input.steer_queue();
                                        if let Some(id) = client_message_id {
                                            handle_for_input.emit(AcpUpdate::InputAccepted {
                                                client_message_id: id,
                                            });
                                        }
                                    }
                                    Err(e) if client_message_id.is_some() => {
                                        let id = client_message_id.unwrap();
                                        handle_for_input.release_browser_input(&id);
                                        handle_for_input.emit(AcpUpdate::InputRejected {
                                            client_message_id: id,
                                            message: e.to_string(),
                                        });
                                    }
                                    Err(error) => handle_for_input.emit(AcpUpdate::Error {
                                        message: error.to_string(),
                                    }),
                                }
                            }
                            ClientMessage::DequeueMessage { id } => {
                                handle_for_input
                                    .attribute_action(TurnAction::user(TurnActionKind::Remove));
                                let (found, messages) = handle_for_input.dequeue_message_by_id(&id);
                                handle_for_input.emit(AcpUpdate::QueueUpdate { messages });
                                if !found {
                                    handle_for_input.emit(AcpUpdate::QueueMessageGone { id });
                                }
                            }
                            ClientMessage::UpdateQueuedMessage {
                                id,
                                text,
                                attachments,
                                edit_id,
                            } => {
                                let (found, messages) = match handle_for_input
                                    .submit_queued_edit(&id, text, attachments)
                                    .await
                                {
                                    Ok(result) => result,
                                    Err(error) => {
                                        if let Some(edit_id) = edit_id {
                                            handle_for_input.emit(AcpUpdate::QueueEditResult {
                                                id,
                                                edit_id,
                                                error: Some(error.to_string()),
                                            });
                                        } else {
                                            handle_for_input.emit(AcpUpdate::Error {
                                                message: error.to_string(),
                                            });
                                        }
                                        continue;
                                    }
                                };
                                handle_for_input.emit(AcpUpdate::QueueUpdate { messages });
                                if let Some(edit_id) = edit_id {
                                    handle_for_input.emit(AcpUpdate::QueueEditResult {
                                        id: id.clone(),
                                        edit_id,
                                        error: (!found).then(|| {
                                            "This message is no longer pending.".to_string()
                                        }),
                                    });
                                }
                                if !found {
                                    handle_for_input.emit(AcpUpdate::QueueMessageGone { id });
                                }
                            }
                            ClientMessage::ClearQueue => {
                                handle_for_input
                                    .attribute_action(TurnAction::user(TurnActionKind::Remove));
                                let messages = handle_for_input.clear_queue();
                                handle_for_input.emit(AcpUpdate::QueueUpdate { messages });
                            }
                            ClientMessage::PauseQueue => {
                                handle_for_input.pause_queue();
                            }
                            ClientMessage::ResumeQueue => {
                                handle_for_input.resume_queue();
                            }
                            ClientMessage::SetQueueMode { mode } => {
                                handle_for_input.set_queue_mode(mode);
                            }
                            ClientMessage::React { message_id, emoji } => {
                                handle_for_input.react(message_id, emoji);
                            }
                            ClientMessage::TerminalExecute { command } => {
                                handle_for_input.execute_terminal(command);
                            }
                            ClientMessage::TerminalKill => {
                                handle_for_input.kill_terminal();
                            }
                            ClientMessage::Authenticate { method_id } => {
                                if let Err(e) = handle_for_input.authenticate(method_id).await {
                                    handle_for_input.emit(AcpUpdate::AuthFailed {
                                        message: format!("Authentication failed: {}", e),
                                    });
                                }
                            }
                            ClientMessage::RetryAuthentication => {
                                if let Err(e) = handle_for_input.retry_authentication().await {
                                    handle_for_input.emit(AcpUpdate::AuthFailed {
                                        message: format!("Authentication retry failed: {}", e),
                                    });
                                }
                            }
                            ClientMessage::Logout => match handle_for_input.logout().await {
                                Ok(()) => handle_for_input.emit(AcpUpdate::AuthLoggedOut),
                                Err(e) => handle_for_input.emit(AcpUpdate::Error {
                                    message: format!("Logout failed: {}", e),
                                }),
                            },
                            ClientMessage::SetMode { mode_id } => {
                                if let Err(error) = handle_for_input.set_mode(mode_id.clone()).await
                                {
                                    handle_for_input.emit(AcpUpdate::ConfigOptionError {
                                        config_id: "__legacy_mode".to_string(),
                                        message: format!("Failed to change session mode: {error}"),
                                    });
                                }
                            }
                            ClientMessage::SetConfigOption { config_id, value } => {
                                if let Err(error) = handle_for_input
                                    .set_config_option(config_id.clone(), value)
                                    .await
                                {
                                    handle_for_input.emit(AcpUpdate::ConfigOptionError {
                                        config_id,
                                        message: format!(
                                            "Failed to change session setting: {error}"
                                        ),
                                    });
                                }
                            }
                            ClientMessage::AgentVoiceState {
                                enabled,
                                profile_id,
                                notify_agent,
                            } => {
                                if let Some(chat_id) = voice_chat_id_for_input.as_deref() {
                                    crate::speech::register_session(
                                        chat_id,
                                        enabled,
                                        profile_id.clone(),
                                    );
                                    if notify_agent {
                                        handle_for_input.set_pending_session_instruction(
                                            "agent_voice",
                                            crate::speech::session_instruction(
                                                enabled,
                                                profile_id.as_deref(),
                                            ),
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(Message::Close(_)) => {
                    break;
                }
                Err(_) => break,
                _ => {}
            }
        }
    });

    let _socket_tasks = crate::api::device_auth::SocketTasks(vec![
        updates_to_ws.abort_handle(),
        ws_to_acp.abort_handle(),
    ]);

    // Wait for either task to finish, then abort the other. Without the
    // abort, the loser keeps running detached in the background (tokio::spawn
    // JoinHandles aren't cancelled on drop) — in particular, if updates_to_ws
    // exits first (e.g. AcpUpdate::SessionEnded), leaving ws_to_acp running
    // meant the client's WebSocket was never fully torn down server-side,
    // and the browser would sit on "Connecting…" forever since its `onclose`
    // never fired. See TaskChat.tsx's reconnect logic, which depends on it.
    tokio::select! {
        result = &mut updates_to_ws => {
            if let Err(ref e) = result { if e.is_panic() { eprintln!("[Grove] ACP updates-to-WS task panicked"); } }
            ws_to_acp.abort();
        },
        result = &mut ws_to_acp => {
            if let Err(ref e) = result { if e.is_panic() { eprintln!("[Grove] ACP WS-to-ACP task panicked"); } }
            updates_to_ws.abort();
        },
    }

    // Note: we do NOT kill the session here.
    // The session stays alive for future WebSocket connections.
    // It's only killed explicitly via ClientMessage::Kill.
}

fn restored_available_commands_message(
    meta: Option<&crate::acp::SessionMetadata>,
) -> Option<ServerMessage> {
    meta.map(|meta| ServerMessage::AvailableCommands {
        commands: meta
            .available_commands
            .iter()
            .cloned()
            .map(|c| CommandMsg {
                name: c.name,
                description: c.description,
                input_hint: c.input_hint,
            })
            .collect(),
    })
}

/// Error type for ACP handler
pub enum AcpError {
    BadRequest(String),
    PayloadTooLarge(String),
    NotFound(String),
    Internal(String),
}

impl IntoResponse for AcpError {
    fn into_response(self) -> Response {
        match self {
            AcpError::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg).into_response(),
            AcpError::PayloadTooLarge(msg) => (StatusCode::PAYLOAD_TOO_LARGE, msg).into_response(),
            AcpError::NotFound(msg) => (StatusCode::NOT_FOUND, msg).into_response(),
            AcpError::Internal(msg) => (StatusCode::INTERNAL_SERVER_ERROR, msg).into_response(),
        }
    }
}

// ─── Chat CRUD DTOs ──────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct ChatSessionResponse {
    pub id: String,
    pub title: String,
    pub agent: String,
    pub created_at: String,
    /// Absolute path to this chat's history.jsonl on disk. Surfaced so the
    /// `Read History` @-mention can hand the path to the AI; the AI uses its
    /// own Read tool to inspect the file.
    pub history_path: String,
    /// Pinned to the top of its task's session list. Only `list_chats` and
    /// `set_chat_pinned` fill this in; other responses report false.
    pub pinned: bool,
    /// Last activity (`COALESCE(updated_at, created_at)`, RFC 3339) — the
    /// value the list is ordered by. Only `list_chats` fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    /// Set when the Agent cannot be resumed. Only `list_chats` fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub readonly: Option<tasks::ChatReadOnly>,
    /// The Session whose Agent spawned this one. Only `list_chats` fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// The Routine that created this Session for one of its runs. Only `list_chats` fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine: Option<tasks::RoutineRef>,
}

#[derive(Serialize)]
pub struct ChatListResponse {
    pub chats: Vec<ChatSessionResponse>,
}

#[derive(Deserialize)]
pub struct CreateChatRequest {
    pub title: Option<String>,
    pub agent: Option<String>,
    /// Config values chosen before the session exists (the New page). Sent
    /// with `session/new` when the Agent accepts initial values; the first
    /// prompt carries them as well for Agents that do not.
    #[serde(default)]
    pub config_options: std::collections::BTreeMap<String, crate::acp::ConfigOptionValue>,
}

#[derive(Deserialize)]
pub struct UpdateChatRequest {
    pub title: String,
}

#[derive(Default, Deserialize)]
pub struct DeleteChatQuery {
    scope: Option<String>,
}

const AGENT_DELETE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

async fn await_agent_delete<F>(
    handle: &acp::AcpSessionHandle,
    delete: F,
    timeout: std::time::Duration,
) -> Result<(), AcpError>
where
    F: std::future::Future<Output = crate::error::Result<()>>,
{
    match tokio::time::timeout(timeout, delete).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(AcpError::Internal(error.to_string())),
        Err(_) => {
            // The JSON-RPC request may already be in flight. Tear down the
            // transport/process out of band so it cannot continue waiting in
            // the blocked command loop after Grove reports a timeout.
            handle.request_shutdown();
            Err(AcpError::Internal(
                "Agent session deletion timed out".to_string(),
            ))
        }
    }
}

impl ChatSessionResponse {
    fn build(project_key: &str, task_id: &str, chat: &tasks::ChatSession) -> Self {
        let abs = crate::storage::chat_history::history_file_path(project_key, task_id, &chat.id);
        // Render as `~/...` when under HOME so the absolute username never
        // leaks through the API. AI agents resolve `~` themselves.
        let history_path = match dirs::home_dir() {
            Some(home) => match abs.strip_prefix(&home) {
                Ok(rel) => format!("~/{}", rel.display()),
                Err(_) => abs.to_string_lossy().into_owned(),
            },
            None => abs.to_string_lossy().into_owned(),
        };
        Self {
            id: chat.id.clone(),
            title: chat.title.clone(),
            agent: chat.agent.clone(),
            created_at: chat.created_at.to_rfc3339(),
            history_path,
            pinned: false,
            updated_at: None,
            readonly: None,
            parent_id: None,
            routine: None,
        }
    }
}

/// Apply what the user installed for this Agent to a session about to start:
/// `GROVE_AGENT_ID` (which selects the extension MCP servers), the launch
/// environment, and the command and arguments `spawn_for` picks (pinned
/// npx/uvx version, binary install path, `args_override`). Every path that
/// starts a TaskChat session goes through here so it starts the same Agent
/// with the same MCP servers as opening the chat in the app.
pub(crate) fn apply_agent_launch(
    agent_id: &str,
    resolved: &mut acp::ResolvedAgent,
    env_vars: &mut HashMap<String, String>,
) {
    env_vars.insert("GROVE_AGENT_ID".to_string(), agent_id.to_string());
    let Some(record) = crate::storage::installed_agents::get(agent_id)
        .ok()
        .flatten()
    else {
        return;
    };
    let registry_agent = crate::storage::agent_registry::get()
        .agents
        .into_iter()
        .find(|a| a.id == agent_id);
    if let Some(registry) = registry_agent.as_ref() {
        env_vars.extend(crate::storage::installed_agents::launch_env_for(
            &record, registry,
        ));
    }
    if let Some((command, args)) =
        crate::storage::installed_agents::spawn_for(&record, registry_agent.as_ref())
    {
        resolved.command = command;
        resolved.args = args;
    }
    resolved.args.extend(record.args_override.iter().cloned());
}

/// 构建 GROVE_* 环境变量，注入 task 上下文给 ACP agent
pub(crate) fn build_grove_env(
    project_key: &str,
    project_path: &str,
    project_name: &str,
    task: &tasks::Task,
    chat_id: Option<&str>,
) -> HashMap<String, String> {
    let mut env = HashMap::new();
    env.insert("GROVE_TASK_ID".into(), task.id.clone());
    env.insert("GROVE_TASK_NAME".into(), task.name.clone());
    env.insert("GROVE_BRANCH".into(), task.branch.clone());
    env.insert("GROVE_TARGET".into(), task.target.clone());
    env.insert("GROVE_WORKTREE".into(), task.worktree_path.clone());
    env.insert("GROVE_PROJECT_NAME".into(), project_name.into());
    env.insert("GROVE_PROJECT".into(), project_path.into());
    env.insert("GROVE_PROJECT_KEY".into(), project_key.into());
    if let Some(cid) = chat_id {
        env.insert("GROVE_CHAT_ID".into(), cid.into());
    }
    env
}

/// Helper: resolve project key, path, name from project_id path param
fn resolve_project_key(project_id: &str) -> Result<(String, String, String), AcpError> {
    let project = workspace::load_project_by_hash(project_id)
        .map_err(|e| AcpError::Internal(format!("Failed to load project: {}", e)))?
        .ok_or(AcpError::NotFound("Project not found".to_string()))?;
    Ok((project_id.to_string(), project.path, project.name))
}

fn require_chat_namespace(project_key: &str, task_id: &str) -> Result<(), AcpError> {
    if task_id == tasks::MEMORY_TASK_ID {
        return Ok(());
    }
    tasks::get_task(project_key, task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or(AcpError::NotFound("Task not found".to_string()))?;
    Ok(())
}

/// Resolve the runtime workspace for a TaskChat namespace. `_memory` is a
/// storage namespace, not a Task row, so its transient context comes directly
/// from the registered Project and is never persisted in the tasks table.
fn resolve_chat_task_context(project_key: &str, task_id: &str) -> Result<tasks::Task, AcpError> {
    if task_id != tasks::MEMORY_TASK_ID {
        return tasks::get_task(project_key, task_id)
            .map_err(|e| AcpError::Internal(format!("Failed to get task: {e}")))?
            .ok_or(AcpError::NotFound("Task not found".to_string()));
    }

    let project = workspace::load_project_by_hash(project_key)
        .map_err(|e| AcpError::Internal(format!("Failed to get project: {e}")))?
        .ok_or(AcpError::NotFound("Project not found".to_string()))?;
    let now = chrono::Utc::now();
    Ok(tasks::Task {
        id: tasks::MEMORY_TASK_ID.to_string(),
        name: "Memory".to_string(),
        branch: String::new(),
        target: String::new(),
        worktree_path: workspace::project_directory(&project)
            .to_string_lossy()
            .into_owned(),
        initial_commit: None,
        created_at: now,
        updated_at: now,
        status: tasks::TaskStatus::Active,
        multiplexer: "tmux".to_string(),
        session_name: String::new(),
        created_by: "system".to_string(),
        archived_at: None,
        code_additions: 0,
        code_deletions: 0,
        files_changed: 0,
        is_local: true,
    })
}

// ─── Chat CRUD Handlers ─────────────────────────────────────────────────────

/// List all chats for a task
pub async fn list_chats(
    Path((project_id, task_id)): Path<(String, String)>,
) -> Result<Json<ChatListResponse>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;

    let chats = tasks::load_chat_sessions(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    let pinned = tasks::load_pinned_chat_ids(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    let activity = tasks::load_chat_activity(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    let readonly = tasks::load_readonly_chats(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    let parents = tasks::load_chat_parents(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    let routine = tasks::load_routine_chats(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;

    // Pinned sessions first; the stable sort keeps recency order within each group.
    let mut chats: Vec<ChatSessionResponse> = chats
        .iter()
        .map(|c| ChatSessionResponse {
            pinned: pinned.contains(&c.id),
            updated_at: activity.get(&c.id).cloned(),
            readonly: readonly.get(&c.id).cloned(),
            parent_id: parents.get(&c.id).cloned(),
            routine: routine.get(&c.id).cloned(),
            ..ChatSessionResponse::build(&project_key, &task_id, c)
        })
        .collect();
    chats.sort_by_key(|chat| !chat.pinned);
    Ok(Json(ChatListResponse { chats }))
}

#[derive(Deserialize)]
pub struct SetChatPinnedRequest {
    pub pinned: bool,
}

/// PUT /projects/{id}/tasks/{taskId}/chats/{chatId}/pin
pub async fn set_chat_pinned(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Json(req): Json<SetChatPinnedRequest>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;
    let chat = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or_else(|| AcpError::NotFound("Active session not found".to_string()))?;
    if !tasks::set_chat_session_pinned(&project_key, &task_id, &chat_id, req.pinned)
        .map_err(|e| AcpError::Internal(e.to_string()))?
    {
        return Err(AcpError::NotFound("Active session not found".to_string()));
    }
    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });
    Ok(Json(ChatSessionResponse {
        pinned: req.pinned,
        ..ChatSessionResponse::build(&project_key, &task_id, &chat)
    }))
}

/// List archived chats for the SessionList's collapsed read-only section.
/// All normal chat discovery continues to use `list_chats` and excludes them.
pub async fn list_archived_chats(
    Path((project_id, task_id)): Path<(String, String)>,
) -> Result<Json<ChatListResponse>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;
    let chats = tasks::load_archived_chat_sessions(&project_key, &task_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    Ok(Json(ChatListResponse {
        chats: chats
            .iter()
            .map(|chat| ChatSessionResponse::build(&project_key, &task_id, chat))
            .collect(),
    }))
}

pub async fn archive_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    if crate::storage::buddies::get_segment(&crate::storage::database::connection(), &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .is_some()
    {
        return Err(AcpError::BadRequest(
            "Archive the Buddy instead of removing its Segment".into(),
        ));
    }
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;
    // A Task may be left with no active sessions; clients that need one
    // (Classic) keep their own guard, Orbit starts the next one from New.
    let chat = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or_else(|| AcpError::NotFound("Active session not found".to_string()))?;

    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    if let Some(handle) = acp::get_session_handle(&session_key) {
        handle.attribute_action(TurnAction::user(TurnActionKind::EndSession));
        handle
            .archive_and_kill()
            .await
            .map_err(|error| AcpError::Internal(error.to_string()))?;
    }
    if !tasks::archive_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
    {
        return Err(AcpError::NotFound("Active session not found".to_string()));
    }
    // The Sessions it spawned go with it.
    for child in tasks::chat_descendants(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
    {
        let child_key = format!("{}:{}:{}", project_key, task_id, child);
        if let Some(handle) = acp::get_session_handle(&child_key) {
            handle.attribute_action(TurnAction::user(TurnActionKind::EndSession));
            let _ = handle.archive_and_kill().await;
        }
        let _ = tasks::archive_chat_session(&project_key, &task_id, &child);
    }
    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });
    Ok(Json(ChatSessionResponse::build(
        &project_key,
        &task_id,
        &chat,
    )))
}

pub async fn restore_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;
    let chat = tasks::get_chat_session_including_archived(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or_else(|| AcpError::NotFound("Archived session not found".to_string()))?;
    if !tasks::restore_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
    {
        return Err(AcpError::NotFound("Archived session not found".to_string()));
    }
    for child in tasks::chat_descendants(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
    {
        let _ = tasks::restore_chat_session(&project_key, &task_id, &child);
    }
    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });
    Ok(Json(ChatSessionResponse::build(
        &project_key,
        &task_id,
        &chat,
    )))
}

/// Create a new chat for a task
pub async fn create_chat(
    Path((project_id, task_id)): Path<(String, String)>,
    Json(body): Json<CreateChatRequest>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;

    let cfg = config::load_config();
    // Resolve to canonical id BEFORE any installed_agents / registry
    // lookup. Legacy ids on disk (older chats / configs) and the
    // hardcoded default below would otherwise miss post-v2.6 canonical
    // rows (`claude` → `claude-acp` etc.). The chat row is also persisted
    // with the canonical id so future reads stay consistent.
    let agent =
        crate::storage::installed_agents::canonicalize_agent_id(&body.agent.unwrap_or_else(|| {
            cfg.acp
                .agent_command
                .clone()
                .unwrap_or_else(|| "claude-acp".to_string())
        }));
    let now = chrono::Utc::now();
    let title = body
        .title
        .unwrap_or_else(|| format!("New Chat {}", now.format("%Y-%m-%d %H:%M")));

    let chat = tasks::ChatSession {
        id: tasks::generate_chat_id(),
        title,
        agent,
        acp_session_id: None,
        created_at: now,
        duty: None,
    };

    tasks::add_chat_session(&project_key, &task_id, chat.clone())
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    if !body.config_options.is_empty() {
        tasks::set_chat_initial_config(&project_key, &task_id, &chat.id, &body.config_options)
            .map_err(|e| AcpError::Internal(e.to_string()))?;
    }

    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });

    Ok(Json(ChatSessionResponse::build(
        &project_key,
        &task_id,
        &chat,
    )))
}

#[derive(Debug, Deserialize)]
pub struct ImportSessionsQuery {
    cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ImportSessionRequest {
    session_id: String,
    title: Option<String>,
}

fn import_session_title(title: Option<String>) -> String {
    const MAX_CHARS: usize = 80;
    let title = title
        .and_then(|title| crate::grove_meta::agent_title(&title))
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| "Imported Session".into());
    let mut chars = title.trim().chars();
    let truncated: String = chars.by_ref().take(MAX_CHARS).collect();
    if chars.next().is_some() {
        format!("{}…", truncated.trim_end())
    } else {
        truncated
    }
}

pub async fn list_import_sessions(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Query(query): Query<ImportSessionsQuery>,
) -> Result<Json<acp::SessionListPage>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    let chat = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or_else(|| AcpError::NotFound("Chat not found".into()))?;
    let key = format!("{project_key}:{task_id}:{chat_id}");
    let handle = acp::get_session_handle(&key)
        .ok_or_else(|| AcpError::Internal("Connect the Agent before importing sessions".into()))?;
    let imported = tasks::load_acp_session_ids_for_agent(&chat.agent)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    let mut cursor = query.cursor;
    loop {
        let mut page = handle
            .list_sessions(cursor)
            .await
            .map_err(|e| AcpError::Internal(e.to_string()))?;
        page.sessions
            .retain(|session| !imported.contains(&session.session_id));
        if !page.sessions.is_empty() || page.next_cursor.is_none() {
            return Ok(Json(page));
        }
        cursor = page.next_cursor;
    }
}

pub async fn import_session(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Json(body): Json<ImportSessionRequest>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    let source = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or_else(|| AcpError::NotFound("Chat not found".into()))?;
    let chat = tasks::ChatSession {
        id: tasks::generate_chat_id(),
        title: import_session_title(body.title),
        agent: source.agent,
        acp_session_id: Some(body.session_id),
        created_at: chrono::Utc::now(),
        duty: None,
    };
    tasks::add_chat_session(&project_key, &task_id, chat.clone())
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id,
        task_id: task_id.clone(),
    });
    Ok(Json(ChatSessionResponse::build(
        &project_key,
        &task_id,
        &chat,
    )))
}

/// Update a chat's title
pub async fn update_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Json(body): Json<UpdateChatRequest>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;

    tasks::update_chat_title(
        &project_key,
        &task_id,
        &chat_id,
        &body.title,
        tasks::TitleSource::User,
    )
    .map_err(|e| AcpError::Internal(e.to_string()))?;
    if let Some(handle) = acp::get_session_handle(&format!("{project_key}:{task_id}:{chat_id}")) {
        handle.push_user_title(&body.title);
    }

    let chat = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or(AcpError::NotFound("Chat not found".to_string()))?;

    // Notify other surfaces (graph, chat header in another pane, sidebar) that
    // the chat roster changed so they refetch and pick up the new title.
    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });

    // Get the current ACP session handle status if it exists, otherwise "disconnected".
    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    let (status, outcome) = if let Some(h) = acp::get_session_handle(&session_key) {
        (
            h.derive_node_status().to_string(),
            h.node_outcome().map(str::to_string),
        )
    } else {
        let outcome = tasks::load_chat_outcomes(&project_key, &task_id)
            .ok()
            .and_then(|mut outcomes| outcomes.remove(&chat_id))
            .filter(|outcome| !outcome.is_empty());
        ("disconnected".to_string(), outcome)
    };

    crate::radio::publish(crate::radio::RadioEvent::ChatStatus {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
        chat_id: chat_id.clone(),
        status,
        permission: None,
        project_name: None,
        task_name: None,
        chat_title: Some(body.title.clone()),
        agent: Some(chat.agent.clone()),
        prompt: None,
        message: None,
        todo_completed: None,
        todo_total: None,
        outcome,
    });

    Ok(Json(ChatSessionResponse::build(
        &project_key,
        &task_id,
        &chat,
    )))
}

/// Delete a chat (and kill its ACP session if running)
pub async fn delete_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Query(query): Query<DeleteChatQuery>,
) -> Result<StatusCode, AcpError> {
    if crate::storage::buddies::get_segment(&crate::storage::database::connection(), &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .is_some()
    {
        return Err(AcpError::BadRequest(
            "Archive the Buddy instead of removing its Segment".into(),
        ));
    }
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;

    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    // The Sessions it spawned are deleted with it.
    let descendants = tasks::chat_descendants(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;

    let scope = query.scope.as_deref().unwrap_or("grove");
    if !matches!(scope, "grove" | "agent") {
        return Err(AcpError::BadRequest(format!(
            "Unsupported delete scope: {scope}"
        )));
    }

    // Agent deletion is explicit and fail-closed. Never fall through to a
    // local deletion when the Agent request was unavailable, unsupported, or
    // failed: the two choices in the confirmation dialog must mean exactly
    // what they say.
    if scope == "agent" {
        let handle = acp::get_session_handle(&session_key).ok_or_else(|| {
            AcpError::BadRequest(
                "Delete from Agent requires an active session connection".to_string(),
            )
        })?;
        if !handle
            .delete_capable
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            return Err(AcpError::BadRequest(
                "This Agent does not support session deletion".to_string(),
            ));
        }
        await_agent_delete(
            handle.as_ref(),
            handle.delete_session(),
            AGENT_DELETE_TIMEOUT,
        )
        .await?;
    }

    // Reliably enqueue Kill before removing the local Chat. The async send
    // cannot be lost merely because the bounded command queue is temporarily
    // full, and the normal command-loop path still performs session/close.
    if let Some(handle) = acp::get_session_handle(&session_key) {
        handle.attribute_action(TurnAction::user(TurnActionKind::EndSession));
        handle
            .kill()
            .await
            .map_err(|error| AcpError::Internal(error.to_string()))?;
    }

    // Remove chat entry from chats.toml
    tasks::delete_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    remove_chat_files(&project_key, &task_id, &chat_id);
    for child in &descendants {
        let child_key = format!("{}:{}:{}", project_key, task_id, child);
        if let Some(handle) = acp::get_session_handle(&child_key) {
            handle.attribute_action(TurnAction::user(TurnActionKind::EndSession));
            let _ = handle.kill().await;
        }
        let _ = tasks::delete_chat_session(&project_key, &task_id, child);
        remove_chat_files(&project_key, &task_id, child);
    }

    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });

    Ok(StatusCode::NO_CONTENT)
}

/// Remove what a deleted Session kept on disk: its data directory
/// (history.jsonl, session.json, …), the mcp-config dir older Grove versions
/// wrote for terminal-mode chats, and its socket.
fn remove_chat_files(project_key: &str, task_id: &str, chat_id: &str) {
    let chat_dir = crate::storage::grove_dir()
        .join("projects")
        .join(project_key)
        .join("tasks")
        .join(task_id)
        .join("chats")
        .join(chat_id);
    let _ = std::fs::remove_dir_all(&chat_dir);
    let mcp_tmp = crate::storage::grove_dir().join("agents-tmp").join(chat_id);
    let _ = std::fs::remove_dir_all(&mcp_tmp);
    let _ = std::fs::remove_file(acp::sock_path(project_key, task_id, chat_id));
}

#[derive(Debug, Default, Deserialize)]
pub struct ForkChatRequest {
    /// Fork at this session cursor; the whole session when absent.
    #[serde(default)]
    cursor_id: Option<String>,
}

/// Fork a chat: 调用 ACP `session/fork` 让 agent 派生新会话,然后在 grove 侧
/// 创建一个新的 chat 行(同 task,标题加 " (Fork)"),复制 history.jsonl,
/// 写入 fork 出来的 acp_session_id。新 chat 不立即 spawn 进程 — 用户首次打开
/// 时走标准 reconnect 路径(fresh agent + load_session(forked_id)),与现有
/// resume 机制完全一致。
///
/// 前置条件:被 fork 的 chat 当前必须有 in-memory ACP handle 在跑(必要条件,
/// session/fork 是个 RPC,得有人能发);并且 agent 在 init 阶段声明了 fork
/// capability(`fork_capable=true`),否则 RPC 会被 agent 拒。
///
/// 带 `cursor_id` 时从该位置分叉:新 chat 只有那条 user message 之前的历史。
pub async fn fork_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Json(request): Json<ForkChatRequest>,
) -> Result<Json<ChatSessionResponse>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;

    // 拿源 chat 元数据(用于继承 agent / title / duty)
    let src_chat = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or(AcpError::NotFound("Source chat not found".to_string()))?;

    // 找到正在跑的 ACP handle — 没跑就没法 fork
    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    let handle = acp::get_session_handle(&session_key)
        .ok_or(AcpError::NotFound("ACP session not running".to_string()))?;

    if !handle
        .fork_capable
        .load(std::sync::atomic::Ordering::Relaxed)
    {
        return Err(AcpError::Internal(
            "Agent does not support session/fork".to_string(),
        ));
    }

    let (history, cursor_session) = crate::storage::chat_history::history_for_fork(
        &project_key,
        &task_id,
        &chat_id,
        src_chat.acp_session_id.as_deref(),
        request.cursor_id.as_deref(),
    )
    .ok_or(AcpError::BadRequest(
        "The chat can't be forked here anymore".to_string(),
    ))?;

    let cwd = std::path::PathBuf::from(&handle.working_dir);
    let forked_at_cursor = request.cursor_id.is_some();
    let new_acp_session_id = handle
        .fork_session(cwd, cursor_session, request.cursor_id)
        .await
        .map_err(|e| AcpError::Internal(e.to_string()))?;

    // 创建新 chat 行
    let now = chrono::Utc::now();
    let new_chat = tasks::ChatSession {
        id: tasks::generate_chat_id(),
        title: format!("{} (Fork)", src_chat.title),
        agent: src_chat.agent.clone(),
        acp_session_id: Some(new_acp_session_id),
        created_at: now,
        duty: src_chat.duty.clone(),
    };
    tasks::add_chat_session(&project_key, &task_id, new_chat.clone())
        .map_err(|e| AcpError::Internal(e.to_string()))?;

    // The copied history holds the source's turns; the fork has had none.
    let _ = tasks::set_chat_outcome(&project_key, &task_id, &new_chat.id, None);

    // 写入分叉点之前的历史(失败不致命 — 新 chat 从空历史起步,
    // 用户首次打开仍能通过 load_session 让 agent 端回放)
    crate::storage::chat_history::write_fork(&project_key, &task_id, &new_chat.id, history);

    // 同步 copy session.json:usage / mode / model / available_commands 等元数据
    // 让新 chat 首次打开时 ContextUsagePill / mode-picker 直接展示父 chat 的快照,
    // 而不是 fallback 到全空。`pid` 字段清零 — 新 chat 还没 spawn 进程,父进程的
    // pid 不该被任何 owner 检查认成"已上线"。新 agent SessionReady 时会用真 pid
    // 覆盖整个文件。
    if let Some(mut meta) = acp::read_session_metadata(&project_key, &task_id, &chat_id) {
        meta.pid = 0;
        // 截断后的上下文用量要等 agent 重新上报。
        if forked_at_cursor {
            meta.current_usage = None;
        }
        let dst = acp::session_json_path(&project_key, &task_id, &new_chat.id);
        if let Some(parent) = dst.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match serde_json::to_string_pretty(&meta) {
            Ok(json) => {
                if let Err(e) = std::fs::write(&dst, json) {
                    eprintln!("[fork_chat] write session.json failed (non-fatal): {}", e);
                }
            }
            Err(e) => {
                eprintln!(
                    "[fork_chat] serialize session.json failed (non-fatal): {}",
                    e
                );
            }
        }
    }

    crate::radio::publish(crate::radio::RadioEvent::ChatListChanged {
        project_id: project_id.clone(),
        task_id: task_id.clone(),
    });

    Ok(Json(ChatSessionResponse::build(
        &project_key,
        &task_id,
        &new_chat,
    )))
}

#[derive(Debug, Deserialize)]
pub struct RewindChatRequest {
    /// The session cursor right before the user message to rewind to.
    cursor_id: String,
}

/// Rewind a chat with ACP `session/rewind`: the Agent drops the session's
/// history from the user message `cursor_id` lies before, and Grove cuts the
/// chat's own history there when the Agent reports `session_rewound`. The
/// session keeps its ID. Files are not restored.
pub async fn rewind_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Json(request): Json<RewindChatRequest>,
) -> Result<StatusCode, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    require_chat_namespace(&project_key, &task_id)?;
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    let handle = acp::get_session_handle(&session_key)
        .ok_or(AcpError::NotFound("ACP session not running".to_string()))?;
    handle
        .rewind_session(request.cursor_id)
        .await
        .map_err(|e| AcpError::Internal(e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

/// Store a non-image/audio chat attachment on disk and return an ACP resource_link payload.
/// For Studio projects, files are stored in the task's input/ directory instead of chat attachments.
pub async fn upload_chat_attachment(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    body: Result<Json<UploadAttachmentRequest>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<UploadAttachmentResponse>, AcpError> {
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let Json(body) = body.map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            AcpError::PayloadTooLarge(
                "Attachment is too large. Maximum file size is 100 MiB.".into(),
            )
        } else {
            AcpError::BadRequest(error.body_text())
        }
    })?;
    // Base64 is padded to groups of four; account for padding before checking
    // the decoded size so clients cannot bypass the file limit.
    let padding = body.data.bytes().rev().take_while(|&b| b == b'=').count();
    let decoded_size = body.data.len().saturating_add(3) / 4 * 3;
    if decoded_size.saturating_sub(padding) > CHAT_ATTACHMENT_MAX_BYTES {
        return Err(AcpError::PayloadTooLarge(
            "Attachment is too large. Maximum file size is 100 MiB.".into(),
        ));
    }
    let (project_key, _, _) = resolve_project_key(&project_id)?;

    let _ = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or(AcpError::NotFound("Chat not found".to_string()))?;

    // Studio projects: store in task input/ directory so agent can access via AGENTS.md rules
    let project = workspace::load_project_by_hash(&project_key).ok().flatten();

    let stored = if let Some(ref proj) = project {
        if proj.project_type == workspace::ProjectType::Studio {
            let input_dir = workspace::studio_project_dir(&proj.path)
                .join("tasks")
                .join(&task_id)
                .join("input");
            chat_attachments::store_attachment_to_dir(
                &input_dir,
                &body.name,
                body.mime_type.as_deref(),
                &body.data,
            )
        } else {
            chat_attachments::store_attachment(
                &project_key,
                &task_id,
                &chat_id,
                &body.name,
                body.mime_type.as_deref(),
                &body.data,
            )
        }
    } else {
        chat_attachments::store_attachment(
            &project_key,
            &task_id,
            &chat_id,
            &body.name,
            body.mime_type.as_deref(),
            &body.data,
        )
    }
    .map_err(|e| AcpError::Internal(e.to_string()))?;

    Ok(Json(UploadAttachmentResponse {
        r#type: "resource_link".to_string(),
        uri: stored.uri,
        name: stored.name,
        mime_type: stored.mime_type,
        size: stored.size,
    }))
}

// ─── Chat WebSocket Handler ─────────────────────────────────────────────────

#[derive(Default, Deserialize)]
pub struct ImportConnectQuery {
    #[serde(default)]
    import: bool,
    #[serde(default)]
    attach_only: bool,
}

/// WebSocket upgrade handler for per-chat ACP sessions
pub async fn chat_ws_handler(
    ws: WebSocketUpgrade,
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Query(query): Query<ImportConnectQuery>,
) -> Result<Response, AcpError> {
    let (project_key, project_path, project_name) = resolve_project_key(&project_id)?;

    let task = resolve_chat_task_context(&project_key, &task_id)?;

    // Find the chat session
    let chat = tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or(AcpError::NotFound("Chat not found".to_string()))?;

    // Resolve agent command from the chat's stored agent.
    //
    // Custom Agent (persona) ids resolve to their underlying base_agent here;
    // the persona's system_prompt is then injected once on the **create**
    // session path (not on Resume) inside the ACP session bootstrap.
    let (effective_agent, persona_injection) =
        match crate::storage::custom_agent::try_get_persona(&chat.agent) {
            Ok(Some(persona)) => {
                // Always pass an injection bundle when the agent string is a
                // persona id — even with empty system_prompt, the model/mode/
                // effort still need to be applied on Create.
                let injection = Some(acp::PersonaInjection::from_persona(&persona));
                (persona.base_agent.clone(), injection)
            }
            _ => (chat.agent.clone(), None),
        };
    let resolved = acp::resolve_agent(&effective_agent).ok_or_else(|| {
        AcpError::Internal(
            crate::plugins::missing_agent_reason(&effective_agent)
                .unwrap_or_else(|| format!("Unknown agent: {}", effective_agent)),
        )
    })?;

    let mut env_vars = build_grove_env(
        &project_key,
        &project_path,
        &project_name,
        &task,
        Some(&chat_id),
    );
    let mut working_dir = std::path::PathBuf::from(&task.worktree_path);
    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    // A Studio task made by an older Grove gets the current contract before
    // its Agent reads it. Only a generated contract is ever rewritten.
    if !acp::session_exists(&session_key) {
        if let Err(error) =
            crate::operations::tasks::refresh_studio_task_contract(&working_dir, &task.name)
        {
            eprintln!(
                "[acp] Failed to refresh the Studio contract in {}: {error}",
                working_dir.display()
            );
        }
    }
    let mut additional_mcp_servers = Vec::new();
    let mut mcp_server_policy = crate::acp::McpServerPolicy::WorkingSession;

    // A recoverable project Automation Run uses an ordinary TaskChat, but a
    // newly attached Agent process must regain the Run-specific MCP bindings.
    // Existing live handles already own their original bindings and token.
    if !acp::session_exists(&session_key) {
        if let Ok(Some(run_id)) = crate::storage::automations::nonterminal_run_id_for_chat(
            &project_key,
            &task_id,
            &chat_id,
        ) {
            if let Ok(Some(run)) = crate::storage::automations::get_run(&run_id) {
                if run.execution_scope == "project_run" {
                    if let Ok(Some(automation)) =
                        crate::storage::automations::get(&run.automation_id)
                    {
                        if let Some(handler) =
                            crate::automation::consumer::get(&automation.handler_key)
                        {
                            let bindings = handler
                                .runtime_bindings(crate::automation::consumer::RuntimeContext {
                                    automation: &automation,
                                    run: &run,
                                })
                                .map_err(|error| AcpError::Internal(error.to_string()))?;
                            working_dir = bindings.working_dir;
                            env_vars.extend(bindings.env_vars);
                            additional_mcp_servers = bindings.additional_mcp_servers;
                            mcp_server_policy = bindings.mcp_server_policy;
                        }
                    }
                }
            }
        }
    }

    let mut resolved = resolved;
    apply_agent_launch(&effective_agent, &mut resolved, &mut env_vars);

    let config = AcpStartConfig {
        agent_command: resolved.command,
        agent_name: resolved.agent_name,
        agent_args: resolved.args,
        working_dir,
        env_vars,
        project_key,
        task_id,
        chat_id: Some(chat_id),
        artifact_dir: None,
        additional_mcp_servers,
        mcp_server_policy,
        agent_type: resolved.agent_type,
        remote_url: resolved.url,
        remote_auth: resolved.auth_header,
        suppress_initial_connecting: false,
        import_session: query.import,
        persona_injection,
    };

    Ok(ws.on_upgrade(move |socket| handle_acp_ws(socket, session_key, config, query.attach_only)))
}

// ─── History & Take Control Handlers ─────────────────────────────────────────

#[derive(Deserialize)]
pub struct HistoryQuery {
    /// Only what came after the event with this number.
    pub offset: Option<u64>,
    pub recent_turns: Option<usize>,
    /// Page backwards: only consider history before this number. Pair with
    /// `recent_turns`; the response's `start` is the cursor for the next page.
    pub before: Option<u64>,
    /// Everything from this number on, the turns a reader already shows.
    pub from: Option<u64>,
    #[serde(default = "default_true")]
    pub include_media: bool,
    #[serde(default = "default_true")]
    pub include_tool_details: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize)]
pub(crate) struct HistoryResponse {
    events: Vec<serde_json::Value>,
    /// The number of the newest event; `offset` goes on from it.
    total: u64,
    /// The number this window begins with, 0 when nothing comes before it;
    /// `before` goes back from it.
    start: u64,
    omitted_turns: usize,
    /// What the reader has was rewritten since: load the history again.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    resync: bool,
    /// The latest activity of each Subagent in this window.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    subagent_activity: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<HistoryContext>,
    session: Option<acp::SessionMetadata>,
    runtime: HistoryRuntime,
}

#[derive(Serialize)]
struct HistoryRuntime {
    active: bool,
    busy: Option<bool>,
}

#[derive(Default, Serialize)]
struct HistoryAttachmentCounts {
    image: usize,
    audio: usize,
    resource: usize,
}

/// Small state needed to render a suffix of a chat without transferring its old events.
#[derive(Default, Serialize)]
struct HistoryContext {
    attachment_counts: HistoryAttachmentCounts,
    read_memory_ids: Vec<String>,
    // Retained as empty compatibility fields. Plans now come exclusively from
    // the returned event window, including updates/removals within those turns.
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_entries: Option<Vec<PlanEntryMsg>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_file_path: Option<String>,
    plan_documents: Vec<acp::PlanDocument>,
    native_plans_seen: bool,
    /// Every Subagent of the session, those of earlier turns included.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    subagents: Vec<serde_json::Value>,
}

/// Apply what `update` says about a Subagent to what is known of it.
fn merge_subagent(known: &mut acp::SubagentUpdateData, update: &acp::SubagentUpdateData) {
    use agent_client_protocol::schema::MaybeUndefined;
    macro_rules! patch {
        ($field:ident) => {
            if !matches!(update.$field, MaybeUndefined::Undefined) {
                known.$field = update.$field.clone();
            }
        };
    }
    patch!(title);
    patch!(description);
    patch!(capabilities);
    patch!(state);
    patch!(cwd);
}

/// The Subagents of a session in the order they started, each as it is now.
fn all_subagents(history: &[AcpUpdate]) -> Vec<acp::SubagentUpdateData> {
    let mut found: Vec<acp::SubagentUpdateData> = Vec::new();
    let mut places: HashMap<&str, usize> = HashMap::new();
    for event in history {
        let AcpUpdate::SubagentUpdate { update } = event else {
            continue;
        };
        match places.get(update.session_id.as_str()) {
            Some(place) => merge_subagent(&mut found[*place], update),
            None => {
                places.insert(&update.session_id, found.len());
                let mut first = update.clone();
                first.snapshot = false;
                found.push(first);
            }
        }
    }
    found
}

fn history_context(history: &[AcpUpdate], start: usize) -> HistoryContext {
    let mut context = HistoryContext::default();
    let mut tools: HashMap<String, (String, Vec<ToolCallInputData>, String)> = HashMap::new();
    let mut tool_names: HashMap<String, String> = HashMap::new();
    let mut tool_order = Vec::new();
    let mut visible_tools = std::collections::HashSet::new();
    for (index, update) in history.iter().enumerate() {
        if let AcpUpdate::UserMessage { attachments, .. } = update {
            for attachment in attachments {
                match attachment {
                    ContentBlockData::Image { .. } => context.attachment_counts.image += 1,
                    ContentBlockData::Audio { .. } => context.attachment_counts.audio += 1,
                    ContentBlockData::ResourceLink { .. } | ContentBlockData::Resource { .. } => {
                        context.attachment_counts.resource += 1;
                    }
                    ContentBlockData::Text { .. } => {}
                }
            }
        }
        if !matches!(
            update,
            AcpUpdate::ToolCall { .. }
                | AcpUpdate::ToolCallUpdate { .. }
                | AcpUpdate::ToolCallV1 { .. }
                | AcpUpdate::ToolCallUpdateV1 { .. }
        ) {
            continue;
        }
        match ServerMessage::from(update.clone()) {
            ServerMessage::ToolCall {
                id,
                name,
                title,
                input,
                status,
                ..
            } => {
                if index >= start {
                    visible_tools.insert(id.clone());
                }
                if let Some(name) = name {
                    tool_names.insert(id.clone(), name);
                }
                if !tools.contains_key(&id) {
                    tool_order.push(id.clone());
                }
                tools.insert(id, (title, input, status.unwrap_or_default()));
            }
            ServerMessage::ToolCallUpdate {
                id,
                name,
                title,
                input,
                status,
                ..
            } => {
                if index >= start {
                    visible_tools.insert(id.clone());
                }
                if let Some(name) = name {
                    tool_names.insert(id.clone(), name);
                }
                if !tools.contains_key(&id) {
                    tool_order.push(id.clone());
                }
                let tool = tools.entry(id).or_default();
                if let Some(title) = title {
                    tool.0 = title;
                }
                if let Some(input) = input {
                    tool.1 = input;
                }
                if !status.is_empty() {
                    tool.2 = status;
                }
            }
            _ => {}
        }
    }
    let mut seen = std::collections::HashSet::new();
    for id in tool_order {
        if !visible_tools.contains(&id) {
            continue;
        }
        let Some((title, input, status)) = tools.get(&id) else {
            continue;
        };
        if status != "completed" {
            continue;
        }
        let tool_name = input
            .iter()
            .find(|field| field.label.trim().eq_ignore_ascii_case("tool"))
            .map(|field| field.value.trim());
        let memory_read = match tool_names.get(&id) {
            Some(name) => acp::is_grove_memory_read_name(name),
            None => {
                tool_name.is_some_and(|name| name.eq_ignore_ascii_case("memory_read"))
                    || title.trim().to_ascii_lowercase().ends_with("memory_read")
            }
        };
        if !memory_read {
            continue;
        }
        if let Some(entity_id) = input
            .iter()
            .find(|field| {
                field
                    .label
                    .to_ascii_lowercase()
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .collect::<String>()
                    .ends_with("entityid")
            })
            .map(|field| field.value.trim())
            .filter(|value| !value.is_empty())
        {
            if seen.insert(entity_id.to_owned()) {
                context.read_memory_ids.push(entity_id.to_owned());
            }
        }
    }
    context
}

fn history_start_for_recent_turns(history: &[AcpUpdate], turns: usize) -> (usize, usize) {
    if turns == 0 {
        return (0, 0);
    }
    let mut seen_message_ids = std::collections::HashSet::new();
    let mut local_message_ids = std::collections::HashSet::new();
    let starts: Vec<usize> = history
        .iter()
        .enumerate()
        .filter_map(|(index, update)| match update {
            AcpUpdate::UserMessage {
                message_id,
                client_message_id,
                ..
            } => {
                if let Some(id) = client_message_id {
                    local_message_ids.insert(id.clone());
                }
                match message_id {
                    Some(id) => seen_message_ids.insert(format!("v1:{id}")).then_some(index),
                    None => Some(index),
                }
            }
            AcpUpdate::V2MessageBind {
                client_message_id,
                message_id,
            } => {
                // This protocol message is already represented by the local
                // user event immediately preceding its binding.
                if local_message_ids.contains(client_message_id) {
                    seen_message_ids.insert(format!("v2:{message_id}"));
                }
                None
            }
            AcpUpdate::V2MessageUpdate { update } => {
                let id = match update {
                    agent_client_protocol::v2::schema::SessionUpdate::UserMessage(message) => {
                        &message.message_id
                    }
                    agent_client_protocol::v2::schema::SessionUpdate::UserMessageChunk(chunk) => {
                        &chunk.message_id
                    }
                    _ => return None,
                };
                seen_message_ids.insert(format!("v2:{id}")).then_some(index)
            }
            _ => None,
        })
        .collect();
    if starts.len() <= turns {
        (0, 0)
    } else {
        (starts[starts.len() - turns], starts.len() - turns)
    }
}

/// Keep the turn boundary strict. Seed only the metadata needed to attribute
/// activity inside the window, immediately before that activity, never old text.
fn history_window(
    history: &[AcpUpdate],
    start: usize,
    pending_permission: Option<&str>,
) -> Vec<AcpUpdate> {
    let mut children: HashMap<String, acp::SubagentUpdateData> = HashMap::new();
    let mut visible = std::collections::HashSet::new();
    let mut events = Vec::new();
    fn ensure_child(
        id: &str,
        children: &HashMap<String, acp::SubagentUpdateData>,
        visible: &mut std::collections::HashSet<String>,
        events: &mut Vec<AcpUpdate>,
    ) {
        let Some(child) = children.get(id) else {
            return;
        };
        if !visible.insert(id.to_owned()) {
            return;
        }
        ensure_child(&child.parent_session_id, children, visible, events);
        let mut update = child.clone();
        update.snapshot = false;
        events.push(AcpUpdate::SubagentUpdate { update });
    }
    for (index, event) in history.iter().enumerate() {
        let mut repeated_state = false;
        if let AcpUpdate::SubagentUpdate { update } = event {
            let existed = children.contains_key(&update.session_id);
            let previous = children
                .entry(update.session_id.clone())
                .or_insert_with(|| update.clone());
            let before = previous.clone();
            merge_subagent(previous, update);
            repeated_state = existed && *previous == before;
        }
        if index < start {
            continue;
        }
        match event {
            AcpUpdate::SubagentUpdate { update } if !update.snapshot => {
                if !visible.contains(&update.session_id) {
                    // Older versions persisted reconnect snapshots without a
                    // marker. Repeating unchanged metadata is not new activity.
                    // A later child event will seed its identity when needed.
                    if repeated_state {
                        continue;
                    }
                    ensure_child(&update.session_id, &children, &mut visible, &mut events);
                    continue;
                }
            }
            AcpUpdate::SubagentEvent { session_id, .. } => {
                ensure_child(session_id, &children, &mut visible, &mut events);
            }
            _ => {}
        }
        events.push(event.clone());
    }
    // A live permission may predate the selected turns. Keep just its request
    // and child identity so limiting history cannot strand a waiting Agent.
    if let Some(id) = pending_permission {
        if let Some(event) = history[..start].iter().rev().find(|event| {
            let request = match event { AcpUpdate::SubagentEvent { event, .. } => event.as_ref(), _ => event };
            matches!(request, AcpUpdate::PermissionRequest { id: request_id, .. } if request_id == id)
        }) {
            if let AcpUpdate::SubagentEvent { session_id, .. } = event {
                ensure_child(session_id, &children, &mut visible, &mut events);
            }
            events.push(event.clone());
        }
    }
    events
}

fn trim_history_payload(
    value: &mut serde_json::Value,
    include_media: bool,
    include_tool_details: bool,
) {
    match value {
        serde_json::Value::Object(object) => {
            if !include_tool_details
                && matches!(
                    object.get("type").and_then(|v| v.as_str()),
                    Some("tool_call" | "tool_call_update" | "tool_call_v1" | "tool_call_update_v1")
                )
            {
                for field in [
                    "raw_input",
                    "input",
                    "output",
                    "content",
                    "display_content",
                    "legacy_raw_input",
                    "legacy_raw_output",
                    "legacy_content",
                ] {
                    object.remove(field);
                }
            }
            if !include_tool_details
                && object.get("type").and_then(|v| v.as_str()) == Some("terminal_output_update")
            {
                object.insert("output".into(), serde_json::Value::String(String::new()));
            }
            if !include_media
                && matches!(
                    object.get("type").and_then(|v| v.as_str()),
                    Some("image" | "audio")
                )
            {
                object.remove("data");
            }
            for child in object.values_mut() {
                trim_history_payload(child, include_media, include_tool_details);
            }
        }
        serde_json::Value::Array(items) => {
            for child in items {
                trim_history_payload(child, include_media, include_tool_details);
            }
        }
        _ => {}
    }
}

/// Later events that still change what is in `page`: an answer, the end of a
/// tool call, the last output of a terminal, a withdrawn cursor. A page of
/// earlier turns is read on its own and would show the state in between.
fn late_updates(page: &[AcpUpdate], later: &[AcpUpdate]) -> Vec<AcpUpdate> {
    fn key(event: &AcpUpdate) -> Option<(&'static str, String)> {
        match event {
            AcpUpdate::SubagentEvent { event, .. } => key(event),
            AcpUpdate::PermissionRequest { id, .. } | AcpUpdate::PermissionResponse { id, .. } => {
                Some(("permission", id.clone()))
            }
            AcpUpdate::ToolCall { id, .. }
            | AcpUpdate::ToolCallUpdate { id, .. }
            | AcpUpdate::ToolCallV1 { id, .. }
            | AcpUpdate::ToolCallUpdateV1 { id, .. } => Some(("tool", id.clone())),
            AcpUpdate::V2ToolUpdate { update } => serde_json::to_value(update)
                .ok()?
                .get("toolCallId")?
                .as_str()
                .map(|id| ("tool", id.to_owned())),
            AcpUpdate::ForkPoint { cursor_id, .. } => Some(("cursor", cursor_id.clone())),
            AcpUpdate::PlanDocumentUpdate { plan } => serde_json::to_value(plan)
                .ok()?
                .get("plan_id")?
                .as_str()
                .map(|id| ("plan", id.to_owned())),
            AcpUpdate::PlanDocumentRemoved { plan_id } => Some(("plan", plan_id.clone())),
            AcpUpdate::CompactionUpdate { update } => serde_json::to_value(update)
                .ok()?
                .get("id")?
                .as_str()
                .map(|id| ("compaction", id.to_owned())),
            AcpUpdate::CompactionSummaryChunk { id, .. } => Some(("compaction", id.clone())),
            _ => None,
        }
    }
    fn starts(event: &AcpUpdate) -> bool {
        match event {
            AcpUpdate::SubagentEvent { event, .. } => starts(event),
            AcpUpdate::PermissionResponse { .. } | AcpUpdate::PlanDocumentRemoved { .. } => false,
            AcpUpdate::ToolCallUpdate { .. } => false,
            AcpUpdate::ToolCallUpdateV1 { title, .. } => title.is_some(),
            _ => true,
        }
    }
    let known: std::collections::HashSet<_> = page
        .iter()
        .filter(|event| starts(event))
        .filter_map(key)
        .collect();
    let mut terminals = std::collections::HashSet::new();
    let mut late = Vec::new();
    let named_terminals = |event: &AcpUpdate| -> Vec<String> {
        fn walk(value: &serde_json::Value, found: &mut Vec<String>) {
            match value {
                serde_json::Value::Object(object) => {
                    for key in ["terminal_id", "terminalId"] {
                        if let Some(id) = object.get(key).and_then(|id| id.as_str()) {
                            found.push(id.to_owned());
                        }
                    }
                    object.values().for_each(|child| walk(child, found));
                }
                serde_json::Value::Array(items) => {
                    items.iter().for_each(|child| walk(child, found));
                }
                _ => {}
            }
        }
        let mut found = Vec::new();
        if matches!(key(event), Some(("tool", _))) {
            if let Ok(value) = serde_json::to_value(event) {
                walk(&value, &mut found);
            }
        }
        found
    };
    for event in page {
        terminals.extend(named_terminals(event));
    }
    for event in later {
        let applies = match event {
            AcpUpdate::TerminalOutputUpdate { terminal_id, .. }
            | AcpUpdate::V2TerminalOutputUpdate { terminal_id, .. } => {
                terminals.contains(terminal_id)
            }
            _ => key(event).is_some_and(|key| known.contains(&key)),
        };
        if applies {
            terminals.extend(named_terminals(event));
            late.push(event.clone());
        }
    }
    late
}

/// Whether `update` is the work of a Subagent in `watched`, or a message
/// another Subagent exchanged with one.
fn concerns_open_subagent(update: &AcpUpdate, watched: &std::collections::HashSet<String>) -> bool {
    let AcpUpdate::SubagentEvent {
        session_id, event, ..
    } = update
    else {
        return true;
    };
    watched.contains(session_id)
        || matches!(event.as_ref(), AcpUpdate::SessionMessage { sender, recipient, .. }
            if [sender, recipient].into_iter().flatten().any(|id| watched.contains(id)))
}

/// What a connection is sent for `update`. A Subagent it hasn't opened only
/// reports what needs an answer and what it is doing right now.
fn subagent_message(update: AcpUpdate, open: bool) -> Option<ServerMessage> {
    let AcpUpdate::SubagentEvent {
        session_id, event, ..
    } = &update
    else {
        return Some(update.into());
    };
    let request = matches!(
        event.as_ref(),
        AcpUpdate::PermissionRequest { .. }
            | AcpUpdate::PermissionResponse { .. }
            | AcpUpdate::AskForm { .. }
            | AcpUpdate::ElicitationRequest { .. }
            | AcpUpdate::ElicitationResolved { .. }
            | AcpUpdate::ElicitationValidationError { .. }
            | AcpUpdate::ElicitationComplete { .. }
    );
    if open || request {
        return Some(update.into());
    }
    let (text, append) = match chat_history::activity_of(event)? {
        chat_history::Activity::Text(text) => (text, true),
        chat_history::Activity::Tool(name) => (name, false),
    };
    Some(ServerMessage::SubagentActivity {
        session_id: session_id.clone(),
        text: text.chars().take(chat_history::PREVIEW_CHARS).collect(),
        append,
    })
}

fn chat_image_base(project_id: &str, task_id: &str, chat_id: &str) -> String {
    format!("/api/v1/projects/{project_id}/tasks/{task_id}/chats/{chat_id}/images/")
}

fn history_payload(
    events: Vec<AcpUpdate>,
    image_base: &str,
    include_media: bool,
    include_tool_details: bool,
) -> Vec<serde_json::Value> {
    events
        .into_iter()
        .map(|update| {
            let mut value = serde_json::to_value(ServerMessage::from(update)).unwrap_or_default();
            trim_history_payload(&mut value, include_media, include_tool_details);
            if include_media {
                address_images(&mut value, image_base);
            }
            value
        })
        .collect()
}

/// Tell the reader where to get each image the history keeps in a file.
fn address_images(value: &mut serde_json::Value, base: &str) {
    match value {
        serde_json::Value::Object(object) => {
            let stored = (object.get("type").and_then(|v| v.as_str()) == Some("image")
                && object.get("data").and_then(|v| v.as_str()) == Some(""))
            .then(|| object.get("uri").and_then(|v| v.as_str()))
            .flatten()
            .and_then(crate::storage::chat_records::stored_image_name)
            .map(|name| format!("{base}{name}"));
            if let Some(src) = stored {
                object.insert("src".into(), src.into());
            }
            for child in object.values_mut() {
                address_images(child, base);
            }
        }
        serde_json::Value::Array(items) => {
            for child in items {
                address_images(child, base);
            }
        }
        _ => {}
    }
}

/// GET /api/v1/projects/{id}/tasks/{taskId}/chats/{chatId}/images/{name}
///
/// An image of the Chat's history. Named by its content, so it never changes.
pub async fn get_chat_image(
    Path((project_id, task_id, chat_id, name)): Path<(String, String, String, String)>,
) -> Result<axum::response::Response, AcpError> {
    use axum::response::IntoResponse;
    let missing = || AcpError::NotFound("Image not found".to_string());
    let mime = crate::storage::chat_records::stored_image_type(&name).ok_or_else(missing)?;
    if [&task_id, &chat_id]
        .iter()
        .any(|part| part.contains(['/', '\\']) || part.starts_with('.'))
    {
        return Err(missing());
    }
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    let path = chat_attachments::attachments_dir(&project_key, &task_id, &chat_id).join(&name);
    let bytes = tokio::fs::read(path).await.map_err(|_| missing())?;
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, mime),
            (
                axum::http::header::CACHE_CONTROL,
                "private, max-age=31536000, immutable",
            ),
            (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                axum::http::header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            ),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct SubagentHistoryQuery {
    session_id: String,
    #[serde(default = "default_true")]
    include_media: bool,
    #[serde(default = "default_true")]
    include_tool_details: bool,
}

#[derive(Serialize)]
pub(crate) struct SubagentHistoryResponse {
    events: Vec<serde_json::Value>,
    /// Live events up to this number are already in `events`.
    total: u64,
}

/// GET /api/v1/projects/{id}/tasks/{taskId}/chats/{chatId}/subagent-history?session_id=ID
///
/// Everything one Subagent did, read when it is opened.
pub async fn get_subagent_history(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Query(params): Query<SubagentHistoryQuery>,
) -> Result<Json<SubagentHistoryResponse>, AcpError> {
    let image_base = chat_image_base(&project_id, &task_id, &chat_id);
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    let (records, total) = tokio::task::spawn_blocking(move || {
        chat_history::load_subagent(&project_key, &task_id, &chat_id, &params.session_id)
    })
    .await
    .map_err(|e| AcpError::Internal(e.to_string()))?;
    let events = history_payload(
        records.into_iter().map(|record| record.event).collect(),
        &image_base,
        params.include_media,
        params.include_tool_details,
    );
    Ok(Json(SubagentHistoryResponse { events, total }))
}

/// GET /api/v1/projects/{id}/tasks/{taskId}/chats/{chatId}/history?offset=N
///
/// Returns chat history from the given offset.
pub async fn get_chat_history(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Query(params): Query<HistoryQuery>,
) -> Result<Json<HistoryResponse>, AcpError> {
    let (project_key, _, _) = resolve_project_key(&project_id)?;

    let session_key = format!("{project_key}:{task_id}:{chat_id}");
    let access = acp::discover_session(&project_key, &task_id, &chat_id, &session_key);
    let pending_permission = match &access {
        Some(acp::SessionAccess::Local(handle)) => handle.pending_permission_id(),
        _ => None,
    };
    let rewrite = match &access {
        // Its own Grove writes this history.
        Some(acp::SessionAccess::Remote { .. }) => chat_history::Rewrite::Never,
        Some(acp::SessionAccess::Local(handle))
            if handle.is_busy.load(std::sync::atomic::Ordering::Relaxed) =>
        {
            chat_history::Rewrite::Layout
        }
        _ => chat_history::Rewrite::Full,
    };
    let runtime = match access {
        Some(acp::SessionAccess::Local(handle)) => HistoryRuntime {
            active: true,
            busy: Some(handle.is_busy.load(std::sync::atomic::Ordering::Relaxed)),
        },
        // A different Grove process can still be running the compaction.
        Some(acp::SessionAccess::Remote { .. }) => HistoryRuntime {
            active: true,
            busy: None,
        },
        None => HistoryRuntime {
            active: false,
            busy: Some(false),
        },
    };
    let session = acp::read_session_metadata(&project_key, &task_id, &chat_id);
    let offset = params.offset.unwrap_or(0);
    let image_base = chat_image_base(&project_id, &task_id, &chat_id);
    let opened = tokio::task::spawn_blocking(move || {
        if offset > 0 {
            chat_history::follow_history(&project_key, &task_id, &chat_id)
        } else {
            chat_history::open_history(&project_key, &task_id, &chat_id, rewrite)
        }
    })
    .await
    .map_err(|e| AcpError::Internal(e.to_string()))?;
    Ok(Json(history_response(
        &opened,
        &params,
        pending_permission.as_deref(),
        &image_base,
        session,
        runtime,
    )))
}

/// The part of a history that `params` asks for.
fn history_response(
    opened: &chat_history::OpenHistory,
    params: &HistoryQuery,
    pending_permission: Option<&str>,
    image_base: &str,
    session: Option<acp::SessionMetadata>,
    runtime: HistoryRuntime,
) -> HistoryResponse {
    let offset = params.offset.unwrap_or(0);
    let total = opened.total();
    // The event the reader ended with is gone: folded into another, or rewound.
    let resync = offset > 0 && !opened.records.iter().any(|record| record.last == offset);
    // An earlier page is finished history: no pending permission or context.
    let paging_back = params.before.is_some();
    let numbers: Vec<u64> = opened.records.iter().map(|record| record.seq).collect();
    let full: Vec<AcpUpdate> = opened
        .records
        .iter()
        .map(|record| record.event.clone())
        .collect();
    let end = params.before.map_or(full.len(), |before| {
        numbers.partition_point(|seq| *seq < before)
    });
    let history = &full[..end];
    let (start, omitted_turns) = if resync {
        (end, 0)
    } else if offset > 0 {
        (numbers.partition_point(|seq| *seq <= offset), 0)
    } else if let Some(from) = params.from {
        (numbers.partition_point(|seq| *seq < from).min(end), 0)
    } else {
        history_start_for_recent_turns(history, params.recent_turns.unwrap_or(0).min(10_000))
    };
    // Incremental polling also needs identity for a previously omitted child
    // that resumes activity; reducers upsert the metadata without moving cards.
    let mut window = history_window(
        history,
        start,
        if offset == 0 && !paging_back {
            pending_permission
        } else {
            None
        },
    );
    if paging_back {
        let late = late_updates(&full[start..end], &full[end..]);
        window.extend(late);
    }
    let context = (offset == 0 && !paging_back).then(|| {
        let mut context = history_context(history, start);
        if start > 0 {
            context.subagents = history_payload(
                all_subagents(history)
                    .into_iter()
                    .map(|update| AcpUpdate::SubagentUpdate { update })
                    .collect(),
                image_base,
                params.include_media,
                params.include_tool_details,
            );
        }
        context
    });
    let named = context.iter().flat_map(|context| {
        context
            .subagents
            .iter()
            .filter_map(|update| update.get("session_id")?.as_str())
    });
    let subagent_activity = window
        .iter()
        .filter_map(|event| match event {
            AcpUpdate::SubagentUpdate { update } => Some(update.session_id.as_str()),
            _ => None,
        })
        .chain(named)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .filter_map(|id| Some((id.to_owned(), opened.subagent_preview(id)?)))
        .collect();
    let events = history_payload(
        window,
        image_base,
        params.include_media,
        params.include_tool_details,
    );

    HistoryResponse {
        events,
        total,
        start: if start == 0 {
            0
        } else {
            numbers.get(start).copied().unwrap_or(total + 1)
        },
        omitted_turns,
        resync,
        subagent_activity,
        context,
        session,
        runtime,
    }
}

#[derive(Serialize)]
pub struct TakeControlResponse {
    pub success: bool,
    /// Not taken: the owner is in a turn, or doesn't say.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub maybe_busy: bool,
}

#[derive(Default, Deserialize)]
pub struct TakeControlQuery {
    /// Leave the session alone unless its owner says that no turn is going on.
    #[serde(default)]
    pub only_if_idle: bool,
}

#[derive(Serialize)]
pub struct ReconnectChatResponse {
    pub success: bool,
}

/// POST /api/v1/projects/{id}/tasks/{taskId}/chats/{chatId}/take-control
///
/// Kill the remote session owner so the Web frontend can take over.
pub async fn take_control(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
    Query(query): Query<TakeControlQuery>,
) -> Result<Json<TakeControlResponse>, AcpError> {
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;

    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);

    match acp::discover_session(&project_key, &task_id, &chat_id, &session_key) {
        Some(acp::SessionAccess::Remote { sock_path, .. }) => {
            if query.only_if_idle && !matches!(acp::owner::ask(&sock_path).await, Some((_, false)))
            {
                return Ok(Json(TakeControlResponse {
                    success: false,
                    maybe_busy: true,
                }));
            }

            // Send Kill command to the remote owner
            let kill_cmd = acp::SocketCommand::Kill;
            let _ = acp::send_socket_command(&sock_path, &kill_cmd)
                .await
                .map_err(|e| AcpError::Internal(format!("Failed to kill remote session: {}", e)))?;

            // The owner closes its Agent session before its socket goes away,
            // which can take seconds. Returning earlier lets the caller find
            // the old owner still there and stay read-only, while the old
            // owner's own window reconnects and takes the session back.
            wait_until_released(&project_key, &task_id, &chat_id, &session_key).await?;

            Ok(Json(TakeControlResponse {
                success: true,
                maybe_busy: false,
            }))
        }
        Some(acp::SessionAccess::Local(_)) | None => {
            // Already local or no session — success
            Ok(Json(TakeControlResponse {
                success: true,
                maybe_busy: false,
            }))
        }
    }
}

/// Wait for a stopped ACP owner's handle and socket to disappear, so the next
/// connection starts a fresh owner instead of observing the old one.
async fn wait_until_released(
    project_key: &str,
    task_id: &str,
    chat_id: &str,
    session_key: &str,
) -> Result<(), AcpError> {
    // `session/close` has a three-second best-effort timeout. Allow enough
    // room for that plus subprocess/socket cleanup.
    for _ in 0..200 {
        if acp::discover_session(project_key, task_id, chat_id, session_key).is_none() {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    Err(AcpError::Internal(
        "Timed out while stopping the existing ACP session".to_string(),
    ))
}

/// POST /api/v1/projects/{id}/tasks/{taskId}/chats/{chatId}/reconnect
///
/// Stop the current ACP owner and wait for its handle/socket to disappear.
/// The following browser WebSocket connection then starts a fresh ACP process
/// which resumes or loads the persisted Agent session through the normal path.
pub async fn reconnect_chat(
    Path((project_id, task_id, chat_id)): Path<(String, String, String)>,
) -> Result<Json<ReconnectChatResponse>, AcpError> {
    crate::storage::buddies::ensure_session_writable(&chat_id)
        .map_err(|e| AcpError::BadRequest(e.to_string()))?;
    let (project_key, _, _) = resolve_project_key(&project_id)?;
    tasks::get_chat_session(&project_key, &task_id, &chat_id)
        .map_err(|e| AcpError::Internal(e.to_string()))?
        .ok_or(AcpError::NotFound("Chat not found".to_string()))?;

    let session_key = format!("{}:{}:{}", project_key, task_id, chat_id);
    match acp::discover_session(&project_key, &task_id, &chat_id, &session_key) {
        Some(acp::SessionAccess::Local(handle)) => {
            // The command loop may be blocked in initialize/load/prompt.
            // Cancel the transport directly rather than queueing Kill behind it.
            handle.request_shutdown();
        }
        Some(acp::SessionAccess::Remote { sock_path, .. }) => {
            tokio::time::timeout(
                std::time::Duration::from_secs(3),
                acp::send_socket_command(&sock_path, &acp::SocketCommand::Kill),
            )
            .await
            .map_err(|_| {
                AcpError::Internal("Timed out requesting the previous ACP session to stop".into())
            })?
            .map_err(|e| AcpError::Internal(format!("Failed to stop remote ACP session: {}", e)))?;
        }
        None => {}
    }

    // Never start a replacement process concurrently with the old owner.
    wait_until_released(&project_key, &task_id, &chat_id, &session_key).await?;
    Ok(Json(ReconnectChatResponse { success: true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_turn_reaches_the_timeline_under_its_wire_name() {
        let update: AcpUpdate = serde_json::from_str(
            &serde_json::to_string(&AcpUpdate::QuietTurn {
                reason: "nothing new".into(),
            })
            .unwrap(),
        )
        .unwrap();
        let window = history_window(std::slice::from_ref(&update), 0, None);
        assert_eq!(window.len(), 1);
        let wire = serde_json::to_value(ServerMessage::from(window[0].clone())).unwrap();
        assert_eq!(wire["type"], "quiet_turn");
        assert_eq!(wire["reason"], "nothing new");
    }

    #[test]
    fn chat_project_resolution_does_not_depend_on_buddy_discovery() {
        use crate::storage::{
            buddies::{self, test_support},
            database,
        };
        let _lock = database::test_lock().blocking_lock();
        let _store = test_support::Store::new();
        let conn = database::try_connection().unwrap();
        let buddy = test_support::seed_buddy(&conn, "buddy-api");
        buddies::archive(&conn, &buddy.id).unwrap();
        drop(conn);
        assert!(workspace::load_projects().unwrap().is_empty());
        let (key, path, name) = resolve_project_key(&buddy.project_hash)
            .unwrap_or_else(|_| panic!("Buddy project must resolve independently of discovery"));
        assert_eq!(key, buddy.project_hash);
        assert_eq!(
            std::path::PathBuf::from(path),
            buddies::project_directory(&buddy.id).unwrap()
        );
        assert_eq!(name, buddy.id);
        assert!(matches!(
            resolve_project_key("missing"),
            Err(AcpError::NotFound(_))
        ));
    }

    #[test]
    fn subagent_wire_uses_the_same_tool_schema_inside_the_child_envelope() {
        let update: AcpUpdate = serde_json::from_value(serde_json::json!({
            "type": "subagent_event", "session_id": "child",
            "event": { "type": "tool_call_update_v1", "id": "shared-tool-id", "status": "completed" }
        })).unwrap();
        let wire = serde_json::to_value(ServerMessage::from(update)).unwrap();
        assert_eq!(wire["type"], "subagent_event");
        assert_eq!(wire["session_id"], "child");
        assert_eq!(wire["event"]["type"], "tool_call_update");
        assert_eq!(wire["event"]["id"], "shared-tool-id");
    }

    #[test]
    fn recent_history_keeps_strict_turns_and_attributes_child_activity() {
        let parse = |value| serde_json::from_value::<AcpUpdate>(value).unwrap();
        let history = vec![
            parse(serde_json::json!({"type":"user_message","text":"First task"})),
            parse(
                serde_json::json!({"type":"subagent_update","session_id":"child","parent_session_id":"root","title":"Reviewer","state":{"state":"running"}}),
            ),
            parse(serde_json::json!({"type":"user_message","text":"Continue"})),
            parse(
                serde_json::json!({"type":"subagent_event","session_id":"child","event":{"type":"message_chunk","text":"Still working"}}),
            ),
        ];
        assert_eq!(history_start_for_recent_turns(&history, 1), (2, 1));
        let window = history_window(&history, 2, None);
        assert_eq!(window.len(), 3);
        assert!(matches!(&window[0], AcpUpdate::UserMessage { text, .. } if text == "Continue"));
        assert!(
            matches!(&window[1], AcpUpdate::SubagentUpdate { update } if matches!(&update.title, agent_client_protocol::schema::MaybeUndefined::Value(title) if title == "Reviewer"))
        );
        assert!(matches!(&window[2], AcpUpdate::SubagentEvent { .. }));
        let without_child_activity = &history[..3];
        assert_eq!(history_window(without_child_activity, 2, None).len(), 1);
        assert_eq!(
            history_start_for_recent_turns(without_child_activity, 1),
            (2, 1)
        );
    }

    struct Stored(tempfile::TempDir);

    impl Stored {
        fn new(lines: &[serde_json::Value]) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let chat = dir.path().join("chats/chat");
            std::fs::create_dir_all(&chat).unwrap();
            let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
            std::fs::write(chat.join("history.jsonl"), text).unwrap();
            Self(dir)
        }

        fn get(&self, query: serde_json::Value) -> serde_json::Value {
            let opened = chat_history::open_history_at(
                &self.0.path().join("chats/chat/history.jsonl"),
                chat_history::Rewrite::Full,
            );
            let params: HistoryQuery = serde_json::from_value(query).unwrap();
            let runtime = HistoryRuntime {
                active: false,
                busy: Some(false),
            };
            serde_json::to_value(history_response(
                &opened, &params, None, "/images/", None, runtime,
            ))
            .unwrap()
        }
    }

    fn texts(page: &serde_json::Value) -> Vec<&str> {
        page["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|event| event["text"].as_str())
            .collect()
    }

    fn turns(count: usize) -> Vec<serde_json::Value> {
        (0..count)
            .flat_map(|turn| {
                [
                    serde_json::json!({"type":"user_message","text":format!("ask {turn}")}),
                    serde_json::json!({"type":"message_chunk","text":format!("answer {turn}")}),
                ]
            })
            .collect()
    }

    #[test]
    fn pages_go_back_turn_by_turn_until_nothing_is_left() {
        let chat = Stored::new(&turns(5));
        let newest = chat.get(serde_json::json!({"recent_turns": 2}));
        assert_eq!(texts(&newest), ["ask 3", "answer 3", "ask 4", "answer 4"]);
        assert_eq!(newest["omitted_turns"], 3);
        let start = newest["start"].as_u64().unwrap();
        assert!(start > 0);

        let earlier = chat.get(serde_json::json!({"recent_turns": 2, "before": start}));
        assert_eq!(texts(&earlier), ["ask 1", "answer 1", "ask 2", "answer 2"]);
        let first = chat.get(serde_json::json!({"recent_turns": 2, "before": earlier["start"]}));
        assert_eq!(texts(&first), ["ask 0", "answer 0"]);
        assert_eq!(first["start"], 0);

        // Loading again covers exactly what is shown.
        let again = chat.get(serde_json::json!({"from": earlier["start"]}));
        assert_eq!(texts(&again).first(), Some(&"ask 1"));
        assert_eq!(texts(&again).last(), Some(&"answer 4"));
        assert_eq!(again["start"], earlier["start"]);
    }

    #[test]
    fn a_reader_goes_on_from_its_last_event_or_loads_again() {
        let chat = Stored::new(&turns(2));
        let all = chat.get(serde_json::json!({}));
        let next = chat.get(serde_json::json!({"offset": all["total"]}));
        assert!(texts(&next).is_empty());
        assert!(next.get("resync").is_none());
        let gone = chat.get(serde_json::json!({"offset": 999_999}));
        assert_eq!(gone["resync"], true);
        assert!(texts(&gone).is_empty());
    }

    #[test]
    fn an_earlier_page_has_what_later_turns_did_to_its_tools() {
        let mut lines = vec![
            serde_json::json!({"type":"user_message","text":"build"}),
            serde_json::json!({"type":"tool_call_v1","id":"slow","title":"Build","kind":"execute","status":"in_progress","locations":[]}),
            serde_json::json!({"type":"user_message","text":"meanwhile"}),
            serde_json::json!({"type":"tool_call_update_v1","id":"slow","status":"completed"}),
        ];
        lines.push(serde_json::json!({"type":"user_message","text":"last"}));
        let chat = Stored::new(&lines);
        let newest = chat.get(serde_json::json!({"recent_turns": 1}));
        let page = chat.get(serde_json::json!({"recent_turns": 2, "before": newest["start"]}));
        let first = chat.get(serde_json::json!({"recent_turns": 1, "before": newest["start"]}));
        let first = chat.get(serde_json::json!({"recent_turns": 1, "before": first["start"]}));
        for page in [page, first] {
            let last = page["events"]
                .as_array()
                .unwrap()
                .iter()
                .rfind(|event| event["id"] == "slow")
                .unwrap();
            assert_eq!(last["status"], "completed");
        }
    }

    #[test]
    fn a_page_names_every_subagent_without_its_work() {
        let mut lines = vec![
            serde_json::json!({"type":"user_message","text":"review"}),
            serde_json::json!({"type":"subagent_update","session_id":"a","parent_session_id":"main","title":"Reviewer"}),
            serde_json::json!({"type":"subagent_event","session_id":"a","event":{"type":"message_chunk","text":"Reading the code"}}),
        ];
        lines.extend(turns(2));
        let chat = Stored::new(&lines);
        let newest = chat.get(serde_json::json!({"recent_turns": 1}));
        assert_eq!(newest["context"]["subagents"][0]["title"], "Reviewer");
        assert_eq!(newest["subagent_activity"]["a"], "Reading the code");
        let all = chat.get(serde_json::json!({}));
        assert!(all["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|event| event["type"] != "subagent_event"));
    }

    #[test]
    fn a_stored_image_is_named_by_its_address() {
        let chat = Stored::new(&[
            serde_json::json!({"type":"user_message","text":"see","attachments":[
                {"type":"image","name":"shot.png","mime_type":"image/png","data":"aW1hZ2U="}
            ]}),
        ]);
        let all = chat.get(serde_json::json!({}));
        let image = &all["events"][0]["attachments"][0];
        let src = image["src"].as_str().unwrap();
        let name = src.strip_prefix("/images/").unwrap();
        let file = chat.0.path().join("chats/chat/attachments").join(name);
        assert_eq!(std::fs::read(file).unwrap(), b"image");
        assert_eq!(image["data"], "");
        let without = chat.get(serde_json::json!({"include_media": false}));
        assert!(without["events"][0]["attachments"][0].get("src").is_none());
    }

    #[test]
    fn a_closed_subagent_sends_its_activity_and_requests_only() {
        let event = |event| {
            serde_json::from_value::<AcpUpdate>(
                serde_json::json!({"type":"subagent_event","session_id":"a","event":event}),
            )
            .unwrap()
        };
        let sent = |update: AcpUpdate, open: bool| {
            subagent_message(update, open).map(|message| serde_json::to_value(message).unwrap())
        };
        let chunk = || event(serde_json::json!({"type":"message_chunk","text":"Reading"}));
        assert_eq!(sent(chunk(), true).unwrap()["type"], "subagent_event");
        let closed = sent(chunk(), false).unwrap();
        assert_eq!(closed["type"], "subagent_activity");
        assert_eq!(closed["text"], "Reading");
        let request = event(
            serde_json::json!({"type":"permission_request","id":"p","description":"Run","options":[]}),
        );
        assert_eq!(sent(request, false).unwrap()["event"]["id"], "p");

        // A message to an open Subagent is part of what is shown.
        let message = event(
            serde_json::json!({"type":"session_message","id":"m","sender":"a","recipient":"b","content":[],"append":false}),
        );
        let open = |id: &str| std::collections::HashSet::from([id.to_owned()]);
        assert!(concerns_open_subagent(&message, &open("b")));
        assert!(!concerns_open_subagent(&message, &open("c")));
    }

    #[test]
    fn recent_history_ignores_legacy_repeated_child_snapshots() {
        let parse = |value| serde_json::from_value::<AcpUpdate>(value).unwrap();
        let child = parse(
            serde_json::json!({"type":"subagent_update","session_id":"old","parent_session_id":"root","title":"Architecture visual","state":{"state":"_completed"}}),
        );
        let mut history = vec![
            parse(serde_json::json!({"type":"user_message","text":"Old"})),
            child.clone(),
            parse(
                serde_json::json!({"type":"subagent_event","session_id":"old","event":{"type":"message_chunk","text":"Old result"}}),
            ),
            parse(serde_json::json!({"type":"user_message","text":"Recent"})),
            child,
        ];
        assert_eq!(history_window(&history, 3, None).len(), 1);
        // A reused child with actual current activity must still be attributed.
        history.push(parse(serde_json::json!({"type":"subagent_event","session_id":"old","event":{"type":"message_chunk","text":"Recent result"}})));
        let window = history_window(&history, 3, None);
        assert_eq!(window.len(), 3);
        assert!(
            matches!(&window[1], AcpUpdate::SubagentUpdate { update } if update.session_id == "old")
        );
        assert!(matches!(&window[2], AcpUpdate::SubagentEvent { .. }));
    }

    #[test]
    fn recent_history_seeds_nested_identity_without_old_child_transcripts() {
        let parse = |value| serde_json::from_value::<AcpUpdate>(value).unwrap();
        let history = vec![
            parse(serde_json::json!({"type":"user_message","text":"Old"})),
            parse(
                serde_json::json!({"type":"subagent_update","session_id":"a","parent_session_id":"root","title":"Parent"}),
            ),
            parse(
                serde_json::json!({"type":"subagent_update","session_id":"b","parent_session_id":"a","title":"Reviewer","description":"Review code"}),
            ),
            parse(
                serde_json::json!({"type":"subagent_event","session_id":"b","event":{"type":"message_chunk","text":"Old result"}}),
            ),
            parse(serde_json::json!({"type":"user_message","text":"New"})),
            parse(serde_json::json!({"type":"message_chunk","text":"Before current activity"})),
            parse(
                serde_json::json!({"type":"subagent_update","session_id":"b","parent_session_id":"a","state":{"state":"_completed"}}),
            ),
            parse(
                serde_json::json!({"type":"subagent_event","session_id":"b","event":{"type":"message_chunk","text":"Current result"}}),
            ),
        ];
        let (start, omitted) = history_start_for_recent_turns(&history, 1);
        assert_eq!((start, omitted), (4, 1));
        let window = history_window(&history, start, None);
        let wire: Vec<_> = window
            .into_iter()
            .map(|event| serde_json::to_value(ServerMessage::from(event)).unwrap())
            .collect();
        assert_eq!(wire.len(), 5);
        assert_eq!(wire[1]["text"], "Before current activity");
        assert_eq!(wire[2]["session_id"], "a");
        assert_eq!(wire[3]["title"], "Reviewer");
        assert_eq!(wire[3]["description"], "Review code");
        assert_eq!(wire[3]["state"]["state"], "_completed");
        assert_eq!(wire[4]["event"]["text"], "Current result");
        assert!(!serde_json::to_string(&wire).unwrap().contains("Old result"));
        // The same projection attributes a resumed child in an incremental poll.
        let incremental = history_window(&history, 7, None);
        assert_eq!(incremental.len(), 3);
        assert!(matches!(&incremental[2], AcpUpdate::SubagentEvent { .. }));
    }

    #[test]
    fn recent_history_keeps_only_the_live_permission_outside_the_window() {
        let parse = |value| serde_json::from_value::<AcpUpdate>(value).unwrap();
        let history = vec![
            parse(serde_json::json!({"type":"user_message","text":"Old"})),
            parse(
                serde_json::json!({"type":"subagent_update","session_id":"a","parent_session_id":"root","title":"Reviewer"}),
            ),
            parse(
                serde_json::json!({"type":"subagent_event","session_id":"a","event":{"type":"permission_request","id":"pending","description":"Approve","options":[]}}),
            ),
            parse(serde_json::json!({"type":"user_message","text":"New"})),
        ];
        assert_eq!(history_window(&history, 3, None).len(), 1);
        let window = history_window(&history, 3, Some("pending"));
        assert_eq!(window.len(), 3);
        assert!(
            matches!(&window[1], AcpUpdate::SubagentUpdate { update } if update.session_id == "a")
        );
        assert!(
            matches!(&window[2], AcpUpdate::SubagentEvent { event, .. } if matches!(event.as_ref(), AcpUpdate::PermissionRequest { id, .. } if id == "pending"))
        );
        assert_eq!(
            history_window(&history, 0, Some("pending")).len(),
            history.len()
        );
        assert_eq!(history_window(&history, 3, Some("resolved")).len(), 1);
    }

    #[test]
    fn queued_edit_request_distinguishes_preserved_and_removed_attachments() {
        let legacy: ClientMessage = serde_json::from_value(serde_json::json!({
            "type": "update_queued_message", "id": "queued-id", "text": "edited"
        }))
        .unwrap();
        assert!(matches!(
            legacy,
            ClientMessage::UpdateQueuedMessage {
                attachments: None,
                edit_id: None,
                ..
            }
        ));

        let full: ClientMessage = serde_json::from_value(serde_json::json!({
            "type": "update_queued_message", "id": "queued-id", "text": "edited",
            "attachments": [], "edit_id": "save-attempt"
        }))
        .unwrap();
        assert!(
            matches!(full, ClientMessage::UpdateQueuedMessage { attachments: Some(attachments), edit_id: Some(edit_id), .. } if attachments.is_empty() && edit_id == "save-attempt")
        );
        let response = ServerMessage::from(AcpUpdate::QueueEditResult {
            id: "queued-id".into(),
            edit_id: "save-attempt".into(),
            error: None,
        });
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["type"], "queue_edit_result");
        assert_eq!(value["edit_id"], "save-attempt");
        assert!(value.get("error").is_none());
    }

    #[test]
    fn v1_agent_message_ids_reach_websocket_clients_without_replacing_local_ids() {
        for event in [
            serde_json::json!({"type":"message_chunk","message_id":"a","text":"answer"}),
            serde_json::json!({"type":"thought_chunk","message_id":"a","text":"reason"}),
            serde_json::json!({"type":"message_content_chunk","message_id":"a","content":{"type":"image","data":"pixels","mime_type":"image/png"}}),
            serde_json::json!({"type":"user_message","message_id":"a","client_message_id":"local","text":"prompt"}),
        ] {
            let update: AcpUpdate = serde_json::from_value(event.clone()).unwrap();
            let wire = serde_json::to_value(ServerMessage::from(update)).unwrap();
            assert_eq!(wire["message_id"], "a");
            assert_eq!(wire["type"], event["type"]);
            if event["type"] == "user_message" {
                assert_eq!(wire["client_message_id"], "local");
            }
        }
        let legacy: AcpUpdate =
            serde_json::from_value(serde_json::json!({"type":"message_chunk","text":"legacy"}))
                .unwrap();
        assert!(serde_json::to_value(ServerMessage::from(legacy))
            .unwrap()
            .get("message_id")
            .is_none());
    }

    #[test]
    fn v1_recent_history_starts_at_the_first_chunk_of_a_user_message() {
        let history = [
            serde_json::json!({"type":"user_message","message_id":"old","text":"old"}),
            serde_json::json!({"type":"user_message","message_id":"new","text":"first"}),
            serde_json::json!({"type":"user_message","message_id":"new","text":" second"}),
            serde_json::json!({"type":"message_chunk","message_id":"answer","text":"reply"}),
        ]
        .into_iter()
        .map(|value| serde_json::from_value(value).unwrap())
        .collect::<Vec<AcpUpdate>>();
        assert_eq!(history_start_for_recent_turns(&history, 1), (1, 1));
        assert_eq!(history_start_for_recent_turns(&history, 2), (0, 0));
    }

    #[test]
    fn recent_history_counts_imported_v2_messages_and_deduplicates_bound_echoes() {
        let history = [
            serde_json::json!({"type":"user_message","text":"local","client_message_id":"local"}),
            serde_json::json!({"type":"v2_message_bind","client_message_id":"local","message_id":"u1"}),
            serde_json::json!({"type":"v2_message_update","update":{"sessionUpdate":"user_message_chunk","messageId":"u1","content":{"type":"text","text":"local"}}}),
            serde_json::json!({"type":"v2_message_update","update":{"sessionUpdate":"user_message_chunk","messageId":"u2","content":{"type":"text","text":"imported"}}}),
            serde_json::json!({"type":"v2_message_update","update":{"sessionUpdate":"user_message","messageId":"u2","content":[{"type":"text","text":"imported"}]}}),
        ].into_iter().map(|value| serde_json::from_value(value).unwrap()).collect::<Vec<AcpUpdate>>();
        assert_eq!(history_start_for_recent_turns(&history, 1), (3, 1));
        assert_eq!(history_start_for_recent_turns(&history, 2), (0, 0));
        assert_eq!(history_start_for_recent_turns(&history[1..], 1), (2, 1));
    }

    #[test]
    fn recent_turn_start_preserves_whole_turn() {
        let user = |text: &str| AcpUpdate::UserMessage {
            message_id: None,
            text: text.into(),
            client_message_id: None,
            attachments: Vec::new(),
            sender: None,
            terminal: false,
        };
        let history = vec![
            user("one"),
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "first".into(),
            },
            user("two"),
            AcpUpdate::MessageChunk {
                message_id: None,
                text: "second".into(),
            },
        ];
        assert_eq!(history_start_for_recent_turns(&history, 1), (2, 1));
        assert_eq!(history_start_for_recent_turns(&history, 2), (0, 0));
        assert_eq!(history_start_for_recent_turns(&history, 0), (0, 0));
    }

    #[test]
    fn history_projection_keeps_media_placeholder_and_tool_summary() {
        let mut value = serde_json::json!({
            "type": "user_message",
            "attachments": [{"type": "image", "mime_type": "image/png", "data": "base64", "label": "Image #1"}]
        });
        trim_history_payload(&mut value, false, false);
        assert!(value["attachments"][0].get("data").is_none());
        assert!(value["attachments"][0].get("media_ref").is_none());
        assert_eq!(value["attachments"][0]["label"], "Image #1");

        let mut tool = serde_json::json!({"type":"tool_call_v1", "id":"1", "title":"Bash", "status":"completed", "input":[{"large":"input"}], "output":[{"large":"output"}]});
        trim_history_payload(&mut tool, true, false);
        assert_eq!(tool["title"], "Bash");
        assert_eq!(tool["status"], "completed");
        assert!(tool.get("input").is_none());
        assert!(tool.get("output").is_none());

        let mut tool_media = serde_json::json!({
            "type": "tool_call",
            "output": [{"type": "content", "content": {"type": "image", "data": "base64", "mime_type": "image/png"}}]
        });
        trim_history_payload(&mut tool_media, false, true);
        assert!(tool_media["output"][0]["content"].get("data").is_none());
        assert_eq!(tool_media["output"][0]["content"]["type"], "image");

        let mut terminal = serde_json::json!({"type":"terminal_chunk", "output":"shell result"});
        trim_history_payload(&mut terminal, true, false);
        assert_eq!(terminal["output"], "shell result");

        let mut tool_terminal =
            serde_json::json!({"type":"terminal_output_update", "output":"large detail"});
        trim_history_payload(&mut tool_terminal, true, false);
        assert_eq!(tool_terminal["output"], "");
    }

    #[test]
    fn call_logs_keep_their_lines_on_the_websocket_and_history_wire() {
        let event = AcpUpdate::CallLog {
            started_at: 1,
            ended_at: 2,
            lines: vec![crate::acp::CallLogLine {
                role: "user".into(),
                text: "hi".into(),
                at: 1,
            }],
            requests: vec![crate::acp::CallLogRequest {
                text: "Fix it".into(),
                at: 1,
                status: "done".into(),
            }],
            conversation_id: "conv_1".into(),
        };
        let stored = serde_json::to_value(&event).unwrap();
        assert_eq!(stored["type"], "call_log");
        let back: AcpUpdate = serde_json::from_value(stored).unwrap();
        let wire = serde_json::to_value(ServerMessage::from(back)).unwrap();
        assert_eq!(wire["type"], "call_log");
        assert_eq!(wire["started_at"], 1);
        assert_eq!(wire["lines"][0]["text"], "hi");
        assert_eq!(wire["requests"][0]["status"], "done");
        assert_eq!(wire["conversation_id"], "conv_1");
        // Logs written before requests and ids were kept still read.
        let old: AcpUpdate = serde_json::from_value(serde_json::json!({
            "type": "call_log", "started_at": 1, "ended_at": 2,
            "lines": [{"role": "user", "text": "hi"}],
        }))
        .unwrap();
        assert!(matches!(old, AcpUpdate::CallLog { ref requests, .. } if requests.is_empty()));
    }

    #[test]
    fn session_notices_keep_their_fields_on_the_websocket_and_history_wire() {
        let event = AcpUpdate::SessionNotice {
            severity: "_custom".into(),
            title: "Model rerouted".into(),
            description: Some("Continuing with another model".into()),
        };
        let message = serde_json::to_value(ServerMessage::from(event)).unwrap();
        assert_eq!(message["type"], "session_notice");
        assert_eq!(message["severity"], "_custom");
        assert_eq!(message["title"], "Model rerouted");
        assert_eq!(message["description"], "Continuing with another model");
    }

    #[test]
    fn history_context_does_not_restore_plans_from_omitted_turns() {
        let plan = |id: &str, content: &str| AcpUpdate::PlanDocumentUpdate {
            plan: acp::PlanDocument::Markdown {
                plan_id: id.into(),
                content: content.into(),
                path: None,
            },
        };
        let events = vec![
            plan("a", "old"),
            plan("b", "other"),
            plan("a", "latest"),
            AcpUpdate::SubagentEvent {
                session_id: "child".into(),
                event: Box::new(plan("a", "child")),
                seq: None,
            },
            AcpUpdate::PlanDocumentRemoved {
                plan_id: "b".into(),
            },
        ];
        let context = history_context(&events, events.len());
        assert!(context.plan_documents.is_empty());
        assert!(!context.native_plans_seen);
        // In-window plans still replay through the ordinary event stream.
        assert_eq!(history_window(&events, 0, None).len(), events.len());
        let wire = serde_json::to_value(ServerMessage::from(events[2].clone())).unwrap();
        assert_eq!(wire["type"], "plan_document_update");
        assert_eq!(wire["plan"]["plan_id"], "a");
        let removed = vec![
            AcpUpdate::PlanFileUpdate {
                path: "/old/plan.md".into(),
                content: None,
            },
            AcpUpdate::PlanDocumentRemoved {
                plan_id: "old".into(),
            },
        ];
        let context = history_context(&removed, removed.len());
        assert!(!context.native_plans_seen);
        assert!(context.plan_file_path.is_none());
    }

    #[test]
    fn truncated_history_context_limits_memory_and_plans_but_preserves_attachment_numbers() {
        let history = vec![
            AcpUpdate::UserMessage {
                message_id: None,
                text: "old".into(),
                client_message_id: None,
                attachments: vec![ContentBlockData::Image {
                    data: "base64".into(),
                    mime_type: "image/png".into(),
                    uri: None,
                    label: None,
                }],
                sender: None,
                terminal: false,
            },
            AcpUpdate::PlanUpdate {
                entries: vec![acp::PlanEntryData {
                    content: "First step".into(),
                    priority: None,
                    status: "pending".into(),
                }],
            },
            AcpUpdate::PlanFileUpdate {
                path: "plan.md".into(),
                content: Some("large body".into()),
            },
            AcpUpdate::ToolCallV1 {
                id: "read-1".into(),
                name: Some("mcp__grove_agent__memory_read".into()),
                title: "正在读取项目记忆".into(),
                kind: "read".into(),
                status: "completed".into(),
                content: None,
                input: vec![ToolCallInputData {
                    label: "entity_id".into(),
                    value: "mem-123".into(),
                }],
                legacy_raw_input: None,
                legacy_raw_output: None,
                output: vec![],
                locations: vec![],
                timestamp: None,
            },
            AcpUpdate::UserMessage {
                message_id: None,
                text: "new".into(),
                client_message_id: None,
                attachments: vec![],
                sender: None,
                terminal: false,
            },
        ];
        let (start, omitted) = history_start_for_recent_turns(&history, 1);
        assert_eq!(omitted, 1);
        let context = history_context(&history, start);
        assert_eq!(context.attachment_counts.image, 1);
        assert!(context.read_memory_ids.is_empty());
        assert!(context.plan_entries.is_none());
        assert!(context.plan_file_path.is_none());
        assert_eq!(history_context(&history, 0).read_memory_ids, ["mem-123"]);
        // A memory tool that completes within the window retains its identity
        // even when its input arrived earlier and tool details are omitted.
        let mut with_completion = history.clone();
        with_completion.push(
            serde_json::from_value(serde_json::json!({
                "type": "tool_call_update_v1", "id": "read-1", "status": "completed"
            }))
            .unwrap(),
        );
        assert_eq!(
            history_context(&with_completion, start).read_memory_ids,
            ["mem-123"]
        );
        let mut trimmed = serde_json::to_value(ServerMessage::from(history[3].clone())).unwrap();
        trim_history_payload(&mut trimmed, false, false);
        assert!(trimmed.get("input").is_none());
        assert_eq!(history_context(&history, 3).read_memory_ids, ["mem-123"]);
    }

    #[test]
    fn restored_available_commands_preserves_an_authoritative_empty_list() {
        let meta = crate::acp::SessionMetadata {
            pid: 1,
            agent_name: "agent".to_string(),
            agent_version: "1".to_string(),
            available_modes: Vec::new(),
            mode_descriptions: HashMap::new(),
            current_mode_id: None,
            available_models: Vec::new(),
            current_model_id: None,
            model_config_id: None,
            available_thought_levels: Vec::new(),
            current_thought_level_id: None,
            thought_level_config_id: None,
            config_options: Vec::new(),
            uses_config_options: false,
            prompt_capabilities: crate::acp::PromptCapabilitiesData::default(),
            available_commands: Vec::new(),
            current_usage: None,
        };

        let Some(ServerMessage::AvailableCommands { commands }) =
            restored_available_commands_message(Some(&meta))
        else {
            panic!("session metadata should always restore a command snapshot");
        };
        assert!(commands.is_empty());
        assert!(restored_available_commands_message(None).is_none());
    }

    #[test]
    fn v1_tool_update_maps_to_wire_replacement_semantics() {
        let message = ServerMessage::from(AcpUpdate::ToolCallUpdateV1 {
            id: "tool-1".to_string(),
            name: None,
            title: None,
            kind: None,
            status: None,
            output: Some(Vec::new()),
            display_content: None,
            locations: Some(Vec::new()),
            input: None,
            legacy_raw_input: None,
            legacy_raw_output: None,
            legacy_content: None,
        });
        let value = serde_json::to_value(message).unwrap();

        assert_eq!(value["type"], "tool_call_update");
        assert_eq!(value["output"], serde_json::json!([]));
        assert_eq!(value["locations_replace"], true);
        assert_eq!(value["protocol_v1"], true);
        assert_eq!(value["status"], "");
        assert!(value.get("title").is_none());
    }

    #[test]
    fn legacy_v1_tool_history_is_migrated_to_readable_wire_fields() {
        let created: AcpUpdate = serde_json::from_value(serde_json::json!({
            "type": "tool_call_v1",
            "id": "search-1",
            "name": "web_search",
            "title": "Searching the Web",
            "kind": "fetch",
            "status": "pending",
            "content": null,
            "tool_content": [],
            "locations": [],
            "raw_input": { "query": "guardrail architecture" }
        }))
        .unwrap();
        let created = serde_json::to_value(ServerMessage::from(created)).unwrap();
        assert_eq!(created["name"], "web_search");
        assert_eq!(created["input"][0]["label"], "Query");
        assert_eq!(created["input"][0]["value"], "guardrail architecture");
        assert_eq!(created["output"], serde_json::json!([]));

        let updated: AcpUpdate = serde_json::from_value(serde_json::json!({
            "type": "tool_call_update_v1",
            "name": "web_search_v2",
            "id": "search-1",
            "title": "Searching for: guardrail architecture",
            "status": "completed",
            "raw_input": { "query": "guardrail architecture" },
            "content": [{
                "type": "content",
                "content": { "type": "text", "text": "Useful result" }
            }]
        }))
        .unwrap();
        let updated = serde_json::to_value(ServerMessage::from(updated)).unwrap();
        assert_eq!(updated["name"], "web_search_v2");
        assert_eq!(updated["input"][0]["label"], "Query");
        assert_eq!(updated["output"][0]["content"]["text"], "Useful result");
    }

    #[test]
    fn elicitation_messages_keep_structured_content_on_the_wire() {
        let response: ClientMessage = serde_json::from_value(serde_json::json!({
            "type": "elicitation_response",
            "id": "request-1",
            "action": "accept",
            "content": {
                "name": "Ada",
                "count": 2,
                "enabled": true,
                "regions": ["us", "eu"]
            }
        }))
        .unwrap();
        assert!(matches!(
            response,
            ClientMessage::ElicitationResponse {
                response: ElicitationResponseData::Accept { .. },
                ..
            }
        ));

        let update: AcpUpdate = serde_json::from_value(serde_json::json!({
            "type": "elicitation_request",
            "snapshot": {
                "request_id": "request-1",
                "agent_name": "Test Agent",
                "request": {
                    "mode": "url",
                    "sessionId": "session-1",
                    "elicitationId": "url-1",
                    "url": "https://example.com/auth",
                    "message": "Authenticate"
                }
            }
        }))
        .unwrap();
        let wire = serde_json::to_value(ServerMessage::from(update)).unwrap();
        assert_eq!(wire["type"], "elicitation_request");
        assert_eq!(wire["request_id"], "request-1");
        assert_eq!(wire["request"]["elicitationId"], "url-1");
        assert!(wire.get("snapshot").is_none());
    }

    fn test_handle() -> (std::sync::Arc<acp::AcpSessionHandle>, acp::TestSessionGuard) {
        let key = format!("agent-delete-test-{}", uuid::Uuid::new_v4());
        let (handle, _updates, guard) = acp::new_handle_for_test(&key, "project", "task", "chat");
        (handle, guard)
    }

    #[tokio::test]
    async fn agent_delete_success_keeps_the_connection_alive_for_local_cleanup() {
        let (handle, _guard) = test_handle();

        let result = await_agent_delete(
            handle.as_ref(),
            std::future::ready(Ok(())),
            std::time::Duration::from_secs(1),
        )
        .await;

        assert!(result.is_ok());
        assert!(!handle.shutdown_requested());
    }

    #[tokio::test]
    async fn agent_delete_error_is_propagated_without_downgrading_to_local_delete() {
        let (handle, _guard) = test_handle();
        let delete = std::future::ready(Err(crate::error::GroveError::Session(
            "Agent refused session/delete".to_string(),
        )));

        let error = await_agent_delete(handle.as_ref(), delete, std::time::Duration::from_secs(1))
            .await
            .unwrap_err();

        assert!(matches!(
            error,
            AcpError::Internal(message) if message.contains("Agent refused session/delete")
        ));
        assert!(!handle.shutdown_requested());
    }

    #[tokio::test]
    async fn agent_delete_timeout_immediately_requests_transport_shutdown() {
        let (handle, _guard) = test_handle();
        let delete = std::future::pending::<crate::error::Result<()>>();

        let error =
            await_agent_delete(handle.as_ref(), delete, std::time::Duration::from_millis(1))
                .await
                .unwrap_err();

        assert!(matches!(
            error,
            AcpError::Internal(message) if message == "Agent session deletion timed out"
        ));
        assert!(handle.shutdown_requested());
    }
}
