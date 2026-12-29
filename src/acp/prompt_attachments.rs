//! Attachments in the form the Agent takes. The chat keeps the originals.

use std::path::Path;

use base64::Engine;

use super::{validate_prompt_content, AcpSessionHandle, ContentBlockData};
use crate::storage::chat_attachments::{
    attachments_dir, store_attachment_bytes_to_dir, StoredAttachment,
};

impl AcpSessionHandle {
    /// Audio goes to an Agent that can't hear it as a link to the file, which
    /// every Agent takes. An error says what the Agent does not support.
    pub(super) fn attachments_for_agent(
        &self,
        attachments: &[ContentBlockData],
    ) -> Result<Vec<ContentBlockData>, String> {
        let capabilities = self.prompt_capabilities.read().unwrap().clone();
        let attachments = attachments
            .iter()
            .map(|block| match (block, &self.chat_id) {
                (
                    ContentBlockData::Audio {
                        data,
                        mime_type,
                        label,
                    },
                    Some(chat_id),
                ) if !capabilities.audio => {
                    let dir = crate::buddy::attachments::studio_input_dir(
                        &self.project_key,
                        &self.task_id,
                    )
                    .unwrap_or_else(|| attachments_dir(&self.project_key, &self.task_id, chat_id));
                    audio_as_file(&dir, data, mime_type, label.as_deref())
                }
                _ => Ok(block.clone()),
            })
            .collect::<Result<Vec<_>, _>>()?;
        validate_prompt_content(&capabilities, &attachments)?;
        Ok(attachments)
    }
}

fn audio_as_file(
    dir: &Path,
    data: &str,
    mime_type: &str,
    label: Option<&str>,
) -> Result<ContentBlockData, String> {
    let failed = |error: String| format!("Prompt not sent — couldn't save the audio: {error}");
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|error| failed(error.to_string()))?;
    let name = file_name(label, mime_type);
    // A retry, or a file a chat app sent, is already there.
    let saved = dir.join(&name);
    let saved = std::fs::read(&saved)
        .is_ok_and(|existing| existing == bytes)
        .then(|| url::Url::from_file_path(&saved).ok())
        .flatten();
    let StoredAttachment {
        uri,
        name,
        mime_type,
        size,
    } = match saved {
        Some(uri) => StoredAttachment {
            name,
            mime_type: Some(mime_type.to_string()),
            size: bytes.len() as i64,
            uri: uri.into(),
        },
        None => store_attachment_bytes_to_dir(dir, &name, Some(mime_type), &bytes)
            .map_err(|error| failed(error.to_string()))?,
    };
    Ok(ContentBlockData::ResourceLink {
        uri,
        name,
        mime_type,
        size: Some(size),
        title: None,
        description: None,
        label: label.map(str::to_string),
    })
}

/// The label ("Audio #1", or a file's own name) with an extension that fits.
fn file_name(label: Option<&str>, mime_type: &str) -> String {
    let name = label.unwrap_or("audio").replace('#', "");
    let is_audio = mime_guess::from_path(&name)
        .first()
        .is_some_and(|mime| matches!(mime.type_().as_str(), "audio" | "video"));
    if is_audio {
        return name;
    }
    let subtype = mime_type
        .split(';')
        .next()
        .and_then(|mime| mime.trim().split_once('/'))
        .map_or("", |(_, subtype)| subtype.trim_start_matches("x-"));
    let extension = match subtype {
        "mpeg" | "mp3" => "mp3",
        "wav" | "wave" | "vnd.wave" => "wav",
        "mp4" | "m4a" => "m4a",
        "aac" | "aiff" | "flac" | "ogg" | "opus" | "webm" => subtype,
        _ => return name,
    };
    format!("{name}.{extension}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_becomes_a_link_to_the_saved_file() {
        let dir = tempfile::tempdir().unwrap();
        let block = audio_as_file(dir.path(), "c291bmQ=", "audio/mpeg", Some("Audio #1")).unwrap();
        let ContentBlockData::ResourceLink {
            uri, name, label, ..
        } = block
        else {
            panic!("not a link");
        };
        assert_eq!(name, "Audio 1.mp3");
        assert_eq!(label.as_deref(), Some("Audio #1"));
        let path = url::Url::parse(&uri).unwrap().to_file_path().unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"sound");

        // Sent again, it is the same file.
        audio_as_file(dir.path(), "c291bmQ=", "audio/mpeg", Some("Audio #1")).unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        // Another recording under the same label is not.
        audio_as_file(dir.path(), "b3RoZXI=", "audio/mpeg", Some("Audio #1")).unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn audio_files_are_named_for_their_type() {
        assert_eq!(
            file_name(Some("Audio #2"), "audio/webm;codecs=opus"),
            "Audio 2.webm"
        );
        assert_eq!(file_name(Some("录音.m4a"), "audio/x-m4a"), "录音.m4a");
        assert_eq!(file_name(None, "audio/x-wav"), "audio.wav");
        assert_eq!(file_name(Some("a"), "audio/unknown"), "a");
    }
}
