//! ACP session cursors. Grove uses the ones that lie right before a user
//! message, and those at the end of what the Agent reported so far: a Chat
//! can be forked at the end of the reply that precedes them.
//! A cursor's position comes from its anchor; one that Grove cannot place is
//! ignored, never guessed.
use super::{acp, AcpSessionHandle, AcpUpdate};
use agent_client_protocol::schema::MaybeUndefined;
use std::collections::{HashMap, HashSet};

/// An entity of the session's timeline: its type and ID.
type Entity = (&'static str, String);

/// A cursor Grove placed before a user message.
struct Placed {
    /// What it offers: (fork, rewind). Both `false` once withdrawn.
    offer: (bool, bool),
    /// Which user message shown on this connection it lies before.
    message: u64,
    /// The entity right before that user message.
    before: Option<Entity>,
    /// It lies at the end of the turn before that message, not yet sent then.
    end: bool,
}

#[derive(Default)]
pub(crate) struct CursorTracker {
    /// The last entity the Agent reported on this connection.
    last: Option<Entity>,
    /// `last` when the latest user message was shown.
    before_user: Option<Entity>,
    /// The Agent's ID for the latest user message that Grove shows.
    user_message: Option<String>,
    seen_user_messages: HashSet<String>,
    /// The prompt Grove sent has no output yet, so an unshown user message is its echo.
    awaiting_echo: bool,
    /// The Agent reported nothing since the latest user message.
    unanswered: bool,
    /// User messages shown on this connection: numbers where cursors lie.
    shown: u64,
    /// Cursors already offered on this connection.
    placed: HashMap<String, Placed>,
    /// The cursor of the rewind Grove already followed since the last prompt.
    rewound: Option<String>,
    /// A rewind changed the Agent's cumulative cost: the next prompt starts
    /// counting from what the Agent reports then.
    cost_rebase: bool,
}

impl CursorTracker {
    /// Grove showed and is sending the user's prompt.
    pub(super) fn prompt_started(&mut self) {
        // The Agent may name the same cursor again for a later rewind.
        self.rewound = None;
        self.shown += 1;
        self.before_user = self.last.clone();
        self.user_message = None;
        self.awaiting_echo = true;
        self.unanswered = true;
    }

    /// A message joined the running turn: no cursor lies before it.
    pub(super) fn steered(&mut self) {
        self.unanswered = true;
        self.before_user = None;
        self.user_message = None;
        self.awaiting_echo = false;
    }

    /// The Agent reported a user message that Grove shows.
    pub(super) fn user_message(&mut self, id: &str) {
        if self.seen_user_messages.insert(id.to_owned()) {
            // The echo of a prompt is the message `prompt_started` counted.
            if !self.awaiting_echo {
                self.shown += 1;
            }
            self.user_message = Some(id.to_owned());
            self.unanswered = true;
        }
    }

    /// Follow a v1 session update. `replaying`: user messages are shown as they arrive.
    pub(super) fn observe(&mut self, update: &acp::SessionUpdate, replaying: bool) {
        let message = |id: &Option<acp::MessageId>| id.as_ref().map(ToString::to_string);
        let entity = match update {
            acp::SessionUpdate::UserMessageChunk(chunk) => {
                let Some(id) = message(&chunk.message_id) else {
                    return;
                };
                let entity = ("user_message", id.clone());
                if replaying && self.last.as_ref() != Some(&entity) {
                    self.before_user = self.last.clone();
                }
                if replaying || self.awaiting_echo {
                    self.user_message(&id);
                }
                self.last = Some(entity);
                return;
            }
            acp::SessionUpdate::AgentMessageChunk(chunk) => {
                message(&chunk.message_id).map(|id| ("agent_message", id))
            }
            acp::SessionUpdate::AgentThoughtChunk(chunk) => {
                message(&chunk.message_id).map(|id| ("agent_thought", id))
            }
            acp::SessionUpdate::ToolCall(call) => {
                Some(("tool_call", call.tool_call_id.to_string()))
            }
            acp::SessionUpdate::CompactionUpdate(update) => {
                Some(("compaction", update.compaction_id.to_string()))
            }
            _ => return,
        };
        self.answered(entity);
    }

    /// The Agent reported output, as `entity` when it can hold an anchor.
    pub(super) fn answered(&mut self, entity: Option<Entity>) {
        self.awaiting_echo = false;
        self.unanswered = false;
        if entity.is_some() {
            self.last = entity;
        }
    }

    /// Whether `anchor` is a position Grove knows: right before the latest
    /// user message (`Some(false)`), or after all the Agent reported so far
    /// (`Some(true)`).
    fn place(&self, anchor: &acp::CursorAnchor) -> Option<bool> {
        use acp::{CursorAnchor, CursorAnchorPosition as Position};
        let (entity, position): (Entity, _) = match anchor {
            CursorAnchor::UserMessage(a) => {
                (("user_message", a.message_id.to_string()), &a.position)
            }
            CursorAnchor::AgentMessage(a) => {
                (("agent_message", a.message_id.to_string()), &a.position)
            }
            CursorAnchor::AgentThought(a) => {
                (("agent_thought", a.message_id.to_string()), &a.position)
            }
            CursorAnchor::ToolCall(a) => (("tool_call", a.tool_call_id.to_string()), &a.position),
            CursorAnchor::Compaction(a) => {
                (("compaction", a.compaction_id.to_string()), &a.position)
            }
            _ => return None,
        };
        match position {
            Position::Before => (entity.0 == "user_message"
                && self.user_message.as_ref() == Some(&entity.1))
            .then_some(false),
            Position::After if self.before_user.as_ref() == Some(&entity) => Some(false),
            Position::After => {
                (!self.unanswered && self.last.as_ref() == Some(&entity)).then_some(true)
            }
            _ => None,
        }
    }

    /// The history event for `update`, when it changes where the Chat can be
    /// forked or rewound. `rewind`: the Agent accepts it there, on v2 only.
    pub(super) fn apply(&mut self, update: &acp::CursorUpdate, rewind: bool) -> Option<AcpUpdate> {
        let cursor_id = update.cursor_id.to_string();
        let (available, rewind) = match &update.capabilities {
            MaybeUndefined::Undefined => return None,
            MaybeUndefined::Null => (false, false),
            MaybeUndefined::Value(capabilities) => (capabilities.fork.is_some(), rewind),
        };
        let mut end = false;
        if available || rewind {
            match self.placed.get_mut(&cursor_id) {
                // Unchanged, or withdrawn for good: nothing to tell.
                Some(placed)
                    if placed.offer == (available, rewind) || placed.offer == (false, false) =>
                {
                    return None;
                }
                // What a placed cursor offers changed: update it where it is.
                Some(placed) => {
                    placed.offer = (available, rewind);
                    end = placed.end;
                }
                None => {
                    end = self.place(update.anchor.as_ref()?)?;
                    let placed = Placed {
                        offer: (available, rewind),
                        message: self.shown + u64::from(end),
                        before: if end { &self.last } else { &self.before_user }.clone(),
                        end,
                    };
                    self.placed.insert(cursor_id.clone(), placed);
                }
            }
        } else if let Some(placed) = self.placed.get_mut(&cursor_id) {
            placed.offer = (false, false);
        }
        Some(AcpUpdate::ForkPoint {
            cursor_id,
            available,
            rewind,
            end,
            session_id: None,
        })
    }

    /// The Agent removed everything after `cursor_id`. The timeline ends
    /// where that cursor lies, so the next prompt follows the entity before
    /// it; cursors placed on the removed messages, that one included, are
    /// forgotten so the Agent can offer them again. A cursor Grove never
    /// placed leaves the timeline unknown until a new prompt or replay.
    /// Returns whether this rewind was already reported.
    fn rewind(&mut self, cursor_id: &str) -> bool {
        if self.rewound.as_deref() == Some(cursor_id) {
            return true;
        }
        self.rewound = Some(cursor_id.to_owned());
        self.cost_rebase = true;
        self.last = match self.placed.get(cursor_id) {
            Some(target) => {
                let (message, before) = (target.message, target.before.clone());
                self.placed.retain(|_, placed| placed.message < message);
                before
            }
            None => None,
        };
        self.before_user = None;
        self.user_message = None;
        self.awaiting_echo = false;
        self.unanswered = true;
        false
    }
}

impl AcpSessionHandle {
    /// A prompt is about to be sent: what the Agent announced for the idle
    /// session no longer applies.
    pub(super) fn prompt_started(&self) {
        self.stop_requested
            .store(false, std::sync::atomic::Ordering::Release);
        let rebase = {
            let mut cursors = self.cursors.lock().unwrap();
            cursors.prompt_started();
            std::mem::take(&mut cursors.cost_rebase)
        };
        if rebase {
            // What the Agent reports after a rewind is where this turn's
            // cost starts; with no report, the last recorded total stands.
            let reported = self
                .current_usage
                .lock()
                .ok()
                .and_then(|usage| usage.as_ref()?.cost.as_ref().map(|cost| cost.amount));
            match reported {
                Some(reported) => {
                    *self.cost_recorded.lock().unwrap_or_else(|e| e.into_inner()) = Some(reported);
                }
                None => self
                    .cost_rolled_back
                    .store(true, std::sync::atomic::Ordering::SeqCst),
            }
        }
        self.set_prompt_suggestions(Vec::new());
    }

    pub(super) fn apply_cursor_update(&self, update: &acp::CursorUpdate, rewind: bool) {
        let event = self.cursors.lock().unwrap().apply(update, rewind);
        if let Some(event) = event {
            self.emit(event);
        }
    }

    /// The Agent answered that it no longer accepts `cursor_id`, or no longer
    /// has the session it belongs to: stop offering it.
    pub(super) fn drop_rejected_cursor(&self, cursor_id: Option<String>, code: i32) {
        if let (Some(cursor_id), -32602 | -32002) = (cursor_id, code) {
            self.emit(AcpUpdate::ForkPoint {
                cursor_id,
                available: false,
                rewind: false,
                end: false,
                session_id: None,
            });
        }
    }

    /// The Agent reported `session_rewound`: cut the Chat's history right
    /// before the user message the cursor lies before, and tell the clients.
    pub(super) fn session_rewound(&self, cursor_id: String) {
        if self.cursors.lock().unwrap().rewind(&cursor_id) {
            return;
        }
        let chat_cut = self.chat_id.as_deref().map(|chat_id| {
            crate::storage::chat_history::rewind_history(
                &self.project_key,
                &self.task_id,
                chat_id,
                &cursor_id,
            )
        });
        // An Automation's copy of the history is cut the same way.
        let artifact_cut = self.artifact_dir.as_ref().map(|dir| {
            crate::storage::chat_history::rewind_history_at(&dir.join("history.jsonl"), &cursor_id)
        });
        let placed = chat_cut.or(artifact_cut).unwrap_or(false);
        if let Ok(mut usage) = self.current_usage.lock() {
            *usage = None;
        }
        self.forget_outcome();
        self.emit(AcpUpdate::SessionRewound { cursor_id, placed });
    }

    /// `session/rewind` succeeded. An Agent sends `session_rewound` before it
    /// answers; one that did not still rewound, so Grove follows.
    pub(super) fn rewind_confirmed(&self, cursor_id: String) {
        let reported = self.cursors.lock().unwrap().rewound.as_deref() == Some(cursor_id.as_str());
        if !reported {
            self.session_rewound(cursor_id);
        }
    }

    /// Replace the prompts the Agent suggests next; emits only when they changed.
    pub(super) fn set_prompt_suggestions(&self, suggestions: Vec<String>) {
        let mut current = self.prompt_suggestions.lock().unwrap();
        if *current == suggestions {
            return;
        }
        *current = suggestions.clone();
        drop(current);
        self.emit(AcpUpdate::PromptSuggestions { suggestions });
    }

    /// Keeps the suggestions made of text alone: the composer shows text.
    pub(super) fn apply_prompt_suggestions(&self, update: acp::PromptSuggestionsUpdate) {
        let suggestions = update
            .suggestions
            .into_iter()
            .filter_map(|suggestion| {
                let text = suggestion
                    .prompt
                    .iter()
                    .map(|block| match block {
                        acp::ContentBlock::Text(text) => Some(text.text.as_str()),
                        _ => None,
                    })
                    .collect::<Option<Vec<_>>>()?
                    .join("\n");
                let text = text.trim();
                (!text.is_empty()).then(|| text.to_owned())
            })
            .collect();
        self.set_prompt_suggestions(suggestions);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn observe(tracker: &mut CursorTracker, update: Value, replaying: bool) {
        tracker.observe(&serde_json::from_value(update).unwrap(), replaying);
    }

    fn message(kind: &str, id: &str) -> Value {
        json!({"sessionUpdate": kind, "messageId": id, "content": {"type": "text", "text": "x"}})
    }

    fn cursor(id: &str, capabilities: Value, anchor: Value) -> (acp::CursorUpdate, bool) {
        let rewind = capabilities["rewind"].is_object();
        let update = json!({"cursorId": id, "capabilities": capabilities, "anchor": anchor});
        (serde_json::from_value(update).unwrap(), rewind)
    }

    impl CursorTracker {
        fn offer(&mut self, (update, rewind): &(acp::CursorUpdate, bool)) -> Option<AcpUpdate> {
            self.apply(update, *rewind)
        }
    }

    fn after_agent(id: &str) -> Value {
        json!({"type": "agent_message", "messageId": id, "position": "after"})
    }

    fn offered(update: Option<AcpUpdate>) -> Option<(String, bool)> {
        match update {
            Some(AcpUpdate::ForkPoint {
                cursor_id,
                available,
                ..
            }) => Some((cursor_id, available)),
            None => None,
            _ => panic!("expected a fork point"),
        }
    }

    #[test]
    fn a_live_cursor_is_placed_before_the_prompt_that_follows_its_anchor() {
        let mut tracker = CursorTracker::default();
        tracker.prompt_started();
        observe(&mut tracker, message("agent_message_chunk", "a1"), false);
        let fork = json!({"fork": {}});
        tracker.prompt_started();
        assert_eq!(
            offered(tracker.offer(&cursor("c1", fork.clone(), after_agent("a1")))),
            Some(("c1".into(), true))
        );
        // Offered once, and never for an anchor that lies elsewhere.
        assert!(tracker
            .offer(&cursor("c1", fork.clone(), after_agent("a1")))
            .is_none());
        assert!(tracker
            .offer(&cursor("c2", fork.clone(), after_agent("a0")))
            .is_none());
        assert!(tracker
            .offer(&cursor("c3", json!({}), after_agent("a1")))
            .is_some_and(|event| matches!(
                event,
                AcpUpdate::ForkPoint {
                    available: false,
                    ..
                }
            )));
        assert!(tracker
            .offer(&cursor(
                "c4",
                fork,
                json!({"type": "future", "position": "after"})
            ))
            .is_none());
    }

    #[test]
    fn a_cursor_after_the_last_reply_is_placed_at_the_end_of_the_turn() {
        let mut tracker = CursorTracker::default();
        let fork = json!({"fork": {}});
        // Nothing precedes the first prompt on a resumed connection.
        tracker.prompt_started();
        observe(&mut tracker, message("agent_message_chunk", "a1"), false);
        assert!(tracker
            .offer(&cursor("e0", fork.clone(), after_agent("a0")))
            .is_none());
        assert!(matches!(
            tracker.offer(&cursor("e1", fork.clone(), after_agent("a1"))),
            Some(AcpUpdate::ForkPoint {
                available: true,
                end: true,
                ..
            })
        ));
        tracker.prompt_started();
        assert!(matches!(
            tracker.offer(&cursor("c2", fork.clone(), after_agent("a1"))),
            Some(AcpUpdate::ForkPoint { end: false, .. })
        ));
        // A message that joined the running turn follows the reply already.
        observe(&mut tracker, message("agent_message_chunk", "a2"), false);
        tracker.steered();
        assert!(tracker
            .offer(&cursor("e2", fork, after_agent("a2")))
            .is_none());
    }

    #[test]
    fn a_replayed_cursor_is_placed_before_its_own_user_message() {
        let mut tracker = CursorTracker::default();
        let before =
            |id: &str| json!({"type": "user_message", "messageId": id, "position": "before"});
        let fork = json!({"fork": {}});
        observe(&mut tracker, message("user_message_chunk", "u1"), true);
        observe(&mut tracker, message("agent_message_chunk", "a1"), true);
        observe(&mut tracker, message("user_message_chunk", "u2"), true);
        assert!(tracker
            .offer(&cursor("c1", fork.clone(), before("u1")))
            .is_none());
        assert_eq!(
            offered(tracker.offer(&cursor("c2", fork, before("u2")))),
            Some(("c2".into(), true))
        );
    }

    #[test]
    fn a_rewind_cursor_is_placed_and_says_so() {
        let mut tracker = CursorTracker::default();
        tracker.prompt_started();
        observe(&mut tracker, message("agent_message_chunk", "a1"), false);
        tracker.prompt_started();
        match tracker.offer(&cursor("c1", json!({"rewind": {}}), after_agent("a1"))) {
            Some(AcpUpdate::ForkPoint {
                available, rewind, ..
            }) => assert!(!available && rewind),
            _ => panic!("expected a rewind point"),
        }
        // A change to what a placed cursor offers is passed on, once.
        let both = json!({"fork": {}, "rewind": {}});
        assert!(matches!(
            tracker.offer(&cursor("c1", both.clone(), after_agent("a1"))),
            Some(AcpUpdate::ForkPoint {
                available: true,
                rewind: true,
                ..
            })
        ));
        assert!(tracker
            .offer(&cursor("c1", both, after_agent("a1")))
            .is_none());
        // A rewind forgets where the latest user message was.
        assert!(!tracker.rewind("c1"));
        assert!(tracker.rewind("c1"));
        assert!(tracker
            .offer(&cursor("c2", json!({"rewind": {}}), after_agent("a1")))
            .is_none());
        // After a new prompt the same cursor can be rewound to again.
        tracker.prompt_started();
        assert!(!tracker.rewind("c1"));
    }

    #[test]
    fn after_a_rewind_the_next_prompt_is_placed_where_the_rewind_ended() {
        let mut tracker = CursorTracker::default();
        let rewind = json!({"rewind": {}});
        tracker.prompt_started();
        observe(&mut tracker, message("agent_message_chunk", "a1"), false);
        tracker.prompt_started();
        assert!(tracker
            .offer(&cursor("c1", rewind.clone(), after_agent("a1")))
            .is_some());
        observe(&mut tracker, message("agent_message_chunk", "a2"), false);
        tracker.prompt_started();
        assert!(tracker
            .offer(&cursor("c2", rewind.clone(), after_agent("a2")))
            .is_some());
        assert!(!tracker.rewind("c1"));
        assert!(std::mem::take(&mut tracker.cost_rebase));
        tracker.prompt_started();
        // The Agent may name c1 again for the message that replaces the one removed.
        assert!(tracker
            .offer(&cursor("c1", rewind.clone(), after_agent("a1")))
            .is_some());
        // A cursor of the removed messages is placed by its anchor, like a new one.
        assert!(tracker
            .offer(&cursor("c2", json!({"fork": {}}), after_agent("a2")))
            .is_none());
    }

    #[test]
    fn a_replayed_message_and_a_prompt_are_told_apart_after_a_rewind() {
        let mut tracker = CursorTracker::default();
        let before =
            |id: &str| json!({"type": "user_message", "messageId": id, "position": "before"});
        let rewind = json!({"rewind": {}});
        observe(&mut tracker, message("user_message_chunk", "u1"), true);
        observe(&mut tracker, message("agent_message_chunk", "a1"), true);
        observe(&mut tracker, message("user_message_chunk", "u2"), true);
        assert!(tracker
            .offer(&cursor("c2", rewind.clone(), before("u2")))
            .is_some());
        observe(&mut tracker, message("agent_message_chunk", "a2"), true);
        // A live prompt, then a rewind to before u2: a1 ends the timeline.
        tracker.prompt_started();
        assert!(tracker
            .offer(&cursor("c3", rewind.clone(), after_agent("a2")))
            .is_some());
        assert!(!tracker.rewind("c2"));
        assert!(!tracker.placed.contains_key("c3"));
        tracker.prompt_started();
        assert!(tracker
            .offer(&cursor("c4", rewind, after_agent("a1")))
            .is_some());
    }

    #[test]
    fn a_user_message_grove_does_not_show_is_no_fork_point() {
        let mut tracker = CursorTracker::default();
        tracker.prompt_started();
        observe(&mut tracker, message("agent_message_chunk", "a1"), false);
        observe(&mut tracker, message("user_message_chunk", "hidden"), false);
        assert!(tracker
            .offer(&cursor(
                "c1",
                json!({"fork": {}}),
                json!({"type": "user_message", "messageId": "hidden", "position": "before"}),
            ))
            .is_none());
    }
}
