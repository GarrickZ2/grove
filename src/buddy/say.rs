//! `say`: how a Buddy talks to the user. Each call is one chat bubble, sent
//! when the Buddy has decided what to say, the way a person presses send.
//! What it works through on the way stays out of sight.
use crate::acp::{AcpUpdate, BuddyCard};
use crate::error::{GroveError, Result};
use crate::storage::buddies::Buddy;
use rmcp::schemars::{self, JsonSchema};
use serde::Deserialize;

/// What `card_read_me` tells a Buddy about drawing cards.
pub const CARD_GUIDE: &str = r#"A card is a small picture inside a chat message: a chart, a timeline, a diagram, a few key numbers. Draw one when seeing beats reading: numbers over time, steps on a timeline, how things relate, a comparison. Don't draw one for plain prose, and never paste a document into one.

File
- One self-contained HTML file, at most 256 KB, written in your own folder and passed to say as an absolute path. Grove keeps a copy with the message, so later edits to the file don't change what was sent.
- Everything inline: CSS in <style>, drawings as inline <svg>, any script inline. It runs in a sandboxed frame with no network, so external fonts, images, scripts and links will not load. No forms, no alerts, no navigation.
- Write only the content, no <html> or <head> needed. The frame is up to 560 px wide and as tall as your content; keep it under about 420 px tall. It has no padding of its own: add your own (around 16 px).

Look
- Use the theme variables so the card matches light and dark mode: var(--card-fg) text, var(--card-muted) secondary text, var(--card-bg) background, var(--card-line) borders and grid lines, var(--card-soft) subtle fills, var(--card-accent) the one highlight. The font is already set, and SVG shapes and text default to var(--card-fg); give text on an accent fill a color of its own.
- Mostly monochrome, one accent for what matters most. Big clear shapes, labels people can read at 12 px or more, no gradients for decoration, no emoji.
- Put the takeaway in your message text; the card shows it. Label axes and units, say what period the data covers, and use only real numbers you have.
"#;

const MAX_CHOICES: usize = 4;
const MAX_CHOICE_CHARS: usize = 80;
const MAX_REACT_CHARS: usize = 16;
const MAX_CARD_BYTES: u64 = 256 * 1024;

#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct SayInput {
    /// The message: one short chat bubble, a sentence or two.
    #[serde(default)]
    pub text: Option<String>,
    /// Absolute path of a self-contained HTML file you wrote: a card shown under the text. Read card_read_me before drawing one.
    #[serde(default)]
    pub card: Option<String>,
    /// A title for the card.
    #[serde(default)]
    pub card_title: Option<String>,
    /// Up to four short replies the user can tap instead of typing. Put them on your last message, after a question.
    #[serde(default)]
    pub choices: Vec<String>,
    /// One emoji reacting to the user's latest message. On its own it is a complete reply.
    #[serde(default)]
    pub react: Option<String>,
}

fn read_card(path: &str, title: Option<String>) -> Result<BuddyCard> {
    let path = std::path::Path::new(path);
    if !path.is_absolute() {
        return Err(GroveError::invalid_data("card must be an absolute path"));
    }
    let meta = std::fs::metadata(path)
        .map_err(|_| GroveError::invalid_data(format!("No file at {}", path.display())))?;
    if !meta.is_file() {
        return Err(GroveError::invalid_data("card must be an HTML file"));
    }
    if meta.len() > MAX_CARD_BYTES {
        return Err(GroveError::invalid_data(
            "card is over 256 KB: keep it to one small page",
        ));
    }
    let html = std::fs::read_to_string(path)
        .map_err(|_| GroveError::invalid_data("card must be a UTF-8 HTML file"))?;
    Ok(BuddyCard {
        html,
        title: title.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()),
    })
}

/// Check one `say` call and turn it into the update the timeline shows.
pub(crate) fn message(input: SayInput) -> Result<AcpUpdate> {
    let text = input.text.unwrap_or_default().trim().to_owned();
    let react = input
        .react
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty());
    if let Some(react) = &react {
        if react.chars().count() > MAX_REACT_CHARS || react.chars().any(|c| c.is_alphanumeric()) {
            return Err(GroveError::invalid_data("react takes a single emoji"));
        }
    }
    let choices: Vec<String> = input
        .choices
        .into_iter()
        .map(|c| c.trim().to_owned())
        .filter(|c| !c.is_empty())
        .collect();
    if choices.len() > MAX_CHOICES {
        return Err(GroveError::invalid_data("Offer at most four choices"));
    }
    if choices.iter().any(|c| c.chars().count() > MAX_CHOICE_CHARS) {
        return Err(GroveError::invalid_data(
            "Keep each choice to a short reply",
        ));
    }
    let card = input
        .card
        .filter(|path| !path.trim().is_empty())
        .map(|path| read_card(path.trim(), input.card_title))
        .transpose()?;
    if text.is_empty() && card.is_none() && react.is_none() {
        return Err(GroveError::invalid_data(
            "Say something: text, a card or a reaction",
        ));
    }
    if !choices.is_empty() && text.is_empty() {
        return Err(GroveError::invalid_data(
            "Choices answer a question: put it in text",
        ));
    }
    Ok(AcpUpdate::BuddySay {
        id: uuid::Uuid::new_v4().to_string(),
        text,
        choices,
        react,
        card,
    })
}

/// Show the message in the Buddy's conversation, or its group.
pub fn say(buddy: &Buddy, session: &str, input: SayInput) -> Result<()> {
    let update = message(input)?;
    let task = super::group::session_task(session);
    let key = format!("{}:{task}:{session}", buddy.project_hash);
    let handle = crate::acp::get_session_handle(&key)
        .ok_or_else(|| GroveError::not_found("Buddy runtime is no longer active"))?;
    handle.say(update);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(text: &str) -> SayInput {
        SayInput {
            text: Some(text.into()),
            ..Default::default()
        }
    }

    #[test]
    fn a_message_needs_words_a_card_or_a_reaction() {
        assert!(message(SayInput::default()).is_err());
        assert!(message(input("  ")).is_err());
        let react = SayInput {
            react: Some("👍".into()),
            ..Default::default()
        };
        assert!(
            matches!(message(react).unwrap(), AcpUpdate::BuddySay { react: Some(r), .. } if r == "👍")
        );
    }

    #[test]
    fn reactions_are_emoji_and_choices_follow_a_question() {
        let word = SayInput {
            react: Some("ok".into()),
            ..Default::default()
        };
        assert!(message(word).is_err());
        let bare = SayInput {
            react: Some("👍".into()),
            choices: vec!["Yes".into()],
            ..Default::default()
        };
        assert!(message(bare).is_err());
        let many = SayInput {
            choices: (0..5).map(|i| i.to_string()).collect(),
            ..input("Which?")
        };
        assert!(message(many).is_err());
        let asked = SayInput {
            choices: vec![" Yes ".into(), "".into(), "No".into()],
            ..input("Merge it?")
        };
        assert!(
            matches!(message(asked).unwrap(), AcpUpdate::BuddySay { choices, .. } if choices == ["Yes", "No"])
        );
    }

    #[test]
    fn cards_are_small_html_files_kept_with_the_message() {
        let path = std::env::temp_dir().join(format!("grove-card-{}.html", uuid::Uuid::new_v4()));
        std::fs::write(&path, "<p>hi</p>").unwrap();
        let drawn = SayInput {
            card: Some(path.display().to_string()),
            card_title: Some(" Trend ".into()),
            ..Default::default()
        };
        let update = message(drawn).unwrap();
        assert!(
            matches!(update, AcpUpdate::BuddySay { card: Some(BuddyCard { html, title }), .. } if html == "<p>hi</p>" && title.as_deref() == Some("Trend"))
        );
        std::fs::remove_file(&path).ok();
        let relative = SayInput {
            card: Some("card.html".into()),
            ..Default::default()
        };
        assert!(message(relative).is_err());
    }

    #[test]
    fn said_messages_are_the_buddys_words_in_its_history() {
        use crate::acp::AcpUpdate;
        let user = |text: &str| AcpUpdate::UserMessage {
            message_id: None,
            text: text.into(),
            attachments: Vec::new(),
            sender: None,
            client_message_id: None,
            terminal: false,
        };
        let chunk = |text: &str| AcpUpdate::MessageChunk {
            message_id: None,
            text: text.into(),
        };
        let said = |text: &str, choices: &[&str]| AcpUpdate::BuddySay {
            id: text.into(),
            text: text.into(),
            choices: choices.iter().map(|c| c.to_string()).collect(),
            react: None,
            card: None,
        };
        let history = vec![
            user("How did CI do?"),
            chunk("Let me check the logs."),
            said("Two runs failed on macOS.", &[]),
            said("Want me to fix it?", &["Yes", "Later"]),
            chunk("I told the user about CI."),
            user("Thanks"),
            chunk("You're welcome."),
        ];
        let entries: Vec<_> = crate::buddy::entries_of(history, false)
            .into_iter()
            .map(|e| (e.role, e.text))
            .collect();
        assert_eq!(
            entries,
            vec![
                ("user", "How did CI do?".to_string()),
                ("assistant", "Two runs failed on macOS.".to_string()),
                (
                    "assistant",
                    "Want me to fix it?\n[choices: Yes / Later]".to_string()
                ),
                ("user", "Thanks".to_string()),
                ("assistant", "You're welcome.".to_string()),
            ]
        );
    }
}
