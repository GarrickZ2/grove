//! How a Buddy looks: a shape and color, or a body it drew itself; Grove's
//! eyes in one of a few styles; and what it wears. The user dresses a Buddy
//! in its settings; a Buddy can also change or draw its own look.
use crate::error::{GroveError, Result};
use crate::storage::buddies::Buddy;
use rmcp::schemars::{self, JsonSchema};
use serde::Deserialize;
use serde_json::{Map, Value};

const SHAPES: &[&str] = &[
    "circle", "blob", "squircle", "drop", "egg", "pebble", "leaf", "hexagon", "flower", "heart",
    "ghost", "star",
];
const COLORS: &[&str] = &[
    "#10b981", "#14b8a6", "#3b82f6", "#6366f1", "#8b5cf6", "#f59e0b", "#ef4444",
];
const EYES: &[&str] = &[
    "oval", "dot", "round", "pill", "googly", "happy", "sleepy", "wink",
];
const GLASSES: &[&str] = &[
    "none", "round", "square", "shades", "lennon", "monocle", "hearts", "visor",
];
const HEADS: &[&str] = &[
    "none",
    "sprout",
    "headphones",
    "beanie",
    "beret",
    "cap",
    "crown",
    "party",
    "wizard",
    "antenna",
    "halo",
    "flower",
];
const FACES: &[&str] = &[
    "none", "blush", "bowtie", "scarf", "mustache", "bandage", "freckles", "smile", "badge",
];
const TEXTURES: &[&str] = &[
    "glossy", "flat", "gradient", "spots", "stripes", "fuzzy", "glow",
];
const ACCENTS: &[&str] = &["#27272a", "#ffffff", "#f59e0b", "#ef4444", "#3b82f6"];

/// Only what changes; everything else stays as it is.
#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct LookInput {
    /// circle, blob, squircle, drop, egg, pebble, leaf, hexagon, flower, heart, ghost or star.
    pub shape: Option<String>,
    /// #10b981 green, #14b8a6 teal, #3b82f6 blue, #6366f1 indigo, #8b5cf6 violet, #f59e0b amber or #ef4444 red.
    pub color: Option<String>,
    /// oval, dot, round, pill, googly, happy, sleepy or wink.
    pub eyes: Option<String>,
    /// none, round, square, shades, lennon, monocle, hearts or visor.
    pub glasses: Option<String>,
    /// none, sprout, headphones, beanie, beret, cap, crown, party, wizard, antenna, halo or flower.
    pub head: Option<String>,
    /// none, blush, bowtie, scarf, mustache, bandage, freckles, smile or badge.
    pub face: Option<String>,
    /// glossy, flat, gradient, spots, stripes, fuzzy or glow.
    pub texture: Option<String>,
    /// The one color for everything it wears: #27272a ink, #ffffff white, #f59e0b amber, #ef4444 red or #3b82f6 blue.
    pub accent: Option<String>,
    /// Absolute path to an SVG file you drew as your body, replacing the shape. "none" goes back to the shape. Read look_read_me first.
    pub image: Option<String>,
    /// Where Grove puts your eyes on your drawing, 0 (left) to 1 (right), measured to the middle between them.
    pub eyes_x: Option<f64>,
    /// Where Grove puts your eyes on your drawing, 0 (top) to 1 (bottom).
    pub eyes_y: Option<f64>,
    /// Space between your eyes as a share of your width, 0.05 to 0.5.
    pub eyes_gap: Option<f64>,
    /// Your eyes' color as #rrggbb, so they show on your drawing. White by default.
    pub eye_color: Option<String>,
}

/// Largest drawing accepted, so every list of Buddies stays light.
const IMAGE_LIMIT: usize = 48 * 1024;

pub const LOOK_GUIDE: &str = "How to draw your own body for change_look:\n\
- One SVG file with viewBox=\"0 0 100 100\". Draw only your body: no eyes (Grove draws them, so they blink, look around and show when you're working), no text, no background.\n\
- Fill most of the box (about 80 units across). People see you as small as 16px: keep a clear silhouette, a few flat colors, no thin lines or fine detail.\n\
- Leave a plain area for your face, then say where it is with eyes_x and eyes_y (0 to 1), and eyes_gap. Pick eye_color to contrast with that area.\n\
- No scripts, links, external images or fonts; they are not shown. At most 48 KB.\n\
- Ears, horns, tails and the like belong in the drawing. Glasses, headwear and the face accessory still work on top.\n\
- Write the file with your own tools, then call change_look with image set to its absolute path. Tell the user what you drew.";

/// The SVG as stored: checked to be one SVG document of reasonable size.
fn drawing(path: &str) -> Result<String> {
    let path = std::path::Path::new(path);
    if !path.is_absolute() {
        return Err(GroveError::invalid_data("image must be an absolute path"));
    }
    let bytes = std::fs::read(path)
        .map_err(|e| GroveError::invalid_data(format!("Couldn't read {}: {e}", path.display())))?;
    if bytes.len() > IMAGE_LIMIT {
        return Err(GroveError::invalid_data(
            "The drawing is over 48 KB; simplify it",
        ));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| GroveError::invalid_data("The drawing must be an SVG text file"))?;
    let start = text
        .find("<svg")
        .ok_or_else(|| GroveError::invalid_data("The drawing must be an SVG"))?;
    let end = text
        .rfind("</svg>")
        .ok_or_else(|| GroveError::invalid_data("The drawing must be a complete SVG"))?;
    let svg = &text[start..end + "</svg>".len()];
    let lower = svg.to_lowercase();
    if lower.contains("<script") || lower.contains("<foreignobject") {
        return Err(GroveError::invalid_data(
            "The drawing can't contain scripts or embedded HTML",
        ));
    }
    Ok(svg.to_string())
}

fn fraction(key: &str, value: f64, min: f64, max: f64) -> Result<f64> {
    if !value.is_finite() || value < min || value > max {
        return Err(GroveError::invalid_data(format!(
            "{key} must be between {min} and {max}"
        )));
    }
    Ok((value * 1000.0).round() / 1000.0)
}

/// The avatar after this change, as stored.
pub(crate) fn changed(id: &str, current: Option<&str>, input: LookInput) -> Result<String> {
    let mut look: Map<String, Value> = current
        .and_then(|value| serde_json::from_str::<Value>(value).ok())
        .and_then(|value| value.as_object().cloned())
        .filter(|look| look.contains_key("shape") && look.contains_key("color"))
        .unwrap_or_else(|| fallback(id));
    let shape_chosen = input.shape.is_some();
    let fields = [
        ("shape", input.shape, SHAPES),
        ("color", input.color, COLORS),
        ("eyes", input.eyes, EYES),
        ("glasses", input.glasses, GLASSES),
        ("head", input.head, HEADS),
        ("face", input.face, FACES),
        ("texture", input.texture, TEXTURES),
        ("accent", input.accent, ACCENTS),
    ];
    let mut any = false;
    for (key, value, options) in fields {
        let Some(value) = value else { continue };
        let value = value.trim().to_lowercase();
        if !options.contains(&value.as_str()) {
            return Err(GroveError::invalid_data(format!(
                "{key} must be one of: {}",
                options.join(", ")
            )));
        }
        look.insert(key.into(), Value::String(value));
        any = true;
    }
    // A shape picked now replaces a drawing.
    if shape_chosen {
        look.remove("image");
        look.remove("eyes_at");
    }
    if let Some(image) = input.image.as_deref().map(str::trim) {
        if image.eq_ignore_ascii_case("none") {
            look.remove("image");
            look.remove("eyes_at");
        } else {
            look.insert("image".into(), Value::String(drawing(image)?));
        }
        any = true;
    }
    let placed = [
        ("x", "eyes_x", input.eyes_x, 0.0, 1.0),
        ("y", "eyes_y", input.eyes_y, 0.0, 1.0),
        ("gap", "eyes_gap", input.eyes_gap, 0.05, 0.5),
    ];
    if placed.iter().any(|(.., value, _, _)| value.is_some())
        || look.contains_key("image") && !look.contains_key("eyes_at")
    {
        let mut at = look
            .get("eyes_at")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_else(|| {
                let mut at = Map::new();
                at.insert("x".into(), 0.5.into());
                at.insert("y".into(), 0.45.into());
                at.insert("gap".into(), 0.18.into());
                at
            });
        for (field, key, value, min, max) in placed {
            if let Some(value) = value {
                at.insert(field.into(), fraction(key, value, min, max)?.into());
                any = true;
            }
        }
        look.insert("eyes_at".into(), Value::Object(at));
    }
    if let Some(color) = input.eye_color.as_deref().map(str::trim) {
        let valid = color.len() == 7
            && color.starts_with('#')
            && color[1..].chars().all(|c| c.is_ascii_hexdigit());
        if !valid {
            return Err(GroveError::invalid_data("eye_color must be #rrggbb"));
        }
        look.insert("eye_color".into(), Value::String(color.to_lowercase()));
        any = true;
    }
    if !any {
        return Err(GroveError::invalid_data("Say what to change"));
    }
    Ok(Value::Object(look).to_string())
}

/// The look a Buddy without a saved one is shown with, picked from its id
/// exactly as the web app picks it.
fn fallback(id: &str) -> Map<String, Value> {
    let mut hash: u32 = 2166136261;
    for unit in id.encode_utf16() {
        hash = (hash ^ u32::from(unit)).wrapping_mul(16777619);
    }
    let mut look = Map::new();
    look.insert("shape".into(), SHAPES[(hash % 4) as usize].into());
    look.insert("color".into(), COLORS[((hash / 4) % 7) as usize].into());
    look
}

/// Change the Buddy's own look and return the stored avatar. The chat shows
/// the change with the look it replaced, so the user can undo it.
pub async fn change(buddy: &Buddy, session: &str, input: LookInput) -> Result<String> {
    let avatar = changed(&buddy.id, buddy.avatar.as_deref(), input)?;
    super::configuration::update(
        &buddy.id,
        super::configuration::Patch {
            avatar: Some(avatar.clone()),
            ..Default::default()
        },
    )
    .await?;
    let task = super::group::session_task(session);
    let key = format!("{}:{task}:{session}", buddy.project_hash);
    if let Some(handle) = crate::acp::get_session_handle(&key) {
        handle.emit(crate::acp::AcpUpdate::BuddyLook {
            before: buddy.avatar.clone(),
            after: avatar.clone(),
        });
    }
    Ok(avatar)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_keeps_the_rest_of_the_look() {
        let current = r##"{"shape":"blob","color":"#3b82f6","head":"crown"}"##;
        let next = changed(
            "ada",
            Some(current),
            LookInput {
                glasses: Some("Round".into()),
                head: Some("none".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let value: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(value["shape"], "blob");
        assert_eq!(value["glasses"], "round");
        assert_eq!(value["head"], "none");
    }

    #[test]
    fn a_drawing_replaces_the_shape_and_places_the_eyes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("me.svg");
        std::fs::write(&file, "<?xml version=\"1.0\"?>\n<svg viewBox=\"0 0 100 100\"><circle cx=\"50\" cy=\"50\" r=\"40\" fill=\"pink\"/></svg>\n").unwrap();
        let current = r##"{"shape":"blob","color":"#3b82f6","head":"crown"}"##;
        let drawn = changed(
            "ada",
            Some(current),
            LookInput {
                image: Some(file.display().to_string()),
                eyes_y: Some(0.6),
                eye_color: Some("#1E1B4B".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let value: Value = serde_json::from_str(&drawn).unwrap();
        assert!(value["image"].as_str().unwrap().starts_with("<svg"));
        assert_eq!(
            value["eyes_at"],
            serde_json::json!({"x": 0.5, "y": 0.6, "gap": 0.18})
        );
        assert_eq!(value["eye_color"], "#1e1b4b");
        assert_eq!(value["head"], "crown");
        // Picking a shape again puts the drawing away.
        let back = changed(
            "ada",
            Some(&drawn),
            LookInput {
                shape: Some("star".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let value: Value = serde_json::from_str(&back).unwrap();
        assert!(value.get("image").is_none() && value.get("eyes_at").is_none());
        std::fs::write(&file, "<svg><script>alert(1)</script></svg>").unwrap();
        assert!(changed(
            "ada",
            Some(current),
            LookInput {
                image: Some(file.display().to_string()),
                ..Default::default()
            }
        )
        .is_err());
        assert!(changed(
            "ada",
            Some(current),
            LookInput {
                image: Some("me.svg".into()),
                ..Default::default()
            }
        )
        .is_err());
        assert!(changed(
            "ada",
            Some(current),
            LookInput {
                eyes_x: Some(2.0),
                ..Default::default()
            }
        )
        .is_err());
    }

    #[test]
    fn only_known_parts_are_accepted() {
        let current = r##"{"shape":"blob","color":"#3b82f6"}"##;
        let laser = LookInput {
            glasses: Some("laser".into()),
            ..Default::default()
        };
        assert!(changed("ada", Some(current), laser).is_err());
        assert!(changed("ada", Some(current), LookInput::default()).is_err());
    }

    #[test]
    fn an_unsaved_look_starts_from_the_one_shown_today() {
        // The web app shows "buddy-123" with the shape and color this hash picks.
        let next = changed(
            "buddy-123",
            None,
            LookInput {
                head: Some("sprout".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let value: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"shape": value["shape"], "color": value["color"], "head": "sprout"})
        );
        assert_eq!(value["shape"], "squircle");
        assert_eq!(value["color"], "#10b981");
        let nova = fallback("5d9d9400-f36e-4087-b0ce-782ce6120876");
        assert_eq!(
            (nova["shape"].as_str(), nova["color"].as_str()),
            (Some("circle"), Some("#f59e0b"))
        );
    }
}
