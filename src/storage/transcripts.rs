//! What voice input wrote: the recent texts, and daily totals that outlive them.
//!
//! Text stays on this machine and is dropped after `KEEP_DAYS`; no audio is kept.

use chrono::{DateTime, Duration, Local, NaiveDate, Utc};
use rusqlite::params;
use serde::Serialize;

use crate::error::Result;

const KEEP_DAYS: i64 = 30;
/// Days the statistics cover, today included.
const STATS_DAYS: i64 = 30;
const PAGE: usize = 50;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub id: i64,
    pub text: String,
    pub app: String,
    pub duration_ms: u64,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayWords {
    pub day: NaiveDate,
    pub words: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppWords {
    pub app: String,
    pub words: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptStats {
    pub words: u64,
    pub duration_ms: u64,
    pub recordings: u64,
    /// Every day of the period, oldest first, also those without a recording.
    pub days: Vec<DayWords>,
    /// Most words first.
    pub apps: Vec<AppWords>,
}

/// Chinese and Japanese count by character, everything else by word.
pub fn count_words(text: &str) -> u64 {
    let mut count = 0;
    let mut in_word = false;
    for c in text.chars() {
        let ideograph = matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}');
        if ideograph {
            count += 1;
            in_word = false;
        } else if c.is_alphanumeric() {
            count += u64::from(!in_word);
            in_word = true;
        } else if !(in_word && matches!(c, '\'' | '’' | '-' | '_' | '.')) {
            in_word = false;
        }
    }
    count
}

pub fn add(text: &str, app: &str, duration_ms: u64) -> Result<()> {
    add_at(text, app, duration_ms, Utc::now())
}

fn add_at(text: &str, app: &str, duration_ms: u64, at: DateTime<Utc>) -> Result<()> {
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO transcripts (text, app, duration_ms, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![text, app, duration_ms as i64, at.timestamp_millis()],
    )?;
    tx.execute(
        "INSERT INTO transcript_days (day, app, words, duration_ms, recordings) VALUES (?1, ?2, ?3, ?4, 1)
         ON CONFLICT (day, app) DO UPDATE SET words = words + excluded.words,
             duration_ms = duration_ms + excluded.duration_ms, recordings = recordings + 1",
        params![
            at.with_timezone(&Local).date_naive().to_string(),
            app,
            count_words(text) as i64,
            duration_ms as i64
        ],
    )?;
    tx.execute(
        "DELETE FROM transcripts WHERE created_at < ?1",
        params![(Utc::now() - Duration::days(KEEP_DAYS)).timestamp_millis()],
    )?;
    tx.commit()?;
    Ok(())
}

/// Newest first; `before` is the last id of the page above.
pub fn list(query: &str, before: Option<i64>) -> Result<Vec<Transcript>> {
    let conn = crate::storage::database::connection();
    let mut stmt = conn.prepare(
        "SELECT id, text, app, duration_ms, created_at FROM transcripts
         WHERE id < ?1 AND created_at >= ?2
           AND (instr(lower(text), lower(?3)) > 0 OR instr(lower(app), lower(?3)) > 0)
         ORDER BY id DESC LIMIT ?4",
    )?;
    let oldest = (Utc::now() - Duration::days(KEEP_DAYS)).timestamp_millis();
    let rows = stmt.query_map(
        params![
            before.unwrap_or(i64::MAX),
            oldest,
            query.trim(),
            PAGE as i64
        ],
        |row| {
            Ok(Transcript {
                id: row.get(0)?,
                text: row.get(1)?,
                app: row.get(2)?,
                duration_ms: row.get::<_, i64>(3)?.max(0) as u64,
                created_at: DateTime::from_timestamp_millis(row.get(4)?).unwrap_or_default(),
            })
        },
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The totals keep counting a deleted text.
pub fn delete(id: i64) -> Result<()> {
    crate::storage::database::connection()
        .execute("DELETE FROM transcripts WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn stats() -> Result<TranscriptStats> {
    let today = Local::now().date_naive();
    let first = today - Duration::days(STATS_DAYS - 1);
    let conn = crate::storage::database::connection();
    let mut stmt = conn.prepare(
        "SELECT day, app, words, duration_ms, recordings FROM transcript_days WHERE day >= ?1",
    )?;
    let rows = stmt.query_map(params![first.to_string()], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?.max(0) as u64,
            row.get::<_, i64>(3)?.max(0) as u64,
            row.get::<_, i64>(4)?.max(0) as u64,
        ))
    })?;
    let mut days: Vec<DayWords> = (0..STATS_DAYS)
        .map(|n| DayWords {
            day: first + Duration::days(n),
            words: 0,
        })
        .collect();
    let mut apps: std::collections::HashMap<String, u64> = Default::default();
    let (mut words, mut duration_ms, mut recordings) = (0, 0, 0);
    for row in rows {
        let (day, app, w, d, r) = row?;
        words += w;
        duration_ms += d;
        recordings += r;
        *apps.entry(app).or_default() += w;
        if let Some(entry) = days.iter_mut().find(|e| e.day.to_string() == day) {
            entry.words += w;
        }
    }
    let mut apps: Vec<AppWords> = apps
        .into_iter()
        .map(|(app, words)| AppWords { app, words })
        .collect();
    apps.sort_by(|a, b| b.words.cmp(&a.words).then_with(|| a.app.cmp(&b.app)));
    Ok(TranscriptStats {
        words,
        duration_ms,
        recordings,
        days,
        apps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_characters_in_chinese_and_words_elsewhere() {
        assert_eq!(count_words("你好，世界"), 4);
        assert_eq!(count_words("don't ship v0.17.3 yet."), 4);
        assert_eq!(count_words("把 Soniox 的词表改了"), 7);
        assert_eq!(count_words(" … "), 0);
    }

    #[test]
    fn totals_outlive_the_texts() {
        let _lock = crate::storage::database::test_lock().blocking_lock();
        let temp = tempfile::tempdir().expect("tempdir");
        crate::storage::set_grove_dir_override(Some(temp.path().to_path_buf()));

        add("Hello there", "Notes", 1_000).expect("add");
        add("你好", "Slack", 2_000).expect("add");
        // Past both the texts' and the statistics' period.
        add_at("old words", "Notes", 500, Utc::now() - Duration::days(40)).expect("add");

        let all = list("", None).expect("list");
        assert_eq!(
            all.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(),
            ["你好", "Hello there"]
        );
        assert_eq!(list("HELLO", None).expect("search").len(), 1);
        assert_eq!(list("slack", None).expect("search").len(), 1);
        assert_eq!(list("", Some(all[0].id)).expect("next page").len(), 1);

        delete(all[0].id).expect("delete");
        assert_eq!(list("", None).expect("list").len(), 1);
        let stats = stats().expect("stats");
        assert_eq!(
            (stats.words, stats.duration_ms, stats.recordings),
            (4, 3_000, 2)
        );
        assert_eq!(stats.days.len(), 30);
        assert_eq!(stats.days.last().expect("today").words, 4);
        assert_eq!(stats.apps.len(), 2);

        crate::storage::set_grove_dir_override(None);
    }
}
