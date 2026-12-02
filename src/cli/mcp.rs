//! MCP Server implementation for Grove
//!
//! Provides MCP tools for AI agents to interact with Grove tasks:
//! - grove_status: Check if running inside a Grove task
//! - grove_read_notes: Read user-written notes
//! - grove_read_review: Read review comments
//! - grove_reply_review: Reply to review comments
//! - grove_complete_task: Complete task (commit, sync, merge)

use std::{collections::HashSet, env};

use rmcp::{
    handler::server::{tool::ToolRouter, wrapper::Parameters},
    model::*,
    schemars,
    schemars::JsonSchema,
    tool, tool_router, ErrorData as McpError, ServerHandler, ServiceExt,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::acp;
use crate::git;
use crate::operations;
use crate::storage::{chat_history, comments, config, notes, tasks, workspace};

// ============================================================================
// Grove Instructions for AI
// ============================================================================

const MANAGEMENT_INSTRUCTIONS: &str = r#"
# Grove - Parallel Task Orchestration

Grove lets you break down work into isolated, parallel tasks under a project.
Each task provides an independent working directory where work can proceed
without affecting other tasks or the main codebase.

## Available Tools

### Task Management
1. **grove_list_projects** — Find a registered project
2. **grove_add_project_by_path** — Register a project (idempotent)
3. **grove_create_task** — Spawn an isolated subtask for parallel work
4. **grove_list_tasks** — Query existing active tasks
5. **grove_edit_note** — Write task notes (spec, context, instructions)

### Agent Chat Control
6. **grove_list_agents** — List available worker agents
7. **grove_start_chat** — Create and start a chat session (returns chat_id)
8. **grove_chat_status** — Get chat state, auto-connects if needed, returns available modes/models
9. **grove_send_prompt** — Send prompt / respond to permission / cancel turn
10. **grove_list_chats** — List chat sessions for a task

## Orchestration Workflow
1. Find or register the target project
2. Call `grove_list_agents` to see available worker agents
3. Call `grove_create_task` for each subtask
4. Call `grove_edit_note` to write task spec and context
5. Call `grove_start_chat` to launch a worker agent
6. Call `grove_chat_status` to wait for agent ready and get available modes/models
7. Call `grove_send_prompt` to instruct the worker (always call `grove_chat_status` first!)
8. Poll with `grove_chat_status` until idle
   - If `permission_needed`: use `grove_send_prompt` with `permission_option_id`
   - If stuck: use `grove_send_prompt` with `cancel: true`
9. Review results in `last_message` / `plan`, send follow-ups as needed

"#;

const CODING_EXECUTION_INSTRUCTIONS: &str =
    "Project-scoped Grove utilities for the current Coding Task.";

const STUDIO_EXECUTION_INSTRUCTIONS: &str =
    "Project-scoped Grove utilities for the current Studio Task.";

/// Element-format reference returned by `grove_sketch_read_me`. Adapted from
/// the excalidraw-mcp "cheat sheet" (MIT) with Grove-specific pseudo-elements.
const SKETCH_READ_ME: &str = r##"# Grove Sketch — Excalidraw Element Format

Thanks for calling `grove_sketch_read_me`! Call this ONCE before your first `grove_sketch_draw`. The static portion (element format, palette, examples) does not change; the **Available library items** section at the bottom reflects the user's currently installed Excalidraw libraries at call time.

## How drawing works in Grove

- One tool, `grove_sketch_draw`, handles both create and update.
- `elements` is a typed **array of objects** — send it as a real JSON array in the tool call, not as a string. Each object's `type` field discriminates it; the MCP schema validates the shape.
- Sketches are addressed by **name** (e.g. `"architecture"`). Name doesn't exist → a new sketch is created. Name exists → the call updates it.
- Each successful draw returns a `checkpoint_id`. Pass it back via `restoreCheckpoint` (first element) on the next call to continue from that state.
- Up to 100 recent checkpoints are kept (global LRU). You can revert to any earlier checkpoint by reusing its id.

## Grove Pseudo-Elements (place in the `elements` array)

**`restoreCheckpoint`** — at most one, must be first:
`{"type":"restoreCheckpoint","id":"<checkpoint_id>"}`
Loads the saved scene and appends your new elements on top.

**`delete`** — remove elements by id:
`{"type":"delete","ids":"r1,r2,a3"}`
Comma-separated. Also removes bound-text whose `containerId` matches. Place anywhere; applied to the base scene.

**`cameraUpdate`** — viewport hint for the widget (not drawn):
`{"type":"cameraUpdate","x":0,"y":0,"width":800,"height":600}`
Use 4:3 sizes: 400x300, 600x450, 800x600, 1200x900, 1600x1200. Emit BEFORE the elements it frames.

**`libraryItem`** — instantiate an icon from the user's installed Excalidraw library at a position. **Strongly prefer this over hand-drawn rectangles when an item with a matching semantic name exists** (e.g. for a database, use the library item named "database" instead of a labeled rectangle):
`{"type":"libraryItem","id":"<library-item-id>","x":300,"y":200}`
- `id` MUST be a `LibraryItem.id` from the **Available library items** section below. Do not invent ids.
- `x,y` is the top-left where the item is placed; the original `width/height` of the item are used (see the listing below).
- The server expands this into the item's underlying Excalidraw elements with fresh ids, offset by `(x, y)`. If the id isn't in the library, the call fails.

## Color Palette (use consistently)

### Primary strokes (on white)
| Name | Hex |
|------|-----|
| Blue | `#4a9eed` |
| Amber | `#f59e0b` |
| Green | `#22c55e` |
| Red | `#ef4444` |
| Purple | `#8b5cf6` |
| Pink | `#ec4899` |
| Cyan | `#06b6d4` |

### Pastel fills (for shape backgrounds)
| Color | Hex | Good for |
|-------|-----|----------|
| Light Blue | `#a5d8ff` | sources, primary nodes |
| Light Green | `#b2f2bb` | success, output |
| Light Orange | `#ffd8a8` | warning, pending |
| Light Purple | `#d0bfff` | processing, middleware |
| Light Red | `#ffc9c9` | error, critical |
| Light Yellow | `#fff3bf` | notes, decisions |
| Light Teal | `#c3fae8` | storage, data |
| Light Pink | `#eebefa` | analytics |

### Background zones (large rectangles behind a group, `"opacity":30`)
| Color | Hex | Good for |
|-------|-----|----------|
| Blue zone | `#dbe4ff` | UI / frontend layer |
| Purple zone | `#e5dbff` | logic / agent layer |
| Green zone | `#d3f9d8` | data / tool layer |

Dark mode: start with a huge `{type:"rectangle", x:-4000, y:-3000, width:10000, height:7500, backgroundColor:"#1e1e2e", fillStyle:"solid"}` background element.

### Style: hand-drawn or clean
Pick one look per sketch and keep it on every element.
- Hand-drawn (Excalidraw's default): `"roughness":1`, text `"fontFamily":5`.
- Clean (diagrams, UI flows, anything that should read as finished): `"roughness":0` on shapes and arrows, `"fontFamily":6` on text and labels (`"label":{"text":"…","fontFamily":6}`).
- Code or identifiers: `"fontFamily":3` (monospace).
Follow the user's wording when they ask for a look ("clean", "sketchy", "whiteboard").

## Excalidraw Elements

All elements require: `type`, `id` (unique string), `x`, `y`, `width`, `height`.
Defaults (omit to save tokens): `strokeColor="#1e1e1e"`, `backgroundColor="transparent"`, `fillStyle="solid"`, `strokeWidth=2`, `roughness=1`, `opacity=100`.

**Rectangle** — `{"type":"rectangle","id":"r1","x":100,"y":100,"width":200,"height":100}`
Add `"roundness":{"type":3}` for rounded corners, `"backgroundColor":"#a5d8ff","fillStyle":"solid"` for fill.

**Ellipse / Diamond** — same shape as rectangle.

**Labeled shape (PREFERRED for boxes with text)**:
```
{"type":"rectangle","id":"r1","x":100,"y":100,"width":200,"height":80,
 "label":{"text":"Hello","fontSize":20}}
```
Works on rectangle/ellipse/diamond. Text auto-centers; container auto-resizes. Saves tokens vs separate text elements.

**Labeled arrow** — add `"label":{"text":"connects"}` to an arrow.

**Standalone text** (titles, annotations only):
`{"type":"text","id":"t1","x":150,"y":140,"text":"Hello","fontSize":20}`
`x` is the LEFT edge. To center text at cx: `x = cx - text.length * fontSize * 0.25`.

**Arrow** with points and binding (connects two shapes — drags follow):
```
{"type":"arrow","id":"a1","x":300,"y":150,"width":200,"height":0,
 "points":[[0,0],[200,0]],"endArrowhead":"arrow",
 "startBinding":{"elementId":"r1","focus":0,"gap":1},
 "endBinding":{"elementId":"r2","focus":0,"gap":1}}
```
Non-elbow arrows (the default) bind via `focus` + `gap`:
- `focus`: -1..1 offset perpendicular to the line at the shape edge; `0` = centered.
- `gap`: pixel gap from the arrow tip to the shape edge; `1` is a safe default.

⚠️ Do NOT use `fixedPoint` on non-elbow arrows — Excalidraw resets the
binding to `null` on the next reconcile and the arrow detaches. `fixedPoint`
is only valid when you also set `"elbowed": true` on the arrow (orthogonal
elbow routing). For regular arrows, always use `focus` + `gap`.

`endArrowhead`: `null | "arrow" | "bar" | "dot" | "triangle"`.

Note: you do NOT need to set `boundElements` on the target shapes — the
server back-fills it automatically from the arrow's `startBinding` /
`endBinding` on save.

## Drawing Order (CRITICAL)

Array order = z-order (first = back, last = front).
**Emit progressively**: background → shape → its label → its arrows → next shape.
Draw decorations/art LAST.

## Camera & Sizing

The inline canvas is ~700px wide. Design for that constraint.

**4:3 camera sizes (always use one):**
- Camera S: 400×300 — zoomed detail (2-3 elements)
- Camera M: 600×450 — a section
- Camera L: 800×600 — standard full diagram (DEFAULT)
- Camera XL: 1200×900 — large overview; minimum readable fontSize 18
- Camera XXL: 1600×1200 — panorama; minimum readable fontSize 21

**Font size rules:**
- Body/labels: minimum 16
- Titles/headings: minimum 20
- Secondary annotations: minimum 14 (sparingly)

**Element sizing:**
- Labeled shapes: at least 120×60
- Leave 20-30px gaps between elements

ALWAYS emit the first `cameraUpdate` BEFORE the elements it frames.

## Full example

```
[
  {"type":"cameraUpdate","width":800,"height":600,"x":50,"y":50},
  {"type":"rectangle","id":"b1","x":100,"y":100,"width":200,"height":100,"roundness":{"type":3},"backgroundColor":"#a5d8ff","fillStyle":"solid","label":{"text":"Start","fontSize":20}},
  {"type":"rectangle","id":"b2","x":450,"y":100,"width":200,"height":100,"roundness":{"type":3},"backgroundColor":"#b2f2bb","fillStyle":"solid","label":{"text":"End","fontSize":20}},
  {"type":"arrow","id":"a1","x":300,"y":150,"width":150,"height":0,"points":[[0,0],[150,0]],"endArrowhead":"arrow","startBinding":{"elementId":"b1","focus":0,"gap":1},"endBinding":{"elementId":"b2","focus":0,"gap":1}}
]
```

## Sequence diagram recipe

Actors as labeled boxes in a row; a dashed vertical arrow with no head under each as its lifeline; messages as horizontal labeled arrows between lifelines, top to bottom; replies dashed.
```
[
  {"type":"cameraUpdate","width":800,"height":600,"x":0,"y":0},
  {"type":"rectangle","id":"uHead","x":60,"y":60,"width":120,"height":40,"roundness":{"type":3},"backgroundColor":"#a5d8ff","fillStyle":"solid","label":{"text":"User","fontSize":16}},
  {"type":"arrow","id":"uLine","x":120,"y":100,"width":0,"height":400,"points":[[0,0],[0,400]],"strokeColor":"#b0b0b0","strokeWidth":1,"strokeStyle":"dashed","endArrowhead":null},
  {"type":"rectangle","id":"sHead","x":460,"y":60,"width":120,"height":40,"roundness":{"type":3},"backgroundColor":"#ffd8a8","fillStyle":"solid","label":{"text":"Server","fontSize":16}},
  {"type":"arrow","id":"sLine","x":520,"y":100,"width":0,"height":400,"points":[[0,0],[0,400]],"strokeColor":"#b0b0b0","strokeWidth":1,"strokeStyle":"dashed","endArrowhead":null},
  {"type":"arrow","id":"m1","x":120,"y":160,"width":400,"height":0,"points":[[0,0],[400,0]],"endArrowhead":"arrow","label":{"text":"request","fontSize":16}},
  {"type":"arrow","id":"m2","x":520,"y":220,"width":-400,"height":0,"points":[[0,0],[-400,0]],"strokeStyle":"dashed","endArrowhead":"arrow","label":{"text":"response","fontSize":16}}
]
```
Lifeline and message arrows are not bound to the boxes: leave out `startBinding` / `endBinding` on them.

## Incremental editing example

First call creates the base and returns `checkpoint_id: "cp-abc…"`.
To add a third box afterwards:
```
[
  {"type":"restoreCheckpoint","id":"cp-abc..."},
  {"type":"rectangle","id":"b3","x":800,"y":100,"width":200,"height":100,"backgroundColor":"#ffd8a8","fillStyle":"solid","label":{"text":"Next","fontSize":20}}
]
```
To delete `b1` before adding `b3`: include `{"type":"delete","ids":"b1"}` anywhere.

## Common mistakes to avoid

- **Stringifying `elements`**: send the tool call with `elements` as a JSON array, NOT as a JSON-encoded string. Don't wrap it in extra quotes or escape inner quotes.
- **Reusing ids**: every element id must be unique. Don't reuse an id after deleting it — always pick a fresh id for replacements.
- **Camera aspect ratio**: non-4:3 causes distortion. Stick to the sizes above.
- **Low contrast**: light gray text on white is invisible. Minimum `#757575` on white.
- **Emoji in text**: Excalidraw's font does not render emoji — avoid them.
- **Tiny fonts**: below 14 becomes unreadable at display scale.

## Tips

- `cameraUpdate` is great for guiding attention while drawing complex diagrams. Emit multiple to pan/zoom across sections.
- For dark themes: put a massive dark rectangle at index 0 BEFORE any `cameraUpdate`. Use bright primary colors on top.
- Save every `checkpoint_id` in your reasoning; reverting is just passing an older id.

## Comments from the user

The user comments on elements of a sketch (one, several, or a group) or on an area of the canvas. `grove_sketch_read` lists the open ones with the elements each is on, by id, type and text, and the area when there is one. When asked to address them: read the sketch, change it with `grove_sketch_draw` (keep the ids of the elements you change, so the comment stays on them), then answer each comment with `grove_reply_review`, saying what you changed.

## Referencing a sketch in chat (sketch:// chip)

When you want the user to see a sketch you've drawn, write `sketch://<sketch-id>` somewhere in your chat message. The Grove UI renders that as a clickable chip showing the sketch's name; clicking it opens the sketch in the Sketch panel.

- The id must be the full sketch id (e.g. `sketch-550e8400-e29b-41d4-a716-446655440000`), NOT the human name. Get it from the `id` field returned by `grove_sketch_draw` / `grove_sketch_list` / `grove_sketch_read`.
- Write the URL as bare text (e.g. `Here's the flow: sketch://sketch-xxx`) — do not wrap it in a markdown link. The UI auto-detects bare `sketch://` URLs.
- One chip per sketch is enough. Don't repeat the same URL throughout a reply.
- Chips only resolve names for sketches in the current task. A `sketch://` id from a different task renders as "Unknown sketch".

Prefer chips over describing the sketch in prose — the user can click through to see the real canvas.
"##;

/// Returned by `grove_design_read_me`: how designs are stored, laid out and checked.
const DESIGN_READ_ME: &str = r##"# Grove Design — HTML pages on a board

A design is a set of HTML pages. Grove's Design panel shows them side by side as artboards on a board; the user can open any page full size, click through it, comment on elements, and move artboards around. You write the files with your normal file tools; there is no drawing tool.

## Files

```
design/
├── system/               the Project's design system (shared by every task; see below)
└── <design-name>/        one directory per design, e.g. design/checkout-flow/
    ├── design.json       the board: where each page sits, and labels
    ├── overview.html     one file per page, directly in this directory
    ├── detail.html
    └── assets/           images, extra CSS/JS the pages use
```

- Names use letters, digits, `-`, `_` and `.` only. Files and directories starting with `.` are Grove's; leave them alone.
- Each page is a complete HTML document that renders on its own. Link shared files by relative path: `../system/tokens.css`, `assets/logo.svg`. Fonts and libraries from a public CDN are fine.
- Link between pages with ordinary relative links (`<a href="detail.html">`). They work when the user plays the design, so wire up the navigation a real user would click.
- Pages run in a sandboxed frame: no cookies or localStorage, and no access to Grove. Keep state in memory.
- Use realistic content, not lorem ipsum.

## design.json

```json
{
  "name": "Checkout flow",
  "pages": [
    { "file": "cart.html",    "title": "Cart",    "x": 0,    "y": 0,    "width": 1440, "height": 900 },
    { "file": "payment.html", "title": "Payment", "x": 1560, "y": 0,    "width": 1440, "height": 900 },
    { "file": "receipt.html", "title": "Receipt", "x": 1560, "y": 1140, "width": 1440, "height": 900 }
  ],
  "labels": [
    { "text": "Checkout", "x": 0, "y": -150, "size": "title" },
    { "text": "Happy path, desktop", "x": 0, "y": -90, "size": "subtitle" }
  ]
}
```

- `x`, `y`: the artboard's top-left corner on the board, in page pixels. `width`, `height`: the viewport the page is designed for (default 1440 × 900; use 390 × 844 for a phone screen).
- Grove adds `rendered_height` to a page once it has rendered it: how tall the page really came out. The artboard is as tall as the larger of `height` and `rendered_height`. Read it back before you place anything under that page.
- `labels` are free text on the board: section titles (`"size": "title"`, about 72px tall) and smaller notes (`"subtitle"`, about 36px tall).
- A page that is not in `design.json` still shows; Grove puts it under the others.
- The user can drag artboards and labels, which rewrites `x` and `y` in this same file. Read `design.json` again before each edit and change only what you mean to change; do not regenerate it from memory, or you will undo the user's arrangement.
- The user can also change a page in the panel: text, colors, spacing, the order of elements. Those edits are written into the page's HTML file, mostly as inline styles. Read a page again before you edit it, and keep changes you did not make.
- `marks` in `design.json` are what the user wrote and drew on the board: sticky notes, text, shapes, pen strokes. They are the user's. Never change or remove them, and read them: a note beside a page is usually a request about that page.
- Keep the values worth tuning (colours, radii, spacing, type sizes) in CSS variables on `:root`, in the design system's `tokens.css` or in the page's own `<style>`. The panel lists them under Tweaks, and the user changes them there; the new value is written into that stylesheet.

## Laying out the board

Arrange pages so the board reads as a map of the product:

- One block per module or flow, with a title label above it. Leave 400px or more between blocks.
- Pages at the same level sit in one row, left to right in the order a user meets them, 120px apart.
- A page reached from another goes directly under the page it comes from: a detail page under its list page, a dialog state under the page that opens it. Leave about 240px between rows, measured from the real bottom of the row above.
- Variants of one page (empty, loading, error, mobile) sit next to it in the same row.
- Put labels about 150px above the top row of their block so they do not touch the artboards.

## The design system

`design/system/` is the Project's one design system. Every task of the Project sees the same directory, and any task may improve it.

- If it is empty, tell the user this Project has no design system yet and recommend creating one before the first page. If they would rather not, design the pages directly.
- A design system has:
  - `DESIGN.md` — the rules in prose: what the product should feel like, how to use colour, type, spacing, and what to avoid.
  - `tokens.css` — CSS custom properties for colours, type scale, spacing, radii, shadows (light and dark when the product has both).
  - `components.css` — the classes for buttons, inputs, cards, tables, navigation and the rest, built only from the tokens.
  - `tokens.html` and `components.html` — specimen pages that show every token and every component in all its states. The panel shows them as artboards, so the user can review and comment on the system itself.
- Pages link `../system/tokens.css` and `../system/components.css` and use those classes. Do not copy the styles into a page. When a page needs something the system lacks, add it to the system and its specimen page first, then use it.
- Read `DESIGN.md` before designing, and follow it.

## Seeing your work

After writing or changing pages, call `grove_design_read` with the design and page. While the user has the Design panel open, it returns the page as Grove rendered it: an image, plus a check of the page (content wider than the viewport, clipped or overlapping text, images that failed to load, script errors). Fix what it reports and read again. Call it with only the design to check the board layout (it reports artboards that overlap).

If no render is available, the tool says so. Then review the HTML yourself and tell the user you could not look at the result.

## Comments

The user comments on elements of a page. `grove_design_read` lists a page's open comments with the element each is on. When you have dealt with one, answer it with `grove_reply_review` using its id, saying what you changed.

## Pointing the user at a design

Write `design://<design-name>` in your reply (or `design://<design-name>/<page>.html` for one page, `design://system` for the design system). Grove shows it as a chip that opens the panel there. Write it as bare text, not inside a markdown link or backticks.
"##;

const UNKNOWN_TASK_INSTRUCTIONS: &str = r#"
# Grove - Task (unknown type)

Grove task environment variables are set but the project could not be resolved from the database. This usually indicates misconfiguration or a corrupt project entry.

Only two tools are available in this state: `grove_status` and `grove_read_notes`. Call `grove_status` first to see what went wrong and report back to the user.
"#;

/// What kind of task-environment this MCP server is running in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TaskEnvKind {
    /// Not in a task (orchestrator mode).
    NotInTask,
    /// Inside a Coding (git worktree) task.
    Coding,
    /// Inside a Studio task.
    Studio,
    /// Inside a task but the project record can't be resolved (corrupt / stale env).
    InTaskUnknown,
}

fn current_task_env_kind() -> TaskEnvKind {
    let Some((_task_id, project_path)) = get_task_context() else {
        return TaskEnvKind::NotInTask;
    };
    let hash = crate::storage::workspace::project_hash(&project_path);
    match crate::storage::workspace::load_project_by_hash(&hash) {
        Ok(Some(p)) => match p.project_type {
            crate::storage::workspace::ProjectType::Studio => TaskEnvKind::Studio,
            _ => TaskEnvKind::Coding,
        },
        _ => TaskEnvKind::InTaskUnknown,
    }
}

fn get_instructions() -> &'static str {
    instructions_for(current_task_env_kind())
}

fn instructions_for(kind: TaskEnvKind) -> &'static str {
    match kind {
        TaskEnvKind::NotInTask => MANAGEMENT_INSTRUCTIONS,
        TaskEnvKind::Coding => CODING_EXECUTION_INSTRUCTIONS,
        TaskEnvKind::Studio => STUDIO_EXECUTION_INSTRUCTIONS,
        TaskEnvKind::InTaskUnknown => UNKNOWN_TASK_INSTRUCTIONS,
    }
}

fn filter_tools(all: Vec<Tool>) -> Vec<Tool> {
    filter_tools_for(current_task_env_kind(), all)
}

/// The tools and server instructions the stdio `grove` MCP server advertises
/// to an agent inside a Coding or Studio Task — what a Working Session sees
/// at initialize / tools/list.
pub fn task_surface(studio: bool) -> (Vec<Tool>, &'static str) {
    let kind = if studio {
        TaskEnvKind::Studio
    } else {
        TaskEnvKind::Coding
    };
    (
        filter_tools_for(kind, GroveMcpServer::new().tool_router.list_all()),
        instructions_for(kind),
    )
}

fn filter_tools_for(kind: TaskEnvKind, all: Vec<Tool>) -> Vec<Tool> {
    // Visible in every in-task context (Coding, Studio, and the unknown-project
    // fallback state).
    let common_in_task: HashSet<&'static str> = HashSet::from(["status", "read_notes"]);
    // Coding-task-only tools.
    let coding_only: HashSet<&'static str> = HashSet::from([
        "read_review",
        "reply_review",
        "add_comment",
        "complete_task",
    ]);
    // Studio-task-only tools (also exposed to the orchestrator, see below).
    let studio_only: HashSet<&'static str> = HashSet::from([
        "sketch_read_me",
        "sketch_list",
        "sketch_read",
        "sketch_draw",
        "design_read_me",
        "design_read",
    ]);
    // Comments on design pages are review comments, so a Studio agent answers
    // them with the same tool a Coding agent uses.
    let studio_shared: HashSet<&'static str> = HashSet::from(["reply_review"]);
    // Skill-authoring tools — available while working inside any real task
    // (Coding or Studio) so an agent can capture a skill mid-flow.
    let authoring: HashSet<&'static str> = HashSet::from(["skill_create", "skill_list"]);
    // Routines delivered back into this Task — any real task (Coding or Studio).
    let routines: HashSet<&'static str> = HashSet::from([
        "create_routine",
        "list_routines",
        "update_routine",
        "delete_routine",
    ]);
    // Union of every in-task tool (used to carve out the orchestrator surface
    // — orchestrator never sees any in-task tool, including sketch).
    let any_in_task: HashSet<&str> = common_in_task
        .iter()
        .chain(coding_only.iter())
        .chain(studio_only.iter())
        .chain(authoring.iter())
        .chain(routines.iter())
        .copied()
        .collect();

    match kind {
        TaskEnvKind::NotInTask => {
            // Orchestrator: everything except in-task tools (sketch included —
            // sketch is Studio-worker-exclusive).
            all.into_iter()
                .filter(|t| !any_in_task.contains(t.name.as_ref()))
                .collect()
        }
        TaskEnvKind::Coding => all
            .into_iter()
            .filter(|t| {
                common_in_task.contains(t.name.as_ref())
                    || coding_only.contains(t.name.as_ref())
                    || authoring.contains(t.name.as_ref())
                    || routines.contains(t.name.as_ref())
            })
            .collect(),
        TaskEnvKind::Studio => all
            .into_iter()
            .filter(|t| {
                common_in_task.contains(t.name.as_ref())
                    || studio_only.contains(t.name.as_ref())
                    || studio_shared.contains(t.name.as_ref())
                    || authoring.contains(t.name.as_ref())
                    || routines.contains(t.name.as_ref())
            })
            .collect(),
        TaskEnvKind::InTaskUnknown => all
            .into_iter()
            .filter(|t| common_in_task.contains(t.name.as_ref()))
            .collect(),
    }
}

/// Grove MCP Server
#[derive(Clone)]
pub struct GroveMcpServer {
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
}

impl GroveMcpServer {
    pub fn new() -> Self {
        Self {
            tool_router: Self::tool_router(),
        }
    }
}

impl Default for GroveMcpServer {
    fn default() -> Self {
        Self::new()
    }
}

impl ServerHandler for GroveMcpServer {
    fn get_info(&self) -> ServerConfig {
        let mut info = ServerConfig::new(ServerCapabilities::builder().enable_tools().build());
        info.protocol_version = ProtocolVersion::LATEST;
        info.server_info = {
            let mut impl_info = Implementation::new("grove", env!("CARGO_PKG_VERSION"));
            impl_info.title = Some("Grove MCP Server".to_string());
            impl_info.website_url = Some("https://github.com/GarrickZ2/grove".to_string());
            impl_info
        };
        info.instructions = Some(get_instructions().to_string());
        info
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let tcc = rmcp::handler::server::tool::ToolCallContext::new(self, request, context);
        self.tool_router.call(tcc).await
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        Ok(ListToolsResult::with_all_items(filter_tools(
            self.tool_router.list_all(),
        )))
    }
}

// ============================================================================
// Tool Parameter Types
// ============================================================================

/// Single reply to a review comment
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct SingleReply {
    /// The comment ID to reply to
    pub comment_id: u32,
    /// The `project_id` of the review group this comment belongs to (from grove_read_review).
    /// Omit for comments on the current task's own review.
    pub project_id: Option<String>,
    /// Your reply message
    pub message: String,
    /// Set to true to mark the comment as resolved. Only the original comment creator can resolve.
    /// The creator is identified by matching agent_name + role against the comment's author field.
    pub resolve: Option<bool>,
}

/// Parameters for reading review comments
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct ReadReviewParams {
    /// Optional file path/name query for fuzzy matching. Only comments in files with matching paths are returned.
    pub file_search: Option<String>,
    /// Optional comment ID for precise retrieval of a single comment and its replies.
    pub comment_id: Option<u32>,
}

/// Batch reply parameters - reply to multiple comments at once
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct ReplyReviewParams {
    /// List of replies to send
    pub replies: Vec<SingleReply>,
    /// Agent name (e.g., "Claude Code"). Combined with role to form full author name.
    pub agent_name: Option<String>,
    /// Role of the agent (e.g., "Reviewer", "Implementer"). Combined with agent_name.
    pub role: Option<String>,
}

/// Single comment item
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct CommentItem {
    /// Type of comment: "inline", "file", or "project" (defaults to "inline")
    pub comment_type: Option<String>,
    /// File path (required for inline/file, omit for project)
    pub file_path: Option<String>,
    /// Start line number (required for inline only, 1-based)
    pub start_line: Option<u32>,
    /// End line number (required for inline only, 1-based). Defaults to start_line if omitted.
    pub end_line: Option<u32>,
    /// Comment content
    pub content: String,
    /// The `project_id` of a linked project's review group (from grove_read_review). When set,
    /// file_path is relative to that project's root. Omit to comment on the current task.
    pub project_id: Option<String>,
}

/// Add comment parameters
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct AddCommentParams {
    /// List of comments to create. Pass a single-element array to create one comment.
    pub comments: Vec<CommentItem>,
    /// Agent name (e.g., "Claude Code"). Combined with role to form full author name.
    pub agent_name: Option<String>,
    /// Role of the agent (e.g., "Reviewer", "Planner", "Implementer"). Combined with agent_name.
    pub role: Option<String>,
}

/// Complete task parameters
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct CompleteTaskParams {
    /// Commit message for the changes
    pub commit_message: String,
}

/// Add project by local path (workspace-scoped)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct AddProjectByPathParams {
    /// Local filesystem path to a git repository (or a subdirectory within it)
    pub path: String,
}

/// List registered projects (workspace-scoped)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct ListProjectsParams {
    /// Optional fuzzy query for filtering by project path
    pub query: Option<String>,
}

/// Create task under a project (workspace-scoped)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct CreateTaskParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Human-readable task name
    pub name: String,
}

/// List active tasks under a project (workspace-scoped)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct ListTasksParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Optional fuzzy query for filtering tasks
    pub query: Option<String>,
}

/// Edit notes for a task (workspace-scoped, for orchestrator agents)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct EditNoteParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Task ID
    pub task_id: String,
    /// New note content (markdown). Replaces entire note. Pass empty string to clear.
    pub content: String,
}

/// Identifies one Routine of the current Task.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct RoutineIdParams {
    /// Routine id from create_routine or list_routines.
    pub id: String,
}

/// Edit one Routine of the current Task.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct RoutineUpdateParams {
    /// Routine id from create_routine or list_routines.
    pub id: String,
    #[serde(flatten)]
    pub patch: crate::automation::task_routines::TaskRoutinePatch,
}

/// Create a local skill entry (in-task authoring tool)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct SkillCreateParams {
    /// Package (category) the skill belongs to. Upserted: reused if it already
    /// exists as a local package; created under `~/.grove/skills/local/<package>/`
    /// if new. Fails if the name is an existing read-only git package.
    pub package: String,
    /// Skill name — also the directory name and the SKILL.md `name` field.
    pub name: String,
    /// One-line description for the SKILL.md front-matter.
    pub description: String,
}

/// Start a chat session for a task (management tool)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct StartChatParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Task ID
    pub task_id: String,
    /// Chat name (default: "New Chat {timestamp}")
    pub name: Option<String>,
    /// Agent to use (default: config default). Use grove_list_agents to see available agents.
    pub agent: Option<String>,
}

/// Send a prompt, respond to permission, or cancel a chat turn (management tool).
///
/// Exactly one of `text`, `permission_option_id`, or `cancel` must be provided:
/// - `text` → send a prompt (optionally switch mode/model first)
/// - `permission_option_id` → respond to a pending permission request
/// - `cancel: true` → cancel the current agent turn
///
/// Note: file/image attachments are not currently supported via MCP — prompts
/// sent through this tool always carry an empty attachment list, both for
/// local-owned and remote-socket-owned sessions.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct SendPromptParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Task ID
    pub task_id: String,
    /// Chat ID
    pub chat_id: String,
    /// Prompt text to send. Mutually exclusive with permission_option_id and cancel.
    pub text: Option<String>,
    /// Switch agent mode before sending prompt (e.g., "plan", "code"). Only used with text.
    pub mode_id: Option<String>,
    /// Switch agent model before sending prompt (e.g., "opus", "sonnet"). Only used with text.
    pub model_id: Option<String>,
    /// Change the thought-level / reasoning-effort selector before sending prompt.
    /// Must provide both `thought_level_config_id` (from grove_chat_status) and
    /// `thought_level_value_id`. Only used with text.
    pub thought_level_config_id: Option<String>,
    /// Value id for the thought-level selector; pair with `thought_level_config_id`.
    pub thought_level_value_id: Option<String>,
    /// Respond to a pending permission request with this option ID. Mutually exclusive with text and cancel.
    pub permission_option_id: Option<String>,
    /// Set to true to cancel the current agent turn. Mutually exclusive with text and permission_option_id.
    #[serde(default)]
    pub cancel: bool,
    /// Sender name (e.g., "Claude Code (Orchestrator)"). Shown in chat UI to identify who sent the message.
    pub sender: Option<String>,
}

/// Query chat status (management tool)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct ChatStatusParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Task ID
    pub task_id: String,
    /// Chat ID
    pub chat_id: String,
}

/// List chats for a task (management tool)
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct ListChatsParams {
    /// Project ID (hash)
    pub project_id: String,
    /// Task ID
    pub task_id: String,
    /// Optional fuzzy query for filtering by chat name
    pub query: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema, Default)]
pub struct SketchListParams {}

#[derive(Debug, Deserialize, JsonSchema, Default)]
pub struct DesignReadParams {
    /// Design name: its directory under `design/`, or `system` for the design
    /// system. Omit to list every design in this task.
    #[serde(default)]
    pub design: Option<String>,
    /// Page file inside the design, e.g. `overview.html`. Omit to read the
    /// board layout of the design.
    #[serde(default)]
    pub page: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SketchReadParams {
    /// Sketch reference — either the sketch name (preferred) or a `sketch-<uuid>` id.
    pub sketch: String,
    /// If true, include the full Excalidraw scene JSON in the response.
    /// Default false — only a summary + current checkpoint_id is returned (saves tokens).
    #[serde(default)]
    pub detail_full: bool,
}

/// Nested label for a shape (auto-centered, auto-resizing text binding).
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct SketchElementLabel {
    /// Label text.
    pub text: String,
    /// Font size in px. Minimum 14 for readability; 16+ for body, 20+ for titles.
    #[serde(skip_serializing_if = "Option::is_none", rename = "fontSize")]
    pub font_size: Option<f64>,
    /// Text color override (hex). Defaults to the container's strokeColor.
    #[serde(skip_serializing_if = "Option::is_none", rename = "strokeColor")]
    pub stroke_color: Option<String>,
    /// Font: 5 hand-drawn (default), 6 clean sans-serif, 3 monospace.
    #[serde(skip_serializing_if = "Option::is_none", rename = "fontFamily")]
    pub font_family: Option<u8>,
}

/// Rounded-corner descriptor. Use `{"type": 3}` for the standard adaptive rounding.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct SketchElementRoundness {
    /// Rounding algorithm: 3 = adaptive radius (recommended), 2 = proportional.
    #[serde(rename = "type")]
    pub kind: u32,
}

/// Arrow endpoint binding: anchors an arrow tip to a shape so dragging the
/// shape moves the arrow with it.
///
/// **Non-elbow arrows (the default)** MUST use `focus` + `gap`. `fixedPoint`
/// is ignored by Excalidraw on non-elbow arrows and will be reset to `null`
/// on the next scene reconcile — your binding will silently break.
///
/// **Elbow arrows** (`"elbowed": true`) use `fixedPoint` instead. `focus`
/// and `gap` are not meaningful in that mode.
///
/// Safe default for the common case (straight arrow between two shapes):
/// `{"elementId": "rect1", "focus": 0, "gap": 1}`.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct SketchElementBinding {
    /// Id of the shape this arrow end is bound to.
    #[serde(rename = "elementId")]
    pub element_id: String,
    /// [-1.0, 1.0] — offset perpendicular to the arrow line at the
    /// intersection with the shape's edge. `0` = centered on the edge.
    /// Required for non-elbow arrows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus: Option<f64>,
    /// Pixel gap between the arrow tip and the shape's edge. Typical
    /// value: `1`. Required for non-elbow arrows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gap: Option<f64>,
    /// ELBOW ARROWS ONLY. `[0,1]x[0,1]` relative coordinate on the shape's
    /// bounding box where the elbow arrow tip should dock. Common values:
    /// top=[0.5,0], bottom=[0.5,1], left=[0,0.5], right=[1,0.5]. Ignored on
    /// non-elbow arrows — use `focus` + `gap` there instead.
    #[serde(skip_serializing_if = "Option::is_none", rename = "fixedPoint")]
    pub fixed_point: Option<[f64; 2]>,
    /// Pass-through for any other binding fields (e.g. future Excalidraw
    /// additions). Keeps the binding forward-compatible.
    #[serde(flatten)]
    pub extra: std::collections::BTreeMap<String, serde_json::Value>,
}

/// Reverse binding on a container (rectangle / ellipse / diamond): lists the
/// arrows whose `startBinding` / `endBinding` reference this shape. Required
/// for arrows to follow the shape when it's dragged. `apply_draw` auto-
/// maintains this array on every draw call, so AI callers may omit it — but
/// when AI sets it explicitly it's preserved and merged.
#[derive(Debug, Serialize, Deserialize, JsonSchema, Clone)]
#[schemars(inline)]
pub struct SketchBoundElementRef {
    /// Id of the bound arrow element.
    pub id: String,
    /// Element type of the bound element. Almost always `"arrow"`.
    #[serde(rename = "type")]
    pub kind: String,
}

/// A single Excalidraw element OR one of the three Grove pseudo-elements.
///
/// Discriminated by `type`:
/// - **Real drawn types**: `rectangle`, `ellipse`, `diamond`, `arrow`, `line`,
///   `text`, `freedraw`. Must have a unique `id`.
/// - **`cameraUpdate`**: viewport hint (not drawn). Set `x/y/width/height`
///   (4:3 sizes only — 400x300, 600x450, 800x600, 1200x900, 1600x1200). No `id`.
/// - **`delete`**: remove base elements by id. Use the `ids` field with a
///   comma-separated string (e.g. `"r1,a2,t3"`). No `id` of its own.
/// - **`restoreCheckpoint`**: must be the FIRST element when used. Set `id`
///   to a checkpoint_id returned by a previous draw to continue from that state.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct SketchElement {
    /// Element type (see struct-level docs for valid values).
    #[serde(rename = "type")]
    pub kind: String,

    /// Unique element id within this sketch. Required for drawn elements and
    /// for `restoreCheckpoint`. Omit on `delete` and `cameraUpdate`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,

    /// For `delete`: comma-separated list of element ids to remove
    /// (e.g. "rect1,arrow2"). Bound-text children are removed automatically.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ids: Option<String>,

    /// Scene x of top-left (or of cameraUpdate's visible area).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    /// Scene y of top-left.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    /// Element width (or cameraUpdate area width).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    /// Element height (or cameraUpdate area height).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,

    /// For arrow/line: array of [dx, dy] points offset from (x, y).
    /// Example straight arrow: `points: [[0,0],[200,0]]`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub points: Option<Vec<[f64; 2]>>,

    /// For standalone `text` elements: the displayed string.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,

    /// For standalone `text` elements: font size in px.
    #[serde(skip_serializing_if = "Option::is_none", rename = "fontSize")]
    pub font_size: Option<f64>,

    /// For standalone `text` elements: 5 hand-drawn (default), 6 clean
    /// sans-serif, 3 monospace.
    #[serde(skip_serializing_if = "Option::is_none", rename = "fontFamily")]
    pub font_family: Option<u8>,

    /// For shapes: attach auto-centered text instead of a separate `text`
    /// element. PREFERRED for labeled boxes/arrows — saves tokens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<SketchElementLabel>,

    /// Rounded corners on rectangles. Usually `{"type": 3}`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roundness: Option<SketchElementRoundness>,

    /// Hex stroke color (default `#1e1e1e`).
    #[serde(skip_serializing_if = "Option::is_none", rename = "strokeColor")]
    pub stroke_color: Option<String>,
    /// Hex fill color (default `transparent`).
    #[serde(skip_serializing_if = "Option::is_none", rename = "backgroundColor")]
    pub background_color: Option<String>,
    /// `"solid"` for filled shapes (default `solid` but only shows if backgroundColor is set).
    #[serde(skip_serializing_if = "Option::is_none", rename = "fillStyle")]
    pub fill_style: Option<String>,
    /// Stroke width in px (default 2).
    #[serde(skip_serializing_if = "Option::is_none", rename = "strokeWidth")]
    pub stroke_width: Option<f64>,
    /// `"solid"` | `"dashed"` | `"dotted"` (default `solid`).
    #[serde(skip_serializing_if = "Option::is_none", rename = "strokeStyle")]
    pub stroke_style: Option<String>,
    /// Opacity 0–100 (default 100). Use 30–50 for subtle background zones.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    /// Hand-drawn noise amount 0–2 (default 1).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roughness: Option<f64>,

    /// For arrows: `null` | `"arrow"` | `"bar"` | `"dot"` | `"triangle"`.
    #[serde(skip_serializing_if = "Option::is_none", rename = "endArrowhead")]
    pub end_arrowhead: Option<String>,
    /// Same values as `endArrowhead`.
    #[serde(skip_serializing_if = "Option::is_none", rename = "startArrowhead")]
    pub start_arrowhead: Option<String>,
    /// Bind arrow tail to a shape.
    #[serde(skip_serializing_if = "Option::is_none", rename = "startBinding")]
    pub start_binding: Option<SketchElementBinding>,
    /// Bind arrow head to a shape.
    #[serde(skip_serializing_if = "Option::is_none", rename = "endBinding")]
    pub end_binding: Option<SketchElementBinding>,

    /// For bound-text (internal): the container shape's id. Usually set
    /// automatically when you use the `label` field on a shape.
    #[serde(skip_serializing_if = "Option::is_none", rename = "containerId")]
    pub container_id: Option<String>,

    /// Reverse index of arrows bound to this shape. You do NOT need to set
    /// this — `apply_draw` auto-fills it from every arrow's
    /// `startBinding` / `endBinding`. Provided for callers who want to set
    /// it explicitly; the auto-fill is additive so hand-set entries are
    /// preserved.
    #[serde(skip_serializing_if = "Option::is_none", rename = "boundElements")]
    pub bound_elements: Option<Vec<SketchBoundElementRef>>,

    /// For arrows: `true` routes the arrow as orthogonal elbow segments.
    /// Required when using `fixedPoint` bindings. Default `false` (straight
    /// arrows use `focus` + `gap` bindings).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elbowed: Option<bool>,

    /// Catch-all for any additional Excalidraw fields (seed, strokeDasharray,
    /// angle, etc.). Pass-through without validation.
    #[serde(flatten)]
    pub extra: std::collections::BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SketchDrawParams {
    /// Sketch reference — either a name (auto-created if missing) or a `sketch-<uuid>` id.
    pub sketch: String,
    /// Ordered array of Excalidraw elements plus Grove pseudo-elements.
    /// Array order = z-order (first = back, last = front).
    /// Emit `cameraUpdate` BEFORE the shapes it frames; emit `restoreCheckpoint`
    /// (if used) as the first item. Call `grove_sketch_read_me` for drawing conventions.
    pub elements: Vec<SketchElement>,
}

// ============================================================================
// Tool Response Types
// ============================================================================

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct StatusResult {
    /// Whether running inside a Grove task
    pub in_grove_task: bool,
    /// Task ID (slug)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// Human-readable task name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_name: Option<String>,
    /// Current branch
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Target branch for merge
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// Project name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct CompleteTaskResult {
    /// Whether the operation succeeded
    pub success: bool,
    /// Error type if failed
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Commit hash if committed
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_hash: Option<String>,
    /// List of conflict files if rebase conflict
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflicts: Option<Vec<String>>,
    /// Human-readable message
    pub message: String,
}

// --- Review JSON response types ---

#[derive(Debug, Serialize)]
struct ReviewReplyEntry {
    reply_id: u32,
    content: String,
    agent: String,
    model: String,
    role: String,
}

#[derive(Debug, Serialize)]
struct ReviewCommentEntry {
    comment_id: u32,
    #[serde(rename = "type")]
    comment_type: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    side: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_line: Option<u32>,
    content: String,
    agent: String,
    model: String,
    role: String,
    replies: Vec<ReviewReplyEntry>,
}

#[derive(Debug, Serialize)]
struct ReviewGroupEntry {
    project_id: String,
    project_name: String,
    /// "current" for this task's own review, "linked" for a linked project
    scope: &'static str,
    /// Root directory that file_path values in this group are relative to
    path: String,
    open_count: usize,
    resolved_count: usize,
    outdated_count: usize,
    comments: Vec<ReviewCommentEntry>,
}

#[derive(Debug, Serialize)]
struct ReadReviewResult {
    reviews: Vec<ReviewGroupEntry>,
}

#[derive(Debug, Serialize)]
struct CreatedCommentEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    comment_id: u32,
    #[serde(rename = "type")]
    comment_type: String,
    location: String,
}

#[derive(Debug, Serialize)]
struct AddCommentResult {
    created: Vec<CreatedCommentEntry>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    errors: Vec<String>,
}

#[derive(Debug, Serialize)]
struct ReplyResultEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    comment_id: u32,
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// Whether the comment was resolved by this reply
    #[serde(skip_serializing_if = "Option::is_none")]
    resolved: Option<bool>,
    /// Error message if resolve was requested but failed (e.g., permission denied)
    #[serde(skip_serializing_if = "Option::is_none")]
    resolve_error: Option<String>,
}

#[derive(Debug, Serialize)]
struct ReplyReviewResult {
    replies: Vec<ReplyResultEntry>,
}

// ============================================================================
// Session identity resolution (ACP auto-detection)
// ============================================================================

/// Normalize raw agent name from session.json to a display-friendly name.
///
/// Tokenizes the raw input on whitespace + `- _ . / @` and looks up each
/// token against the registry catalog (cached doc + synthetic Trae/TraeX).
/// The longest matching agent id wins so multi-word ids like
/// `github-copilot-cli` beat the shorter `copilot`. Returns the matched
/// `RegistryAgent.name` on hit, or the raw input verbatim on miss.
///
/// Reads `agent_registry::get()` which loads the cached doc from disk
/// — cheap, no network. Synthetic Trae/TraeX entries are always present
/// so token=`trae` / `traex` resolve correctly even before the user has
/// the binary on PATH.
fn normalize_agent_name(raw: &str) -> String {
    let lower = raw.to_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| {
            c.is_whitespace() || c == '-' || c == '_' || c == '.' || c == '/' || c == '@'
        })
        .filter(|s| !s.is_empty())
        .collect();
    if tokens.is_empty() {
        return raw.to_string();
    }

    let registry = crate::storage::agent_registry::get();

    // Find the agent whose id has the most tokens fully contained in the
    // input. Ties broken by longest id (so `github-copilot-cli` beats
    // `copilot` when the input contains both). An agent id is considered
    // a match if every hyphen-separated piece of its id appears in the
    // input token list.
    let mut best: Option<(&crate::storage::agent_registry::RegistryAgent, usize)> = None;
    for agent in &registry.agents {
        let id_lower = agent.id.to_lowercase();
        let id_pieces: Vec<&str> = id_lower.split('-').filter(|s| !s.is_empty()).collect();
        if id_pieces.is_empty() {
            continue;
        }
        let all_present = id_pieces.iter().all(|p| tokens.contains(p));
        if !all_present {
            continue;
        }
        let score = id_pieces.len();
        if best.map(|(_, s)| score > s).unwrap_or(true) {
            best = Some((agent, score));
        }
    }
    if let Some((agent, _)) = best {
        return agent.name.clone();
    }

    raw.to_string()
}

/// The Registry name of the Agent the chat was opened with, ahead of the name the
/// Agent gives itself: TraeX's replies were signed "Trae".
fn chat_agent_name(project_key: &str, task_id: &str, chat_id: &str) -> Option<String> {
    let chat = crate::storage::tasks::get_chat_session(project_key, task_id, chat_id)
        .ok()
        .flatten()?;
    let base = match crate::storage::custom_agent::get(&chat.agent) {
        Ok(Some(persona)) => persona.base_agent,
        _ => chat.agent,
    };
    let id = crate::storage::installed_agents::canonicalize_agent_id(&base);
    crate::storage::agent_registry::get()
        .agents
        .into_iter()
        .find(|agent| agent.id == id)
        .map(|agent| agent.name)
}

/// Tries to resolve agent identity from session.json (ACP mode).
/// Falls back to params if env vars are missing or session.json not found.
/// Returns (agent, model, role).
fn resolve_agent_identity(
    params_agent: Option<&str>,
    params_role: Option<&str>,
) -> (String, String, String) {
    // Try ACP session auto-detection via env vars + session.json
    let project_key = env::var("GROVE_PROJECT_KEY").ok();
    let task_id = env::var("GROVE_TASK_ID").ok();
    let chat_id = env::var("GROVE_CHAT_ID").ok();

    if let (Some(pk), Some(tid), Some(cid)) = (project_key, task_id, chat_id) {
        if let Some(meta) = crate::acp::read_session_metadata(&pk, &tid, &cid) {
            let agent = chat_agent_name(&pk, &tid, &cid)
                .unwrap_or_else(|| normalize_agent_name(&meta.agent_name));
            let model = meta
                .current_model_id
                .clone()
                .and_then(|id| {
                    meta.available_models
                        .iter()
                        .find(|(m_id, _)| m_id == &id)
                        .map(|(_, name)| name.clone())
                        .or(Some(id))
                })
                .unwrap_or_default();
            let role = params_role.unwrap_or("").to_string();
            return (agent, model, role);
        }
    }

    // Fallback: use params or defaults
    let agent = params_agent.unwrap_or("Claude Code").to_string();
    let model = String::new();
    let role = params_role.unwrap_or("").to_string();
    (agent, model, role)
}

// ============================================================================
// Tool Implementations
// ============================================================================

#[tool_router]
impl GroveMcpServer {
    /// Check if running inside a Grove task and get task context
    #[tool(
        annotations(read_only_hint = true),
        name = "status",
        description = "Return the authoritative current Grove task context, including task id and name, project name, branch, and target branch. Use it when task identity or branch context needs to be verified."
    )]
    async fn grove_status(&self) -> Result<CallToolResult, McpError> {
        let result = match get_task_context() {
            Some((task_id, _project_path)) => StatusResult {
                in_grove_task: true,
                task_id: Some(task_id),
                task_name: env::var("GROVE_TASK_NAME").ok(),
                branch: env::var("GROVE_BRANCH").ok(),
                target: env::var("GROVE_TARGET").ok(),
                project: env::var("GROVE_PROJECT_NAME").ok(),
            },
            None => StatusResult {
                in_grove_task: false,
                task_id: None,
                task_name: None,
                branch: None,
                target: None,
                project: None,
            },
        };

        let json = serde_json::to_string_pretty(&result)
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;
        Ok(CallToolResult::success(vec![ContentBlock::text(json)]))
    }

    #[tool(
        name = "create_routine",
        description = "Schedule a prompt to be delivered later in this Task. One-time by default (run_once_at, unix seconds), or recurring with schedule_cron (5-field cron, machine local time), optionally bounded by starts_at / ends_at. target `self` (default) delivers it back to this chat as a new message once its turn is free; `new_chat` starts a new chat in this Task with your Agent on each run. Use it to come back to something later (check CI, follow up after a wait) instead of sleeping or polling. Get the current time with `date +%s`."
    )]
    async fn grove_create_routine(
        &self,
        params: Parameters<crate::automation::task_routines::TaskRoutineInput>,
    ) -> Result<CallToolResult, McpError> {
        let input = params.0;
        blocking_json_result(move || {
            let caller = routine_caller()?;
            let routine = crate::automation::task_routines::create(&caller, input)
                .map_err(|e| mcp_err(&e.to_string()))?;
            Ok(crate::automation::task_routines::describe(
                &caller, &routine,
            ))
        })
        .await
    }

    #[tool(
        annotations(read_only_hint = true),
        name = "list_routines",
        description = "List the Routines that deliver into this Task, including ones the user set up. `target` is self (this chat), new_chat, or chat:<id> for another chat in this Task."
    )]
    async fn grove_list_routines(&self) -> Result<CallToolResult, McpError> {
        blocking_json_result(move || {
            let caller = routine_caller()?;
            let routines = crate::automation::task_routines::list(&caller)
                .map_err(|e| mcp_err(&e.to_string()))?;
            Ok(json!({
                "routines": routines
                    .iter()
                    .map(|r| crate::automation::task_routines::describe(&caller, r))
                    .collect::<Vec<_>>()
            }))
        })
        .await
    }

    #[tool(
        name = "update_routine",
        description = "Change a Routine of this Task. Pass only what changes; everything else stays as it is. Set enabled to turn it on or off. Pass null for run_once_at, starts_at or ends_at to clear it. target `self` points it at this chat."
    )]
    async fn grove_update_routine(
        &self,
        params: Parameters<RoutineUpdateParams>,
    ) -> Result<CallToolResult, McpError> {
        let p = params.0;
        blocking_json_result(move || {
            let caller = routine_caller()?;
            let routine = crate::automation::task_routines::update(&caller, &p.id, p.patch)
                .map_err(|e| mcp_err(&e.to_string()))?;
            Ok(crate::automation::task_routines::describe(
                &caller, &routine,
            ))
        })
        .await
    }

    #[tool(
        name = "delete_routine",
        description = "Delete a Routine of this Task."
    )]
    async fn grove_delete_routine(
        &self,
        params: Parameters<RoutineIdParams>,
    ) -> Result<CallToolResult, McpError> {
        let id = params.0.id;
        blocking_json_result(move || {
            let caller = routine_caller()?;
            crate::automation::task_routines::delete(&caller, &id)
                .map_err(|e| mcp_err(&e.to_string()))?;
            Ok(json!({ "deleted": true }))
        })
        .await
    }

    /// Create a new skill entry in a local package, then author it with your own tools
    #[tool(
        name = "skill_create",
        description = "Create a new skill in a local (writable) package, then author its content YOURSELF. Upserts the package: reused if it already exists as a local package, created if new (fails if the name is a read-only git package). Grove only writes a SKILL.md scaffold (name + description front-matter) and returns the absolute skill directory path. After calling this, use YOUR OWN file tools (Write/Edit) to fill in the SKILL.md body and add any sub-files (scripts/, references/, assets/) under that directory — Grove does not need to be told when you're done. The skill then appears in Grove's Explore tab; the user installs/associates it manually."
    )]
    async fn grove_skill_create(
        &self,
        params: Parameters<SkillCreateParams>,
    ) -> Result<CallToolResult, McpError> {
        let p = params.0;
        blocking_json_result(move || {
            let created =
                crate::operations::skills::create_local_skill(&p.package, &p.name, &p.description)
                    .map_err(|e| mcp_err(&e.to_string()))?;
            serde_json::to_value(&created)
                .map_err(|e| McpError::internal_error(e.to_string(), None))
        })
        .await
    }

    /// List skill packages and their skills, flagging which are writable
    #[tool(
        annotations(read_only_hint = true),
        name = "skill_list",
        description = "List all skill packages and the skills inside each. Every package is flagged `writable`: true for local packages you can create/edit/delete skills in, false for read-only git packages. Call this before creating a skill to see what already exists, to pick a package, or to locate a skill to edit."
    )]
    async fn grove_skill_list(&self) -> Result<CallToolResult, McpError> {
        blocking_json(|| {
            let packages = crate::operations::skills::list_packages();
            serde_json::json!({ "packages": packages })
        })
        .await
    }

    /// Register a project by local path (idempotent)
    #[tool(
        name = "add_project_by_path",
        description = "Register a Git project by its local filesystem path. Idempotent — safe to call repeatedly."
    )]
    async fn grove_add_project_by_path(
        &self,
        params: Parameters<AddProjectByPathParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let path = params.0.path;
        blocking_json(move || add_project_by_path_json(&path)).await
    }

    /// List all registered projects
    #[tool(
        annotations(read_only_hint = true),
        name = "list_projects",
        description = "List registered projects. Use `query` to fuzzy-filter by path."
    )]
    async fn grove_list_projects(
        &self,
        params: Parameters<ListProjectsParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let query = params.0.query;
        blocking_json(move || list_projects_json(query.as_deref())).await
    }

    /// Create a task/worktree under a project (does NOT start tmux/zellij session)
    #[tool(
        name = "create_task",
        description = "Create an isolated subtask under a project. Tasks run in parallel without interfering with each other."
    )]
    async fn grove_create_task(
        &self,
        params: Parameters<CreateTaskParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let p = params.0;
        blocking_json(move || create_task_json(&p)).await
    }

    /// List active tasks under a project
    #[tool(
        annotations(read_only_hint = true),
        name = "list_tasks",
        description = "List active tasks under a project. Use `query` to fuzzy-filter by name or branch."
    )]
    async fn grove_list_tasks(
        &self,
        params: Parameters<ListTasksParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let project_id = params.0.project_id;
        let query = params.0.query;
        blocking_json(move || list_tasks_json(&project_id, query.as_deref())).await
    }

    /// Write or update notes for a task (management tool for orchestrator agents)
    #[tool(
        name = "edit_note",
        description = "Write or update notes for a task. Used to set task spec, context, and instructions before the task agent starts working."
    )]
    async fn grove_edit_note(
        &self,
        params: Parameters<EditNoteParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let p = params.0;
        blocking_json(move || edit_note_json(&p)).await
    }

    /// List available agents
    #[tool(
        annotations(read_only_hint = true),
        name = "list_agents",
        description = "List available agents that can be used to start chat sessions. Returns built-in and custom agents with their capabilities."
    )]
    async fn grove_list_agents(&self) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        blocking_json(list_agents_json).await
    }

    /// Start a new chat session for a task
    #[tool(
        name = "start_chat",
        description = "Create and start a chat session for a task. Spawns the agent process. Returns chat_id, name, and agent. After calling this, use grove_chat_status to wait for the agent to be ready and get available modes/models."
    )]
    async fn grove_start_chat(
        &self,
        params: Parameters<StartChatParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let p = params.0;
        start_chat_impl(p).await
    }

    /// Send a prompt, respond to permission, or cancel a chat turn
    #[tool(
        name = "send_prompt",
        description = "Interact with a chat session. Three mutually exclusive actions: (1) `text` — send a prompt (optionally set mode_id/model_id, or both thought_level_config_id + thought_level_value_id for reasoning-effort). (2) `permission_option_id` — respond to a pending permission request. (3) `cancel: true` — cancel the current turn. Returns immediately. IMPORTANT: Always call grove_chat_status first to check the session state and available modes/models/thought_levels before sending."
    )]
    async fn grove_send_prompt(
        &self,
        params: Parameters<SendPromptParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let p = params.0;
        send_prompt_impl(p).await
    }

    /// Query chat status (auto-connects the session if not running)
    #[tool(
        annotations(read_only_hint = true),
        name = "chat_status",
        description = "Get the current state of a chat session. Auto-connects the agent if not already running. Returns: state (idle/busy/permission_needed), available_modes, available_models, available_thought_levels (+ current_thought_level_id / thought_level_config_id when the agent exposes one), turn_count, last_message, plan, and permission details. Always call this before grove_send_prompt to know the session state and available selectors."
    )]
    async fn grove_chat_status(
        &self,
        params: Parameters<ChatStatusParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let p = params.0;
        chat_status_impl(p).await
    }

    /// List chats for a task
    #[tool(
        annotations(read_only_hint = true),
        name = "list_chats",
        description = "List all chat sessions under a task. Returns id, title, agent, creation time and history_path for each chat. A chat with `readonly` set cannot be resumed or sent to; read its history_path (a JSONL file) instead."
    )]
    async fn grove_list_chats(
        &self,
        params: Parameters<ListChatsParams>,
    ) -> Result<CallToolResult, McpError> {
        ensure_not_in_grove_task()?;
        let p = params.0;
        list_chats_impl(p).await
    }

    /// How designs are stored, laid out and checked.
    #[tool(
        annotations(read_only_hint = true),
        name = "design_read_me",
        description = "Return the Grove design reference: where HTML design pages and the Project's design system live, the `design.json` board format, how to lay pages out, and how to check your work. Call this ONCE before you create or change a UI design, mockup, prototype or design system in this Studio task. Designs are plain files you write with your own file tools."
    )]
    async fn grove_design_read_me(&self) -> Result<CallToolResult, McpError> {
        let (key, task_id) = resolve_current_task()?;
        let status = tokio::task::spawn_blocking(move || design_status_text(&key, &task_id))
            .await
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;
        Ok(CallToolResult::success(vec![ContentBlock::text(format!(
            "{DESIGN_READ_ME}\n{status}"
        ))]))
    }

    /// Look at designs in the current Studio task.
    #[tool(
        annotations(read_only_hint = true),
        name = "design_read",
        description = "Look at the designs in the current Studio task. With no arguments: list the designs and their pages. With `design`: the board layout (each page's position and size, labels, overlapping artboards). With `design` and `page`: the page as Grove's Design panel rendered it (an image, when the user has the panel open), a check of the page (overflow, clipped or overlapping text, broken images, script errors) and its open comments. Call it after writing or changing a page."
    )]
    async fn grove_design_read(
        &self,
        params: Parameters<DesignReadParams>,
    ) -> Result<CallToolResult, McpError> {
        let p = params.0;
        let (key, task_id) = resolve_current_task()?;
        let (text, image) = match (p.design, p.page) {
            (Some(design), Some(page)) => read_design_page(key, task_id, design, page).await?,
            (None, Some(page)) => {
                // A page alone is enough when one design has a page of that name.
                let (project, task) = (key.clone(), task_id.clone());
                let list = tokio::task::spawn_blocking(move || {
                    crate::storage::designs::list_designs(&project, &task)
                })
                .await
                .map_err(|e| McpError::internal_error(e.to_string(), None))?
                .map_err(|e| mcp_err(&e.to_string()))?;
                let mut holders = list
                    .iter()
                    .filter(|design| design.pages.iter().any(|entry| entry.file == page));
                let design = match (holders.next(), holders.next()) {
                    (Some(only), None) => only.slug.clone(),
                    (None, _) => return Err(mcp_err(&format!("no design has a page '{page}'"))),
                    _ => {
                        return Err(mcp_err(&format!(
                            "more than one design has a page '{page}'; give `design` too"
                        )))
                    }
                };
                read_design_page(key, task_id, design, page).await?
            }
            (design, None) => {
                let text = tokio::task::spawn_blocking(move || {
                    read_design_board(&key, &task_id, design.as_deref())
                })
                .await
                .map_err(|e| McpError::internal_error(e.to_string(), None))??;
                (text, None)
            }
        };
        let mut content = Vec::new();
        if let Some(png) = image {
            use base64::Engine;
            content.push(ContentBlock::image(
                base64::engine::general_purpose::STANDARD.encode(&png),
                "image/png",
            ));
        }
        content.push(ContentBlock::text(text));
        Ok(CallToolResult::success(content))
    }

    /// Return the Grove sketch element-format reference (cheat sheet).
    #[tool(
        annotations(read_only_hint = true),
        name = "sketch_read_me",
        description = "Return the Grove sketch drawing reference: Excalidraw element format, color palette, Grove pseudo-elements (restoreCheckpoint / delete / cameraUpdate), camera sizing rules, and worked examples. Call this ONCE before your first `grove_sketch_draw` in a conversation. Do not call it repeatedly — the content does not change."
    )]
    async fn grove_sketch_read_me(&self) -> Result<CallToolResult, McpError> {
        let mut body = String::with_capacity(SKETCH_READ_ME.len() + 512);
        body.push_str(SKETCH_READ_ME);
        body.push_str(&render_library_listing());
        Ok(CallToolResult::success(vec![ContentBlock::text(body)]))
    }

    /// List Excalidraw sketches in the current Studio task.
    #[tool(
        annotations(read_only_hint = true),
        name = "sketch_list",
        description = "List sketches in the current Studio task. Returns [{id, name, created_at, updated_at}]. No arguments — task is taken from GROVE_* env. Call this before `grove_sketch_read` to find sketches by name."
    )]
    async fn grove_sketch_list(
        &self,
        _params: Parameters<SketchListParams>,
    ) -> Result<CallToolResult, McpError> {
        blocking_json_result(move || {
            let (key, task_id) = resolve_current_task()?;
            let index = crate::storage::sketches::load_index(&key, &task_id)
                .map_err(|e| mcp_err(&e.to_string()))?;
            Ok(json!({ "sketches": index.sketches }))
        })
        .await
    }

    /// Read a sketch summary (and optionally the full scene) from the current task.
    #[tool(
        annotations(read_only_hint = true),
        name = "sketch_read",
        description = "Read a sketch in the current Studio task. Returns a rendered image (if the web client has uploaded a fresh thumbnail), a summary (element count, type breakdown, content bounds), and a FRESH checkpoint_id you can pass back via `restoreCheckpoint` in grove_sketch_draw. Set detail_full=true to also include the full Excalidraw scene JSON (costs more tokens)."
    )]
    async fn grove_sketch_read(
        &self,
        params: Parameters<SketchReadParams>,
    ) -> Result<CallToolResult, McpError> {
        let p = params.0;
        let (key, task_id) = resolve_current_task()?;
        let (text, thumb) =
            tokio::task::spawn_blocking(move || -> Result<(String, Option<Vec<u8>>), McpError> {
                read_sketch_to_text(&key, &task_id, &p.sketch, p.detail_full)
            })
            .await
            .map_err(|e| McpError::internal_error(e.to_string(), None))??;

        let mut content = Vec::new();
        if let Some(png) = thumb {
            use base64::Engine;
            let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
            content.push(ContentBlock::image(b64, "image/png"));
        }
        content.push(ContentBlock::text(text));
        Ok(CallToolResult::success(content))
    }

    /// Draw / modify a sketch in the current Studio task.
    #[tool(
        name = "sketch_draw",
        description = "Draw or modify a sketch in the current Studio task. `sketch` is the sketch name (auto-created if no sketch with that name exists). `elements` is an ordered array of Excalidraw elements plus Grove pseudo-elements (`restoreCheckpoint` first to continue from a prior state, `delete` to remove elements, `cameraUpdate` for viewport hints). Returns a new checkpoint_id; save it and pass it back via `restoreCheckpoint` on the next call to append incrementally. Call `grove_sketch_read_me` once for the format reference, and `grove_sketch_read` before editing an existing sketch."
    )]
    async fn grove_sketch_draw(
        &self,
        params: Parameters<SketchDrawParams>,
    ) -> Result<CallToolResult, McpError> {
        let p = params.0;
        let (key, task_id) = resolve_current_task()?;

        // Re-serialize the typed elements into serde_json::Value so the
        // storage layer doesn't depend on MCP-specific types.
        let elements: Vec<serde_json::Value> = p
            .elements
            .into_iter()
            .map(serde_json::to_value)
            .collect::<Result<_, _>>()
            .map_err(|e| {
                mcp_err(&format!(
                    "failed to serialize element for storage layer: {e}"
                ))
            })?;

        let sketch_name = p.sketch;
        let (meta, outcome, is_new_sketch) = tokio::task::spawn_blocking({
            let key = key.clone();
            let task_id = task_id.clone();
            move || -> Result<_, McpError> {
                use crate::storage::sketches;
                let existed = sketches::resolve_sketch_ref(&key, &task_id, &sketch_name)
                    .map_err(|e| mcp_err(&e.to_string()))?
                    .is_some();
                let meta = sketches::get_or_create_by_name(&key, &task_id, &sketch_name)
                    .map_err(|e| mcp_err(&e.to_string()))?;
                let outcome = sketches::apply_draw(&key, &task_id, &meta.id, &elements)
                    .map_err(|e| mcp_err(&e.to_string()))?;
                Ok((meta, outcome, !existed))
            }
        })
        .await
        .map_err(|e| McpError::internal_error(e.to_string(), None))??;

        if is_new_sketch {
            broadcast_index_changed(&key, &task_id);
        }
        broadcast_scene_updated(&key, &task_id, &meta.id, outcome.scene.clone());

        let mut body = String::new();
        if is_new_sketch {
            body.push_str(&format!(
                "Created new sketch \"{}\" (id: {}).\n",
                meta.name, meta.id
            ));
        } else {
            body.push_str(&format!(
                "Updated sketch \"{}\" (id: {}).\n",
                meta.name, meta.id
            ));
        }
        body.push_str(&format!(
            "- Elements added: {}\n- Elements deleted: {}\n- Total elements: {}\n- New checkpoint: {}\n",
            outcome.elements_added,
            outcome.elements_deleted,
            outcome.element_count,
            outcome.checkpoint_id,
        ));
        for w in &outcome.warnings {
            body.push_str(&format!("⚠ {w}\n"));
        }
        body.push_str(&format!(
            "\nTo continue editing this sketch, start your next `grove_sketch_draw` call's `elements` array with:\n  {{\"type\":\"restoreCheckpoint\",\"id\":\"{}\"}}\n",
            outcome.checkpoint_id
        ));

        let thumb = tokio::task::spawn_blocking({
            let key = key.clone();
            let task_id = task_id.clone();
            let sketch_id = meta.id.clone();
            move || crate::storage::sketches::load_thumbnail_if_fresh(&key, &task_id, &sketch_id)
        })
        .await
        .ok()
        .and_then(|r| r.ok())
        .flatten();

        let mut note = String::new();
        if thumb.is_none() {
            note.push_str(
                "\n(No rendered image attached — the thumbnail is either missing or older than the current scene. Open the sketch tab in the UI to refresh it.)\n",
            );
        }

        let structured = json!({
            "sketch_id": meta.id,
            "sketch_name": meta.name,
            "checkpoint_id": outcome.checkpoint_id,
            "element_count": outcome.element_count,
            "elements_added": outcome.elements_added,
            "elements_deleted": outcome.elements_deleted,
            "warnings": outcome.warnings,
            "created_new_sketch": is_new_sketch,
            "image_attached": thumb.is_some(),
        });
        body.push_str(&note);
        body.push_str("\n---\n");
        body.push_str(&serde_json::to_string_pretty(&structured).unwrap_or_default());

        let mut content = Vec::new();
        if let Some(png) = thumb {
            use base64::Engine;
            let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
            content.push(ContentBlock::image(b64, "image/png"));
        }
        content.push(ContentBlock::text(body));
        Ok(CallToolResult::success(content))
    }

    /// Read user-written notes for the current task
    #[tool(
        annotations(read_only_hint = true),
        name = "read_notes",
        description = "Read user-written notes for the current Grove task. Notes contain important context, requirements, and instructions set by the user."
    )]
    async fn grove_read_notes(&self) -> Result<CallToolResult, McpError> {
        let (task_id, project_path) = get_task_context()
            .ok_or_else(|| McpError::invalid_request("Not in a Grove task", None))?;

        let project_key = workspace::project_hash(&project_path);

        match notes::load_notes(&project_key, &task_id) {
            Ok(content) if content.is_empty() => {
                Ok(CallToolResult::success(vec![ContentBlock::text(
                    "No notes yet.",
                )]))
            }
            Ok(content) => Ok(CallToolResult::success(vec![ContentBlock::text(content)])),
            Err(e) => Err(McpError::internal_error(
                format!("Failed to read notes: {}", e),
                None,
            )),
        }
    }

    /// Read review comments for the current task
    #[tool(
        annotations(read_only_hint = true),
        name = "read_review",
        description = "Read code review comments for the current Grove task and its linked projects. Returns review groups, one per project, each with a project_id, its root path, and comments with IDs, locations (relative to that path), content, and status (open/resolved/outdated). Use grove_reply_review to respond to comments; pass the group's project_id for comments in linked projects."
    )]
    async fn grove_read_review(
        &self,
        params: Parameters<ReadReviewParams>,
    ) -> Result<CallToolResult, McpError> {
        let (task_id, project_path) = get_task_context()
            .ok_or_else(|| McpError::invalid_request("Not in a Grove task", None))?;

        let project_key = workspace::project_hash(&project_path);

        let current = current_review_scope(&project_key, &task_id);
        let linked = linked_review_scopes(&project_key, &task_id);
        // A Studio task has no Review surface of its own; only list it when
        // something was written there anyway.
        let include_current = !is_studio_project(&project_key);

        let mut groups = Vec::new();
        let mut has_any_comment = false;
        for scope in std::iter::once(&current).chain(linked.iter()) {
            let data =
                comments::load_comments(&scope.project_key, &scope.task_id).map_err(|e| {
                    McpError::internal_error(
                        format!("Failed to read comments for {}: {}", scope.project_name, e),
                        None,
                    )
                })?;
            if scope.is_current && !include_current && data.is_empty() {
                continue;
            }
            has_any_comment |= !data.is_empty();
            groups.push(build_review_group(scope, data, &params.0));
        }

        // Linked groups are listed even when empty so the agent learns their
        // project_id values for grove_add_comment.
        if linked.is_empty() && !has_any_comment {
            return Ok(CallToolResult::success(vec![ContentBlock::text(
                "No code review comments yet.",
            )]));
        }

        let result = ReadReviewResult { reviews: groups };
        let json = serde_json::to_string_pretty(&result)
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;
        Ok(CallToolResult::success(vec![ContentBlock::text(json)]))
    }

    /// Reply to review comments (supports batch)
    #[tool(
        name = "reply_review",
        description = "Reply to one or more code review comments. Supports batch replies to reduce tool calls. Call grove_read_review first to get comment IDs. You can also mark comments as resolved by setting resolve=true — only the original comment creator (matched by agent_name + role) is allowed to resolve."
    )]
    async fn grove_reply_review(
        &self,
        params: Parameters<ReplyReviewParams>,
    ) -> Result<CallToolResult, McpError> {
        let (task_id, project_path) = get_task_context()
            .ok_or_else(|| McpError::invalid_request("Not in a Grove task", None))?;

        let project_key = workspace::project_hash(&project_path);
        validate_task_exists(&project_key, &task_id)?;

        if params.0.replies.is_empty() {
            return Err(McpError::invalid_params(
                "replies array cannot be empty",
                None,
            ));
        }

        // Resolve agent/model/role (ACP auto-detect or params fallback)
        let (agent, model, role) =
            resolve_agent_identity(params.0.agent_name.as_deref(), params.0.role.as_deref());

        let mut reply_results: Vec<ReplyResultEntry> = Vec::new();
        // The Tasks whose comments this changed, told to the server at the end.
        let mut touched: HashSet<(String, String)> = HashSet::new();

        for reply in &params.0.replies {
            let scope =
                match resolve_review_scope(&project_key, &task_id, reply.project_id.as_deref()) {
                    Ok(scope) => scope,
                    Err(e) => {
                        reply_results.push(ReplyResultEntry {
                            project_id: reply.project_id.clone(),
                            comment_id: reply.comment_id,
                            success: false,
                            error: Some(e),
                            resolved: None,
                            resolve_error: None,
                        });
                        continue;
                    }
                };
            let (project_key, task_id) = (scope.project_key.as_str(), scope.task_id.as_str());
            match comments::reply_comment(
                project_key,
                task_id,
                reply.comment_id,
                &reply.message,
                &agent,
                &model,
                &role,
            ) {
                Ok(true) => {
                    // Handle resolve if requested
                    let (resolved, resolve_error) = if reply.resolve == Some(true) {
                        // Load comment to check creator permission
                        match comments::load_comments(project_key, task_id) {
                            Ok(data) => {
                                match data.comments.iter().find(|c| c.id == reply.comment_id) {
                                    Some(comment) if comment.agent == agent && comment.role == role => {
                                        match comments::update_comment_status(
                                            project_key,
                                            task_id,
                                            reply.comment_id,
                                            comments::CommentStatus::Resolved,
                                        ) {
                                            Ok(true) => (Some(true), None),
                                            Ok(false) => (Some(false), Some("comment not found during resolve".to_string())),
                                            Err(e) => (Some(false), Some(e.to_string())),
                                        }
                                    }
                                    Some(comment) => {
                                        (Some(false), Some(format!(
                                            "permission denied: only the creator ({}) can resolve this comment",
                                            comments::build_author(&comment.agent, &comment.role)
                                        )))
                                    }
                                    None => (Some(false), Some("comment not found during resolve".to_string())),
                                }
                            }
                            Err(e) => (Some(false), Some(e.to_string())),
                        }
                    } else {
                        (None, None)
                    };

                    touched.insert((project_key.to_string(), task_id.to_string()));
                    reply_results.push(ReplyResultEntry {
                        project_id: scope.result_project_id(),
                        comment_id: reply.comment_id,
                        success: true,
                        error: None,
                        resolved,
                        resolve_error,
                    });
                }
                Ok(false) => {
                    reply_results.push(ReplyResultEntry {
                        project_id: scope.result_project_id(),
                        comment_id: reply.comment_id,
                        success: false,
                        error: Some("comment not found".to_string()),
                        resolved: None,
                        resolve_error: None,
                    });
                }
                Err(e) => {
                    reply_results.push(ReplyResultEntry {
                        project_id: scope.result_project_id(),
                        comment_id: reply.comment_id,
                        success: false,
                        error: Some(e.to_string()),
                        resolved: None,
                        resolve_error: None,
                    });
                }
            }
        }

        for (project_key, task_id) in &touched {
            crate::cli::hooks::report_comments_changed(project_key, task_id);
        }
        let all_failed = reply_results.iter().all(|r| !r.success);
        let result = ReplyReviewResult {
            replies: reply_results,
        };

        let json = serde_json::to_string_pretty(&result)
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;

        if all_failed {
            return Err(McpError::invalid_params(json, None));
        }

        Ok(CallToolResult::success(vec![ContentBlock::text(json)]))
    }

    /// Add review comments. Supports three levels: inline (code lines), file (entire file),
    /// project (overall). Use for code review, questions, improvements, or visualizing plans.
    #[tool(
        name = "add_comment",
        description = "Create review comments. Three levels: 'inline' (specific lines), 'file' (entire file), 'project' (overall feedback). Use for code review, raising questions, suggesting improvements, or visualizing implementation plans by marking key points. Pass array with one item to create single comment, multiple items for batch. To comment on a linked project, set the item's project_id (listed by grove_read_review) and give file_path relative to that project's root."
    )]
    async fn grove_add_comment(
        &self,
        params: Parameters<AddCommentParams>,
    ) -> Result<CallToolResult, McpError> {
        let (task_id, project_path) = get_task_context()
            .ok_or_else(|| McpError::invalid_request("Not in a Grove task", None))?;

        let project_key = workspace::project_hash(&project_path);
        validate_task_exists(&project_key, &task_id)?;
        let is_studio = is_studio_project(&project_key);

        // Resolve agent/model/role (ACP auto-detect or params fallback)
        let (agent, model, role) =
            resolve_agent_identity(params.0.agent_name.as_deref(), params.0.role.as_deref());

        let mut created = Vec::new();
        let mut errors = Vec::new();
        let mut touched: HashSet<(String, String)> = HashSet::new();

        // Process each comment
        for (idx, item) in params.0.comments.iter().enumerate() {
            let scope = match resolve_review_scope(
                &project_key,
                &task_id,
                item.project_id.as_deref(),
            ) {
                // A Studio task has no Review panel of its own: a comment
                // written there would be invisible, so require a target.
                Ok(scope) if scope.is_current && is_studio => {
                    let linked = linked_review_scopes(&project_key, &task_id);
                    errors.push(format!(
                        "Comment #{}: this Studio task has no Code Review of its own; set project_id to a linked project. {}",
                        idx + 1,
                        describe_linked_scopes(&linked)
                    ));
                    continue;
                }
                Ok(scope) => scope,
                Err(e) => {
                    errors.push(format!("Comment #{}: {}", idx + 1, e));
                    continue;
                }
            };
            let (project_key, task_id, worktree) = (
                scope.project_key.as_str(),
                scope.task_id.as_str(),
                scope.worktree.as_str(),
            );
            // Parse comment type
            let comment_type = match item.comment_type.as_deref() {
                Some("file") => comments::CommentType::File,
                Some("project") => comments::CommentType::Project,
                _ => comments::CommentType::Inline,
            };

            // Prepare parameters and create comment based on type
            let result: Result<comments::Comment, String> = match comment_type {
                comments::CommentType::Inline => {
                    match (item.file_path.as_ref(), item.start_line) {
                        (Some(file_path), Some(start)) => {
                            let end = item.end_line.unwrap_or(start);

                            // Calculate anchor text
                            let anchor = if !worktree.is_empty() {
                                git::read_file(worktree, file_path)
                                    .ok()
                                    .and_then(|c| comments::extract_lines(&c, start, end))
                            } else {
                                None
                            };

                            comments::add_comment(
                                project_key,
                                task_id,
                                comment_type,
                                Some(file_path.clone()),
                                Some("ADD".to_string()),
                                Some(start),
                                Some(end),
                                &item.content,
                                &agent,
                                &model,
                                &role,
                                anchor,
                            )
                            .map_err(|e| e.to_string())
                        }
                        (None, _) => Err("file_path required for inline comments".to_string()),
                        (_, None) => Err("start_line required for inline comments".to_string()),
                    }
                }
                comments::CommentType::File => match item.file_path.as_ref() {
                    Some(file_path) => comments::add_comment(
                        project_key,
                        task_id,
                        comment_type,
                        Some(file_path.clone()),
                        None,
                        None,
                        None,
                        &item.content,
                        &agent,
                        &model,
                        &role,
                        None,
                    )
                    .map_err(|e| e.to_string()),
                    None => Err("file_path required for file comments".to_string()),
                },
                comments::CommentType::Project => comments::add_comment(
                    project_key,
                    task_id,
                    comment_type,
                    None,
                    None,
                    None,
                    None,
                    &item.content,
                    &agent,
                    &model,
                    &role,
                    None,
                )
                .map_err(|e| e.to_string()),
            };

            match result {
                Ok(comment) => {
                    let type_str = match comment.comment_type {
                        comments::CommentType::Inline => "inline",
                        comments::CommentType::File => "file",
                        comments::CommentType::Project => "project",
                    };
                    let location = match comment.comment_type {
                        comments::CommentType::Inline => {
                            let fp = comment.file_path.as_deref().unwrap_or("");
                            let sl = comment.start_line.unwrap_or(0);
                            let el = comment.end_line.unwrap_or(0);
                            format!("{}:{}-{}", fp, sl, el)
                        }
                        comments::CommentType::File => {
                            format!("File: {}", comment.file_path.as_deref().unwrap_or(""))
                        }
                        comments::CommentType::Project => "Project-level".to_string(),
                    };
                    touched.insert((project_key.to_string(), task_id.to_string()));
                    created.push(CreatedCommentEntry {
                        project_id: scope.result_project_id(),
                        comment_id: comment.id,
                        comment_type: type_str.to_string(),
                        location,
                    });
                }
                Err(e) => {
                    errors.push(format!("Comment #{}: {}", idx + 1, e));
                }
            }
        }

        for (project_key, task_id) in &touched {
            crate::cli::hooks::report_comments_changed(project_key, task_id);
        }
        let result = AddCommentResult { created, errors };

        let json = serde_json::to_string_pretty(&result)
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;

        if result.created.is_empty() && !result.errors.is_empty() {
            return Err(McpError::invalid_params(json, None));
        }

        Ok(CallToolResult::success(vec![ContentBlock::text(json)]))
    }

    /// Complete the current task: commit, sync (rebase), and merge
    #[tool(
        name = "complete_task",
        description = "Complete the current Grove task in one operation. This will: (1) commit all changes with your message, (2) sync with target branch via rebase, (3) merge into target branch. If rebase conflicts occur, resolve them and call this tool again. IMPORTANT: ONLY call this tool when the user explicitly requests task completion. NEVER call it automatically or proactively."
    )]
    async fn grove_complete_task(
        &self,
        params: Parameters<CompleteTaskParams>,
    ) -> Result<CallToolResult, McpError> {
        let (task_id, project_path) = get_task_context()
            .ok_or_else(|| McpError::invalid_request("Not in a Grove task", None))?;

        // Local Task: only commit is allowed, no sync/merge
        if task_id == tasks::LOCAL_TASK_ID {
            return Err(McpError::invalid_request(
                "grove_complete_task is not available for Local tasks. Local tasks cannot be synced or merged. Use git commit directly instead.",
                None,
            ));
        }

        // Get environment variables
        let worktree_path = env::var("GROVE_WORKTREE")
            .map_err(|_| McpError::internal_error("GROVE_WORKTREE not set", None))?;
        let target_branch = env::var("GROVE_TARGET")
            .map_err(|_| McpError::internal_error("GROVE_TARGET not set", None))?;
        let branch = env::var("GROVE_BRANCH")
            .map_err(|_| McpError::internal_error("GROVE_BRANCH not set", None))?;

        // Step 1: Check for uncommitted changes and commit if any
        let has_changes = git::has_uncommitted_changes(&worktree_path).map_err(|e| {
            McpError::internal_error(format!("Failed to check changes: {}", e), None)
        })?;

        let commit_hash = if has_changes {
            // git add -A
            if let Err(e) = std::process::Command::new("git")
                .current_dir(&worktree_path)
                .args(["add", "-A"])
                .output()
            {
                return Err(McpError::internal_error(
                    format!("git add failed: {}", e),
                    None,
                ));
            }

            // git commit
            if let Err(e) = git::commit(&worktree_path, &params.0.commit_message) {
                return Ok(CallToolResult::success(vec![ContentBlock::text(
                    serde_json::to_string_pretty(&CompleteTaskResult {
                        success: false,
                        error: Some("commit_failed".to_string()),
                        commit_hash: None,
                        conflicts: None,
                        message: format!("Commit failed: {}", e),
                    })
                    .unwrap(),
                )]));
            }

            Some(git::get_head_short(&worktree_path).unwrap_or_else(|_| "unknown".to_string()))
        } else {
            None
        };

        // Step 2: Fetch and rebase
        let origin_target = format!("origin/{}", target_branch);
        if let Err(e) = git::fetch_origin(&worktree_path, &target_branch) {
            // Fetch failure is not fatal, continue with local target
            eprintln!("Warning: fetch failed: {}", e);
        }

        if let Err(_e) = git::rebase(&worktree_path, &origin_target) {
            // Rebase failed - check for conflicts
            let conflicts = git::get_conflict_files(&worktree_path).unwrap_or_default();

            if !conflicts.is_empty() {
                // Abort rebase and return conflict info
                let _ = git::abort_rebase(&worktree_path);

                return Ok(CallToolResult::success(vec![ContentBlock::text(
                    serde_json::to_string_pretty(&CompleteTaskResult {
                        success: false,
                        error: Some("rebase_conflict".to_string()),
                        commit_hash,
                        conflicts: Some(conflicts),
                        message: "Rebase conflict detected. Please resolve conflicts and call grove_complete_task again.".to_string(),
                    }).unwrap()
                )]));
            }
        }

        // Step 3: Merge into target branch (in main repo)
        // First checkout target branch in main repo
        if let Err(e) = git::checkout(&project_path, &target_branch) {
            return Ok(CallToolResult::success(vec![ContentBlock::text(
                serde_json::to_string_pretty(&CompleteTaskResult {
                    success: false,
                    error: Some("checkout_failed".to_string()),
                    commit_hash,
                    conflicts: None,
                    message: format!("Failed to checkout target branch: {}", e),
                })
                .unwrap(),
            )]));
        }

        // Load notes for merge commit message (non-fatal)
        let project_key = workspace::project_hash(&project_path);
        let notes_content = notes::load_notes(&project_key, &task_id)
            .ok()
            .filter(|s| !s.trim().is_empty());

        // Merge with --no-ff
        let merge_title = format!("Merge branch '{}' into {}", branch, target_branch);
        let merge_message = git::build_commit_message(&merge_title, notes_content.as_deref());
        if let Err(e) = git::merge_no_ff(&project_path, &branch, &merge_message) {
            // Reset merge state
            let _ = git::reset_merge(&project_path);
            // Checkout back to original branch (best effort)
            let _ = git::checkout(&project_path, &branch);

            return Ok(CallToolResult::success(vec![ContentBlock::text(
                serde_json::to_string_pretty(&CompleteTaskResult {
                    success: false,
                    error: Some("merge_failed".to_string()),
                    commit_hash,
                    conflicts: None,
                    message: format!("Merge failed: {}", e),
                })
                .unwrap(),
            )]));
        }

        // Build success result
        let result = CompleteTaskResult {
            success: true,
            error: None,
            commit_hash,
            conflicts: None,
            message: "Task completed successfully. Branch merged into target.".to_string(),
        };

        let json = serde_json::to_string_pretty(&result)
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;

        Ok(CallToolResult::success(vec![ContentBlock::text(json)]))
    }
}

// ============================================================================
// Helper Functions
// ============================================================================

fn ok_json(value: serde_json::Value) -> Result<CallToolResult, McpError> {
    let json = serde_json::to_string_pretty(&value)
        .map_err(|e| McpError::internal_error(e.to_string(), None))?;
    Ok(CallToolResult::success(vec![ContentBlock::text(json)]))
}

async fn blocking_json(
    f: impl FnOnce() -> serde_json::Value + Send + 'static,
) -> Result<CallToolResult, McpError> {
    let value = tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| McpError::internal_error(e.to_string(), None))?;
    ok_json(value)
}

/// Variant of `blocking_json` whose closure returns `Result<Value, McpError>`.
/// Used by tools that need the `?` operator for concise error propagation.
async fn blocking_json_result(
    f: impl FnOnce() -> Result<serde_json::Value, McpError> + Send + 'static,
) -> Result<CallToolResult, McpError> {
    let value = tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| McpError::internal_error(e.to_string(), None))??;
    ok_json(value)
}

fn mcp_err(msg: &str) -> McpError {
    McpError::invalid_request(msg.to_string(), None)
}

/// Resolve the current Studio task from `GROVE_*` env vars.
/// Returns `(project_key, task_id)` or a Not-in-task error.
fn resolve_current_task() -> Result<(String, String), McpError> {
    let (task_id, project_path) = get_task_context()
        .ok_or_else(|| mcp_err("Not inside a Grove task: GROVE_TASK_ID / GROVE_PROJECT not set"))?;
    let project_key = workspace::project_hash(&project_path);
    Ok((project_key, task_id))
}

/// The calling chat for the Routine tools: this Task and this chat only.
fn routine_caller() -> Result<crate::automation::task_routines::Caller, McpError> {
    let (project, task_id) = resolve_current_task()?;
    let project = env::var("GROVE_PROJECT_KEY")
        .ok()
        .filter(|k| !k.is_empty())
        .unwrap_or(project);
    let chat_id = env::var("GROVE_CHAT_ID")
        .ok()
        .filter(|c| !c.is_empty())
        .ok_or_else(|| mcp_err("Routines are only available in a Grove chat"))?;
    Ok(crate::automation::task_routines::Caller {
        project,
        task_id,
        chat_id,
    })
}

fn broadcast_index_changed(project: &str, task_id: &str) {
    // In-process broadcast only — the daemon reaches grove-web via its own
    // WebSocket; MCP writes in a separate OS process, so grove-web discovers
    // MCP-authored changes through polling while the chat is busy (see
    // useSketchSync in grove-web).
    use crate::api::handlers::tasks::sketch_events::{broadcast_sketch_event, SketchEvent};
    broadcast_sketch_event(SketchEvent::IndexChanged {
        project: project.to_string(),
        task_id: task_id.to_string(),
    });
}

fn broadcast_scene_updated(
    project: &str,
    task_id: &str,
    sketch_id: &str,
    scene: serde_json::Value,
) {
    // In-process broadcast only — same caveat as `broadcast_index_changed`.
    // MCP runs in a separate OS process from the web daemon, so this event
    // NEVER reaches grove-web's WebSocket subscribers. We still emit it so
    // that if MCP is ever linked into the daemon process (or both run under
    // the same binary), cross-sketch notifications work without extra code.
    // Today the real delivery path is grove-web's 2 s polling loop + the
    // on-idle refresh (see `useSketchSync`). Do not add cross-process
    // signalling here; use a file-watch or queue instead.
    use crate::api::handlers::tasks::sketch_events::{
        broadcast_sketch_event, SketchEvent, SketchEventSource,
    };
    broadcast_sketch_event(SketchEvent::SketchUpdated {
        project: project.to_string(),
        task_id: task_id.to_string(),
        sketch_id: sketch_id.to_string(),
        source: SketchEventSource::Agent,
        scene,
    });
}

fn error_json(error: &str, message: impl Into<String>) -> serde_json::Value {
    json!({
        "success": false,
        "error": error,
        "message": message.into(),
    })
}

/// Render the "Available library items" section appended to
/// `grove_sketch_read_me`. Text-only by design — AI references items by id,
/// names provide semantic hints, no visual preview is given (matches the
/// `.excalidrawlib` format which has no preview field).
///
/// Format per item: `- id=<uuid>  name="<name>"  size=<w>x<h>`. Width/height
/// derive from the element bounding box so AI can plan layout. Items missing
/// a `name` are still listed (caller decides whether to use them) but flagged
/// as `<unnamed>`.
fn render_library_listing() -> String {
    let file = match crate::storage::libraries::load() {
        Ok(f) => f,
        Err(e) => {
            return format!(
                "\n\n## Available library items\n\n(library could not be loaded: {e}; treat as empty)\n"
            );
        }
    };
    if file.library_items.is_empty() {
        return "\n\n## Available library items\n\nNone installed. Fall back to drawing labeled basic shapes.\n".to_string();
    }
    // Only items with a real name are exposed to the agent: an item without
    // a name cannot be chosen by semantic intent, so listing "<unnamed>"
    // entries would just be noise (and inviting blind id-picking would
    // produce arbitrary visual output). Unnamed items still install fine
    // for human use in the canvas; they're just invisible here.
    let named: Vec<_> = file
        .library_items
        .iter()
        .filter(|it| it.name.as_deref().is_some_and(|n| !n.trim().is_empty()))
        .collect();
    let unnamed_count = file.library_items.len() - named.len();
    if named.is_empty() {
        return format!(
            "\n\n## Available library items\n\nNone of the {} installed item(s) have names, so none can be referenced by semantic intent. Fall back to drawing labeled basic shapes.\n",
            file.library_items.len()
        );
    }
    let mut out = String::from("\n\n## Available library items\n\nPrefer these over hand-drawn shapes when a name matches your semantic intent. Reference via `{\"type\":\"libraryItem\",\"id\":\"<id>\",\"x\":...,\"y\":...}`.\n\n");
    for item in &named {
        let (w, h) = library_item_bbox(item);
        let raw = item.name.as_deref().unwrap_or("");
        let name = sanitize_library_name(raw);
        out.push_str(&format!(
            "- id={}  name=\"{}\"  size={}x{}\n",
            item.id,
            name,
            w.round() as i64,
            h.round() as i64,
        ));
    }
    if unnamed_count > 0 {
        out.push_str(&format!(
            "\n_({unnamed_count} additional item(s) are installed but unnamed and not listed here.)_\n"
        ));
    }
    out
}

/// Defangs a library item `name` before it is concatenated into the agent
/// prompt. Library items can be installed from arbitrary `.excalidrawlib`
/// URLs via the `#addLibrary=` callback flow, so a hostile name could try
/// prompt-injection (newlines that look like fresh instructions, very long
/// runs that pad the context, control chars). Strip newlines/control bytes,
/// escape embedded quotes, and cap length.
fn sanitize_library_name(raw: &str) -> String {
    // Cap is in BYTES (not codepoints), intentionally — its purpose is to
    // bound prompt size, and prompt budgets are byte-denominated. We check
    // BEFORE each push so the cap never overshoots: any character whose
    // UTF-8 encoding (or escaped form, for `"`) would push us past
    // `MAX_NAME_LEN` truncates here. Always produces valid UTF-8.
    const MAX_NAME_LEN: usize = 500;
    let mut out = String::with_capacity(raw.len().min(MAX_NAME_LEN));
    for ch in raw.chars() {
        let next_bytes = if ch == '"' {
            2
        } else if ch.is_control() {
            1
        } else {
            ch.len_utf8()
        };
        if out.len() + next_bytes > MAX_NAME_LEN {
            out.push('…');
            break;
        }
        if ch == '"' {
            out.push_str("\\\"");
        } else if ch.is_control() {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

/// Bounding box (w, h) over the item's elements, used both for the README
/// listing and for client-side layout planning. Falls back to (0, 0) when the
/// item has no positioned elements.
fn library_item_bbox(item: &crate::storage::libraries::LibraryItem) -> (f64, f64) {
    // Use the un-rotated AABB so this stays consistent with
    // `libraries::expand`, which anchors at `bbox_min` of the raw element
    // (x, y) without applying `angle`. Reporting a rotated AABB here while
    // expanding from the un-rotated min was producing size/placement
    // mismatches: the AI would reserve canvas space sized to the rotated
    // bbox but the actual instantiation occupied the un-rotated extent.
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for el in &item.elements {
        let x = el.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let y = el.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let w = el.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let h = el.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0);
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + w);
        max_y = max_y.max(y + h);
    }
    if min_x.is_finite() && max_x > min_x {
        (max_x - min_x, max_y - min_y)
    } else {
        (0.0, 0.0)
    }
}

/// Build the text body for `grove_sketch_read` (summary + fresh checkpoint +
/// optional full scene JSON) plus an optional PNG thumbnail. Also writes a fresh
/// checkpoint so the caller receives an id they can use with `restoreCheckpoint`
/// in a follow-up draw.
fn read_sketch_to_text(
    project: &str,
    task_id: &str,
    reference: &str,
    detail_full: bool,
) -> Result<(String, Option<Vec<u8>>), McpError> {
    use crate::storage::sketches;
    let meta_opt = sketches::resolve_sketch_ref(project, task_id, reference)
        .map_err(|e| mcp_err(&e.to_string()))?;
    let meta = match meta_opt {
        Some(m) => m,
        None => {
            let index =
                sketches::load_index(project, task_id).map_err(|e| mcp_err(&e.to_string()))?;
            let list_str = if index.sketches.is_empty() {
                "  (no sketches exist yet in this task)".to_string()
            } else {
                index
                    .sketches
                    .iter()
                    .map(|m| {
                        format!(
                            "  - name: \"{}\" | id: {} | updated: {}",
                            m.name, m.id, m.updated_at
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            return Err(mcp_err(&format!(
                "Sketch \"{reference}\" not found in this task.\n\nAvailable sketches:\n{list_str}\n\nUse grove_sketch_draw with a new name to create a new sketch, or pick one of the names above."
            )));
        }
    };

    let scene = sketches::load_scene_value(project, task_id, &meta.id)
        .map_err(|e| mcp_err(&e.to_string()))?;
    let empty_vec: Vec<serde_json::Value> = Vec::new();
    let elements = scene
        .get("elements")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty_vec);
    let element_count = elements.len();

    let mut type_counts: std::collections::BTreeMap<String, usize> = Default::default();
    for el in elements.iter() {
        if let Some(t) = el.get("type").and_then(|v| v.as_str()) {
            *type_counts.entry(t.to_string()).or_insert(0) += 1;
        }
    }

    let mut viewport_hint: Option<(f64, f64, f64, f64)> = None;
    if !elements.is_empty() {
        let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
        let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        for el in elements.iter() {
            let x = el.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let y = el.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let w = el.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let h = el.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0);
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x + w);
            max_y = max_y.max(y + h);
        }
        if min_x.is_finite() && max_x > min_x {
            viewport_hint = Some((min_x, min_y, max_x - min_x, max_y - min_y));
        }
    }

    let cp_id = crate::storage::sketch_checkpoints::generate_id();
    crate::storage::sketch_checkpoints::save(project, task_id, &meta.id, &cp_id, &scene)
        .map_err(|e| mcp_err(&e.to_string()))?;

    let mut body = format!(
        "Sketch \"{}\" (id: {})\n- Elements: {}\n",
        meta.name, meta.id, element_count
    );
    if !type_counts.is_empty() {
        let parts: Vec<String> = type_counts
            .iter()
            .map(|(k, v)| format!("{k}: {v}"))
            .collect();
        body.push_str(&format!("- By type: {}\n", parts.join(", ")));
    }
    body.push_str(&format!("- Last updated: {}\n", meta.updated_at));
    if let Some((x, y, w, h)) = viewport_hint {
        body.push_str(&format!(
            "- Content bounds: x={:.0} y={:.0} w={:.0} h={:.0}\n",
            x, y, w, h
        ));
    }
    body.push_str(&format!("- Current checkpoint: {cp_id}\n"));
    body.push_str(&format!(
        "\nTo modify this sketch, call grove_sketch_draw with:\n  [{{\"type\":\"restoreCheckpoint\",\"id\":\"{cp_id}\"}}, ...your new elements]\n"
    ));

    let comments: Vec<_> = crate::api::handlers::tasks::sketch_comments(project, task_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|comment| comment.is_open() && comment.sketch() == meta.id)
        .collect();
    if !comments.is_empty() {
        body.push_str("\nOpen comments (answer with grove_reply_review once dealt with):\n");
        for comment in comments {
            body.push_str(&comment.describe());
        }
    }

    if detail_full {
        body.push_str("\n--- Full Excalidraw scene JSON ---\n");
        body.push_str(&serde_json::to_string_pretty(&scene).unwrap_or_default());
    } else {
        body.push_str("\n(Pass detail_full=true to also receive the complete scene JSON.)\n");
    }

    let thumb = crate::storage::sketches::load_thumbnail_if_fresh(project, task_id, &meta.id)
        .ok()
        .flatten();
    if thumb.is_none() {
        body.push_str(
            "\n(No rendered image attached — the thumbnail is either missing or older than the current scene. Open the sketch tab in the UI to refresh it, or read the scene JSON with detail_full=true.)\n",
        );
    }

    Ok((body, thumb))
}

/// The live part of `grove_design_read_me`: what this task has right now.
fn design_status_text(project: &str, task_id: &str) -> String {
    use crate::storage::designs;
    let mut out = String::from("## This task right now\n\n");
    if let Err(error) = designs::ensure_root(project, task_id) {
        out.push_str(&format!("`design/` could not be prepared: {error}\n"));
        return out;
    }
    let list = designs::list_designs(project, task_id).unwrap_or_default();
    match list.iter().find(|design| design.is_system) {
        Some(system) => out.push_str(&format!(
            "- Design system: present at `design/system/` ({}{} specimen page(s)). Read `DESIGN.md` and the CSS before designing.\n",
            if system.has_guide { "DESIGN.md, " } else { "no DESIGN.md, " },
            system.pages.len(),
        )),
        None => out.push_str(
            "- Design system: none yet (`design/system/` is empty). Recommend creating one to the user before designing pages.\n",
        ),
    }
    let own: Vec<_> = list.iter().filter(|design| !design.is_system).collect();
    if own.is_empty() {
        out.push_str("- Designs: none yet.\n");
    } else {
        for design in own {
            out.push_str(&format!(
                "- Design `{}` (\"{}\"): {} page(s).\n",
                design.slug,
                design.name,
                design.pages.len()
            ));
        }
    }
    out
}

/// `grove_design_read` without a page: the list of designs, or one board.
fn read_design_board(
    project: &str,
    task_id: &str,
    design: Option<&str>,
) -> Result<String, McpError> {
    use crate::storage::designs;
    let list = designs::list_designs(project, task_id).map_err(|e| mcp_err(&e.to_string()))?;
    let Some(slug) = design else {
        if list.is_empty() {
            return Ok("No designs in this task yet, and the Project has no design system. Call grove_design_read_me before creating one.".to_string());
        }
        let mut out = String::new();
        for design in &list {
            out.push_str(&format!(
                "{} `{}` — \"{}\", {} page(s): {}\n",
                if design.is_system {
                    "Design system"
                } else {
                    "Design"
                },
                design.slug,
                design.name,
                design.pages.len(),
                design
                    .pages
                    .iter()
                    .map(|page| page.file.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
            ));
        }
        out.push_str("\nCall grove_design_read with `design` for a board's layout, or with `design` and `page` to look at a page.\n");
        return Ok(out);
    };
    let Some(design) = list.iter().find(|design| design.slug == slug) else {
        let names: Vec<_> = list.iter().map(|design| design.slug.as_str()).collect();
        return Err(mcp_err(&format!(
            "Design \"{slug}\" not found. Designs in this task: {}",
            if names.is_empty() {
                "(none)".to_string()
            } else {
                names.join(", ")
            }
        )));
    };
    let mut out = format!(
        "Design `{}` — \"{}\"\n\nPages (x, y, width × height on the board):\n",
        design.slug, design.name
    );
    for page in &design.pages {
        out.push_str(&format!(
            "- {} \"{}\": x {}, y {}, {} × {}{}{}\n",
            page.file,
            page.title,
            page.x,
            page.y,
            page.width,
            page.board_height(),
            match page.rendered_height {
                None if page.placed => " (not rendered yet; height is the declared one)",
                _ => "",
            },
            if page.placed {
                ""
            } else {
                " — not in design.json, placed by Grove"
            },
        ));
    }
    if !design.labels.is_empty() {
        out.push_str("\nLabels:\n");
        for label in &design.labels {
            out.push_str(&format!(
                "- \"{}\" ({}): x {}, y {}\n",
                label.text, label.size, label.x, label.y
            ));
        }
    }
    if !design.marks.is_empty() {
        out.push_str("\nThe user's marks on the board (theirs: read them, never change them):\n");
        for mark in &design.marks {
            let number = |key: &str| {
                mark.get(key)
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0)
                    .round()
            };
            let kind = mark
                .get("kind")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("mark");
            let text = mark
                .get("text")
                .and_then(serde_json::Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .map(|text| format!(": \"{}\"", text.trim()))
                .unwrap_or_default();
            out.push_str(&format!(
                "- {kind} at x {}, y {}, {} × {}{text}\n",
                number("x"),
                number("y"),
                number("width"),
                number("height"),
            ));
        }
    }
    if design.warnings.is_empty() {
        out.push_str("\nNo layout problems found.\n");
    } else {
        out.push_str("\nProblems:\n");
        for warning in &design.warnings {
            out.push_str(&format!("- {warning}\n"));
        }
    }
    let open = crate::api::handlers::tasks::designs::design_comments(project, task_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|comment| comment.is_open() && comment.design() == slug)
        .count();
    if open > 0 {
        out.push_str(&format!(
            "\n{open} open comment(s) on this design's pages; read a page to see them.\n"
        ));
    }
    Ok(out)
}

/// How long `grove_design_read` waits for the panel to render a changed page.
const DESIGN_RENDER_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
/// The panel says it is open every few seconds; older than this, nobody is looking.
const DESIGN_VIEWER_WINDOW: std::time::Duration = std::time::Duration::from_secs(20);

/// `grove_design_read` for one page: the stored render when it is current,
/// the page check, and the open comments.
async fn read_design_page(
    project: String,
    task_id: String,
    slug: String,
    file: String,
) -> Result<(String, Option<Vec<u8>>), McpError> {
    use crate::storage::designs;
    let started = std::time::Instant::now();
    loop {
        let (project_key, task, design_slug, page_file) =
            (project.clone(), task_id.clone(), slug.clone(), file.clone());
        let looked = tokio::task::spawn_blocking(move || -> Result<_, McpError> {
            let design = designs::get_design(&project_key, &task, &design_slug)
                .map_err(|e| mcp_err(&e.to_string()))?
                .ok_or_else(|| mcp_err(&format!("Design \"{design_slug}\" not found. Call grove_design_read with no arguments to list designs.")))?;
            let page = design
                .pages
                .iter()
                .find(|page| page.file == page_file)
                .cloned()
                .ok_or_else(|| {
                    mcp_err(&format!(
                        "Page \"{page_file}\" not found in design \"{design_slug}\". Pages: {}",
                        design.pages.iter().map(|page| page.file.as_str()).collect::<Vec<_>>().join(", ")
                    ))
                })?;
            let capture = designs::load_capture(&project_key, &task, &design_slug, &page_file)
                .ok()
                .flatten()
                .filter(|capture| capture.version == page.version);
            let watched = designs::viewer_recent(&project_key, &task, DESIGN_VIEWER_WINDOW);
            Ok((page, capture, watched))
        })
        .await
        .map_err(|e| McpError::internal_error(e.to_string(), None))??;
        let (page, capture, watched) = looked;
        if capture.is_none() && watched && started.elapsed() < DESIGN_RENDER_WAIT {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            continue;
        }

        let mut out = format!(
            "Page {} \"{}\" in design `{}` — viewport {} × {}\n",
            page.file, page.title, slug, page.width, page.height
        );
        let image = match capture {
            Some(capture) => {
                out.push_str(&design_report_text(&capture.report));
                if capture.png.is_none() {
                    out.push_str(
                        "\n(No image: the page was checked but could not be drawn as a picture.)\n",
                    );
                }
                capture.png
            }
            None if watched => {
                out.push_str("\nNo current render: the Design panel is open but has not finished rendering this version of the page. Read again in a moment.\n");
                None
            }
            None => {
                out.push_str("\nNo render available: nobody has the Design panel open for this task, so Grove has not rendered this version of the page. Review the HTML yourself and tell the user you could not look at the result.\n");
                None
            }
        };
        let comments: Vec<_> =
            crate::api::handlers::tasks::designs::design_comments(&project, &task_id)
                .unwrap_or_default()
                .into_iter()
                .filter(|comment| {
                    comment.is_open() && comment.design() == slug && comment.page() == file
                })
                .collect();
        if !comments.is_empty() {
            out.push_str("\nOpen comments (answer with grove_reply_review once dealt with):\n");
            for comment in comments {
                out.push_str(&comment.describe());
            }
        }
        return Ok((out, image));
    }
}

/// The page check the panel stored, as text.
fn design_report_text(report: &serde_json::Value) -> String {
    let mut out = String::new();
    if let Some(height) = report.get("height").and_then(|v| v.as_f64()) {
        out.push_str(&format!("Rendered height: {height}px\n"));
    }
    let issues: Vec<&serde_json::Value> = report
        .get("issues")
        .and_then(|v| v.as_array())
        .map(|list| list.iter().collect())
        .unwrap_or_default();
    if issues.is_empty() {
        out.push_str("\nPage check: no problems found.\n");
    } else {
        out.push_str("\nPage check:\n");
        for issue in issues {
            let message = issue.get("message").and_then(|v| v.as_str()).unwrap_or("");
            match issue.get("selector").and_then(|v| v.as_str()) {
                Some(selector) if !selector.is_empty() => {
                    out.push_str(&format!("- {message} ({selector})\n"))
                }
                _ => out.push_str(&format!("- {message}\n")),
            }
        }
    }
    out
}

fn ensure_not_in_grove_task() -> Result<(), McpError> {
    if get_task_context().is_some() {
        return Err(McpError::invalid_request(
            "This tool is only available outside a Grove task",
            None,
        ));
    }
    Ok(())
}

/// Validate that the project is registered and the task exists in storage.
/// Catches misconfigured GROVE_PROJECT / GROVE_TASK_ID env vars before
/// any data is written to disk.
fn validate_task_exists(project_key: &str, task_id: &str) -> Result<(), McpError> {
    match workspace::load_project_by_hash(project_key) {
        Ok(Some(_)) => {}
        Ok(None) => {
            return Err(McpError::invalid_request(
                "Project not found. GROVE_PROJECT may be misconfigured.",
                None,
            ));
        }
        Err(e) => {
            return Err(McpError::internal_error(
                format!("Failed to verify project: {}", e),
                None,
            ));
        }
    }

    match tasks::get_task(project_key, task_id) {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(McpError::invalid_request(
            "Task not found. GROVE_TASK_ID may be misconfigured.",
            None,
        )),
        Err(e) => Err(McpError::internal_error(
            format!("Failed to verify task: {}", e),
            None,
        )),
    }
}

fn add_project_by_path_json(path: &str) -> serde_json::Value {
    let p = std::path::Path::new(path);
    if !p.exists() {
        return error_json("invalid_path", "Path does not exist");
    }

    if !git::is_git_repo(path) {
        return error_json("not_git_repo", "Path is not a Git repository");
    }

    let repo_path = match git::repo_root(path) {
        Ok(v) => v,
        Err(e) => return error_json("not_git_repo", format!("Failed to resolve repo root: {e}")),
    };

    let project_name = std::path::Path::new(&repo_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string();

    let project_id = workspace::project_hash(&repo_path);
    match workspace::is_project_registered(&repo_path) {
        Ok(true) => {
            return json!({
                "success": true,
                "project_id": project_id,
                "path": repo_path,
            })
        }
        Ok(false) => {}
        Err(e) => return error_json("internal_error", format!("Failed to check project: {e}")),
    }

    if let Err(e) = workspace::add_project(&project_name, &repo_path) {
        return error_json("internal_error", format!("Failed to add project: {e}"));
    }

    json!({
        "success": true,
        "project_id": project_id,
        "path": repo_path,
    })
}

/// Fuzzy match: checks if `query` matches `haystack` with flexible matching.
///
/// Strategy (all case-insensitive):
///
/// 1. Split query into whitespace-separated tokens
/// 2. Each token must match via at least one of:
///   - Substring match (e.g., "auth" in "authentication")
///   - Word-prefix match — split haystack on separators and check if any
///     word starts with the token (e.g., "lg" matches "login")
///   - Initials match — token characters match the first letters of
///     consecutive words (e.g., "al" matches "auth-login")
fn fuzzy_matches(haystack: &str, query: &str) -> bool {
    let h = haystack.to_lowercase();
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return true;
    }

    // Split haystack into "words" on common separators
    let words: Vec<&str> = h
        .split(['/', '-', '_', '.', ' '])
        .filter(|w| !w.is_empty())
        .collect();

    q.split_whitespace().all(|token| {
        // (a) Substring match
        if h.contains(token) {
            return true;
        }
        // (b) Any word starts with token
        if words.iter().any(|w| w.starts_with(token)) {
            return true;
        }
        // (c) Initials match: each char of token matches the start of a consecutive word
        if token.len() >= 2 && token.len() <= words.len() {
            let token_chars: Vec<char> = token.chars().collect();
            // Sliding window over words
            'outer: for start in 0..=words.len() - token_chars.len() {
                for (i, &tc) in token_chars.iter().enumerate() {
                    if !words[start + i].starts_with(tc) {
                        continue 'outer;
                    }
                }
                return true;
            }
        }
        false
    })
}

fn list_projects_json(query: Option<&str>) -> serde_json::Value {
    match workspace::load_projects() {
        Ok(projects) => {
            let items: Vec<serde_json::Value> = projects
                .into_iter()
                .filter(|p| match query {
                    Some(q) => fuzzy_matches(&p.path, q) || fuzzy_matches(&p.name, q),
                    None => true,
                })
                .map(|p| {
                    json!({
                        "project_id": workspace::project_hash(&p.path),
                        "path": p.path,
                    })
                })
                .collect();
            json!({
                "success": true,
                "projects": items,
            })
        }
        Err(e) => error_json("internal_error", format!("Failed to load projects: {e}")),
    }
}

fn load_project_by_id(project_id: &str) -> Result<Option<workspace::RegisteredProject>, String> {
    let Some(p) = workspace::load_project_by_hash(project_id).map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    // Studio projects use virtual `studio://<name>` paths that are not on disk;
    // check the resolved studio directory instead.
    let exists = match p.project_type {
        workspace::ProjectType::Studio => workspace::studio_project_dir(&p.path).exists(),
        _ => std::path::Path::new(&p.path).exists(),
    };
    if exists {
        Ok(Some(p))
    } else {
        Ok(None)
    }
}

fn create_task_json(params: &CreateTaskParams) -> serde_json::Value {
    let project = match load_project_by_id(&params.project_id) {
        Ok(Some(p)) => p,
        Ok(None) => return error_json("project_not_found", "Project not found"),
        Err(e) => return error_json("internal_error", format!("Failed to load project: {e}")),
    };

    let target = git::current_branch(&project.path).unwrap_or_else(|_| "main".to_string());

    let full_config = config::load_config();
    let autolink_patterns = &full_config.auto_link.patterns;

    match operations::tasks::create_task(
        &project.path,
        &params.project_id,
        params.name.clone(),
        target.clone(),
        &full_config.default_session_type(),
        autolink_patterns,
        "agent",
    ) {
        Ok(result) => json!({
            "success": true,
            "task": {
                "task_id": result.task.id,
                "name": result.task.name,
                "branch": result.task.branch,
                "target": result.task.target,
                "worktree_path": result.worktree_path,
            }
        }),
        Err(e) => error_json("task_create_failed", format!("Failed to create task: {e}")),
    }
}

fn list_tasks_json(project_id: &str, query: Option<&str>) -> serde_json::Value {
    match load_project_by_id(project_id) {
        Ok(Some(_project)) => {}
        Ok(None) => return error_json("project_not_found", "Project not found"),
        Err(e) => return error_json("internal_error", format!("Failed to load project: {e}")),
    }

    match tasks::load_tasks(project_id) {
        Ok(list) => {
            let items: Vec<serde_json::Value> = list
                .into_iter()
                .filter(|t| match query {
                    Some(q) => {
                        fuzzy_matches(&t.id, q)
                            || fuzzy_matches(&t.name, q)
                            || fuzzy_matches(&t.branch, q)
                            || fuzzy_matches(&t.target, q)
                    }
                    None => true,
                })
                .map(|t| {
                    json!({
                        "task_id": t.id,
                        "name": t.name,
                        "branch": t.branch,
                        "target": t.target,
                        "worktree_path": t.worktree_path,
                        "is_local": t.is_local,
                    })
                })
                .collect();
            json!({
                "success": true,
                "tasks": items,
            })
        }
        Err(e) => error_json("internal_error", format!("Failed to load tasks: {e}")),
    }
}

fn edit_note_json(params: &EditNoteParams) -> serde_json::Value {
    match load_project_by_id(&params.project_id) {
        Ok(Some(_)) => {}
        Ok(None) => return error_json("project_not_found", "Project not found"),
        Err(e) => return error_json("internal_error", format!("Failed to load project: {e}")),
    }

    match tasks::get_task(&params.project_id, &params.task_id) {
        Ok(Some(_)) => {}
        Ok(None) => return error_json("task_not_found", "Task not found"),
        Err(e) => return error_json("internal_error", format!("Failed to verify task: {e}")),
    }

    if let Err(e) = notes::save_notes(&params.project_id, &params.task_id, &params.content) {
        return error_json("save_failed", format!("Failed to save notes: {e}"));
    }

    json!({
        "success": true,
        "task_id": params.task_id,
        "content_length": params.content.len(),
    })
}

// ============================================================================
// ACP Chat Management Helpers (async — used by management MCP tools)
// ============================================================================

fn list_agents_json() -> serde_json::Value {
    let cfg = config::load_config();
    let default_agent = cfg
        .acp
        .agent_command
        .clone()
        .or_else(crate::acp::pick_first_available_acp_agent)
        .unwrap_or_default();

    // "builtin" agents = whatever the user has in installed_agents
    // (the new v2.6 source of truth). The orchestrator can pick any
    // of these by id when spawning chats. Display name comes from the
    // registry catalog if known; otherwise we render the id.
    let installed = crate::storage::installed_agents::list().unwrap_or_default();
    let registry = crate::storage::agent_registry::get();
    let mut agents: Vec<serde_json::Value> = installed
        .iter()
        .map(|a| {
            let name = registry
                .agents
                .iter()
                .find(|r| r.id == a.id)
                .map(|r| r.name.clone())
                .unwrap_or_else(|| a.id.clone());
            json!({
                "id": a.id,
                "name": name,
                "type": "builtin",
                "agent_type": "local",
            })
        })
        .collect();

    for custom in cfg.acp.custom_agents.iter().filter(|custom| !custom.hidden) {
        agents.push(json!({
            "id": custom.id,
            "name": custom.name,
            "type": "custom",
            "agent_type": custom.agent_type,
        }));
    }

    json!({
        "default_agent": default_agent,
        "agents": agents,
    })
}

/// Resolve project → (project_key, project_path, project_name) with MCP error handling
fn resolve_project_for_mcp(project_id: &str) -> Result<(String, String, String), McpError> {
    let project = match load_project_by_id(project_id) {
        Ok(Some(p)) => p,
        Ok(None) => return Err(McpError::invalid_params("Project not found", None)),
        Err(e) => {
            return Err(McpError::internal_error(
                format!("Failed to load project: {e}"),
                None,
            ))
        }
    };
    let project_key = workspace::project_hash(&project.path);
    Ok((project_key, project.path, project.name))
}

/// Resolve task with MCP error handling
fn resolve_task_for_mcp(project_key: &str, task_id: &str) -> Result<tasks::Task, McpError> {
    match tasks::get_task(project_key, task_id) {
        Ok(Some(t)) => Ok(t),
        Ok(None) => Err(McpError::invalid_params("Task not found", None)),
        Err(e) => Err(McpError::internal_error(
            format!("Failed to load task: {e}"),
            None,
        )),
    }
}

/// Build session key for ACP
fn build_session_key(project_key: &str, task_id: &str, chat_id: &str) -> String {
    format!("{}:{}:{}", project_key, task_id, chat_id)
}

/// Build GROVE_* env vars for ACP agent
fn build_grove_env(
    project_key: &str,
    project_path: &str,
    project_name: &str,
    task: &tasks::Task,
) -> std::collections::HashMap<String, String> {
    let mut env = std::collections::HashMap::new();
    env.insert("GROVE_TASK_ID".into(), task.id.clone());
    env.insert("GROVE_TASK_NAME".into(), task.name.clone());
    env.insert("GROVE_BRANCH".into(), task.branch.clone());
    env.insert("GROVE_TARGET".into(), task.target.clone());
    env.insert("GROVE_WORKTREE".into(), task.worktree_path.clone());
    env.insert("GROVE_PROJECT_NAME".into(), project_name.into());
    env.insert("GROVE_PROJECT".into(), project_path.into());
    env.insert("GROVE_PROJECT_KEY".into(), project_key.into());
    env
}

async fn start_chat_impl(p: StartChatParams) -> Result<CallToolResult, McpError> {
    let (project_key, project_path, project_name) = resolve_project_for_mcp(&p.project_id)?;
    let task = resolve_task_for_mcp(&project_key, &p.task_id)?;

    let cfg = config::load_config();
    let agent_name = p
        .agent
        .or_else(|| cfg.acp.agent_command.clone())
        .or_else(acp::pick_first_available_acp_agent)
        .ok_or_else(|| {
            McpError::invalid_params(
                "no agent configured and no installed agents found — install one via the Marketplace first"
                    .to_string(),
                None,
            )
        })?;

    // Resolve agent
    let resolved = acp::resolve_agent(&agent_name)
        .ok_or_else(|| McpError::invalid_params(format!("Unknown agent: {}", agent_name), None))?;

    // Create chat session in storage
    let now = chrono::Utc::now();
    let title = p
        .name
        .unwrap_or_else(|| format!("New Chat {}", now.format("%Y-%m-%d %H:%M")));
    let chat_id = tasks::generate_chat_id();

    let chat = tasks::ChatSession {
        id: chat_id.clone(),
        title: title.clone(),
        agent: agent_name.clone(),
        acp_session_id: None,
        created_at: now,
        duty: None,
    };

    tasks::add_chat_session(&project_key, &p.task_id, chat)
        .map_err(|e| McpError::internal_error(format!("Failed to save chat: {e}"), None))?;

    // Build ACP start config
    let env_vars = build_grove_env(&project_key, &project_path, &project_name, &task);
    let session_key = build_session_key(&project_key, &p.task_id, &chat_id);
    let working_dir = std::path::PathBuf::from(&task.worktree_path);

    let acp_config = acp::AcpStartConfig {
        agent_command: resolved.command,
        agent_name: resolved.agent_name,
        agent_args: resolved.args,
        working_dir,
        env_vars,
        project_key: project_key.clone(),
        task_id: p.task_id.clone(),
        chat_id: Some(chat_id.clone()),
        artifact_dir: None,
        additional_mcp_servers: Vec::new(),
        mcp_server_policy: acp::McpServerPolicy::WorkingSession,
        agent_type: resolved.agent_type,
        remote_url: resolved.url,
        remote_auth: resolved.auth_header,
        suppress_initial_connecting: false,
        import_session: false,
        persona_injection: None,
    };

    // Start session (non-blocking — caller should use grove_chat_status to wait for ready)
    let (_handle, _rx) = acp::get_or_start_session(session_key, acp_config)
        .await
        .map_err(|e| McpError::internal_error(format!("Failed to start ACP session: {e}"), None))?;

    ok_json(json!({
        "chat_id": chat_id,
        "name": title,
        "agent": agent_name,
    }))
}

/// Get an existing session handle, or auto-start one if the chat exists in storage.
/// Resolve session access: discover existing (local or remote), or auto-start a new one.
async fn resolve_session_access(
    project_key: &str,
    project_path: &str,
    project_name: &str,
    task: &tasks::Task,
    chat_id: &str,
) -> Result<acp::SessionAccess, McpError> {
    let session_key = build_session_key(project_key, &task.id, chat_id);

    // Try discover (in-process HashMap → socket probe)
    if let Some(access) = acp::discover_session(project_key, &task.id, chat_id, &session_key) {
        return Ok(access);
    }

    // Not found anywhere — look up chat in storage and auto-start
    let chat = tasks::get_chat_session(project_key, &task.id, chat_id)
        .map_err(|e| McpError::internal_error(format!("Failed to load chat: {e}"), None))?
        .ok_or_else(|| McpError::invalid_params("Chat not found", None))?;

    let resolved = acp::resolve_agent(&chat.agent)
        .ok_or_else(|| McpError::internal_error(format!("Unknown agent: {}", chat.agent), None))?;

    let env_vars = build_grove_env(project_key, project_path, project_name, task);
    let working_dir = std::path::PathBuf::from(&task.worktree_path);

    let config = acp::AcpStartConfig {
        agent_command: resolved.command,
        agent_name: resolved.agent_name,
        agent_args: resolved.args,
        working_dir,
        env_vars,
        project_key: project_key.to_string(),
        task_id: task.id.clone(),
        chat_id: Some(chat_id.to_string()),
        artifact_dir: None,
        additional_mcp_servers: Vec::new(),
        mcp_server_policy: acp::McpServerPolicy::WorkingSession,
        agent_type: resolved.agent_type,
        remote_url: resolved.url,
        remote_auth: resolved.auth_header,
        suppress_initial_connecting: false,
        import_session: false,
        persona_injection: None,
    };

    // Start session — may race with another process. If bind() fails (AddrInUse),
    // the socket listener inside get_or_start_session will log and skip, which is fine.
    // A subsequent discover_session would find the remote.
    let (handle, _rx) = acp::get_or_start_session(session_key, config)
        .await
        .map_err(|e| McpError::internal_error(format!("Failed to start ACP session: {e}"), None))?;

    Ok(acp::SessionAccess::Local(handle))
}

async fn send_prompt_impl(p: SendPromptParams) -> Result<CallToolResult, McpError> {
    // Validate mutual exclusivity
    let action_count =
        p.text.is_some() as u8 + p.permission_option_id.is_some() as u8 + p.cancel as u8;
    if action_count == 0 {
        return Err(McpError::invalid_params(
            "Exactly one of `text`, `permission_option_id`, or `cancel` must be provided",
            None,
        ));
    }
    if action_count > 1 {
        return Err(McpError::invalid_params(
            "`text`, `permission_option_id`, and `cancel` are mutually exclusive",
            None,
        ));
    }

    let (project_key, project_path, project_name) = resolve_project_for_mcp(&p.project_id)?;
    let task = resolve_task_for_mcp(&project_key, &p.task_id)?;

    let access = resolve_session_access(
        &project_key,
        &project_path,
        &project_name,
        &task,
        &p.chat_id,
    )
    .await?;

    match access {
        acp::SessionAccess::Local(handle) => send_prompt_local(&handle, p).await,
        acp::SessionAccess::Remote { sock_path, .. } => send_prompt_remote(&sock_path, p).await,
    }
}

/// Send prompt via local in-process handle
async fn send_prompt_local(
    handle: &acp::AcpSessionHandle,
    p: SendPromptParams,
) -> Result<CallToolResult, McpError> {
    // Action: cancel
    if p.cancel {
        handle
            .cancel()
            .await
            .map_err(|e| McpError::internal_error(format!("Failed to cancel: {e}"), None))?;
        return ok_json(json!({ "action": "cancelled" }));
    }

    // Action: respond to permission
    if let Some(option_id) = p.permission_option_id {
        handle.respond_permission(option_id);
        return ok_json(json!({ "action": "permission_responded" }));
    }

    // Action: send prompt — bundle any model/mode/thought_level into config so the
    // cmd_loop applies them as ACP requests right before sending the prompt.
    let text = p.text.unwrap(); // safe: validated above

    let config = build_queued_config(
        p.model_id.clone(),
        p.mode_id.clone(),
        p.thought_level_config_id.clone(),
        p.thought_level_value_id.clone(),
    )?;

    handle
        .send_prompt(text, vec![], p.sender, false, config)
        .await
        .map_err(|e| McpError::internal_error(format!("Failed to send prompt: {e}"), None))?;

    ok_json(json!({ "action": "prompt_sent" }))
}

/// Assemble a `QueuedConfig` from the MCP params; returns None when no fields are set.
/// Errors when only one half of the thought-level pair is provided — both
/// `thought_level_value_id` and `thought_level_config_id` are required together,
/// silently dropping the value (old behavior) hid bugs in caller scripts.
fn build_queued_config(
    model_id: Option<String>,
    mode_id: Option<String>,
    thought_level_config_id: Option<String>,
    thought_level_value_id: Option<String>,
) -> Result<Option<acp::QueuedConfig>, McpError> {
    match (&thought_level_value_id, &thought_level_config_id) {
        (Some(_), None) => {
            return Err(McpError::invalid_params(
                "thought_level_value_id requires thought_level_config_id (both must be \
                 supplied together so the agent knows which config option the value targets)",
                None,
            ));
        }
        (None, Some(_)) => {
            return Err(McpError::invalid_params(
                "thought_level_config_id requires thought_level_value_id",
                None,
            ));
        }
        _ => {}
    }
    let any = model_id.is_some() || mode_id.is_some() || thought_level_value_id.is_some();
    if !any {
        return Ok(None);
    }
    Ok(Some(acp::QueuedConfig {
        model: model_id,
        mode: mode_id,
        thought_level: thought_level_value_id,
        thought_level_config_id,
        config_options: std::collections::BTreeMap::new(),
    }))
}

/// Send prompt via Unix socket to remote session owner
async fn send_prompt_remote(
    sock_path: &std::path::Path,
    p: SendPromptParams,
) -> Result<CallToolResult, McpError> {
    let cmd = if p.cancel {
        acp::SocketCommand::Cancel
    } else if let Some(option_id) = p.permission_option_id {
        acp::SocketCommand::RespondPermission { option_id }
    } else {
        let text = p.text.unwrap(); // safe: validated above
        let config = build_queued_config(
            p.model_id.clone(),
            p.mode_id.clone(),
            p.thought_level_config_id.clone(),
            p.thought_level_value_id.clone(),
        )?;
        acp::SocketCommand::Prompt {
            text,
            attachments: vec![],
            sender: p.sender,
            config,
        }
    };

    let action_name = match &cmd {
        acp::SocketCommand::Cancel => "cancelled",
        acp::SocketCommand::RespondPermission { .. } => "permission_responded",
        _ => "prompt_sent",
    };

    let resp = acp::send_socket_command(sock_path, &cmd)
        .await
        .map_err(|e| McpError::internal_error(format!("Socket command failed: {e}"), None))?;

    match resp {
        acp::SocketResponse::Ok => ok_json(json!({ "action": action_name })),
        acp::SocketResponse::Error { message } => Err(McpError::internal_error(
            format!("Remote command failed: {}", message),
            None,
        )),
    }
}

async fn chat_status_impl(p: ChatStatusParams) -> Result<CallToolResult, McpError> {
    let (project_key, project_path, project_name) = resolve_project_for_mcp(&p.project_id)?;
    let task = resolve_task_for_mcp(&project_key, &p.task_id)?;

    // A read-only Session has no Agent to connect to; report it without starting one.
    if let Some(readonly) = tasks::chat_readonly(&p.chat_id)
        .map_err(|e| McpError::internal_error(format!("Failed to load chat: {e}"), None))?
    {
        return ok_json(json!({
            "state": "read_only",
            "readonly": readonly,
            "history_path": chat_history::history_file_path(&project_key, &p.task_id, &p.chat_id),
        }));
    }

    // Auto-connect: resolve session (local, remote, or start new)
    let access = resolve_session_access(
        &project_key,
        &project_path,
        &project_name,
        &task,
        &p.chat_id,
    )
    .await?;

    match access {
        acp::SessionAccess::Local(handle) => chat_status_from_handle(&handle).await,
        acp::SessionAccess::Remote {
            project_key,
            task_id,
            chat_id,
            ..
        } => chat_status_from_disk(&project_key, &task_id, &chat_id).await,
    }
}

/// Build chat status from local in-process handle
async fn chat_status_from_handle(
    handle: &acp::AcpSessionHandle,
) -> Result<CallToolResult, McpError> {
    // Get modes/models: check agent_info first (already initialized), else wait for broadcast
    let timeout = tokio::time::Duration::from_secs(60);
    let (persist_project, persist_task, persist_chat) = handle.persist_info();

    // Try session metadata first (already exists for initialized sessions)
    type Selectors = (
        Vec<(String, String)>,
        Vec<(String, String)>,
        Vec<(String, String)>,
        Option<String>,
        Option<String>,
    );
    let from_meta: Option<Selectors> = if let Some(ref cid) = persist_chat {
        acp::read_session_metadata(&persist_project, &persist_task, cid).map(|m| {
            (
                m.available_modes,
                m.available_models,
                m.available_thought_levels,
                m.current_thought_level_id,
                m.thought_level_config_id,
            )
        })
    } else {
        None
    };

    let (
        available_modes,
        available_models,
        available_thought_levels,
        current_thought_level_id,
        thought_level_config_id,
    ) = if let Some(sel) = from_meta {
        sel
    } else {
        // New session still initializing — wait for SessionReady via broadcast
        let mut rx = handle.subscribe();
        tokio::time::timeout(timeout, async move {
            loop {
                match rx.recv().await {
                    Ok(acp::AcpUpdate::SessionReady {
                        available_modes,
                        available_models,
                        available_thought_levels,
                        current_thought_level_id,
                        thought_level_config_id,
                        ..
                    }) => {
                        return (
                            available_modes,
                            available_models,
                            available_thought_levels,
                            current_thought_level_id,
                            thought_level_config_id,
                        );
                    }
                    Ok(_) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                        return (Vec::new(), Vec::new(), Vec::new(), None, None);
                    }
                    Err(_) => {
                        // Lagged — messages were missed, retry
                        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
                    }
                }
            }
        })
        .await
        .map_err(|_| {
            McpError::internal_error("Timeout waiting for agent to initialize (60s)", None)
        })?
    };

    // Read history from disk (single source of truth)
    let history = if let Some(ref cid) = persist_chat {
        chat_history::load_history(&persist_project, &persist_task, cid)
    } else {
        vec![]
    };
    let compacted = chat_history::compact_events(history);

    build_chat_status_json(
        &compacted,
        &available_modes,
        &available_models,
        &available_thought_levels,
        current_thought_level_id.as_deref(),
        thought_level_config_id.as_deref(),
    )
}

/// Build chat status from disk (for remote sessions owned by another process)
async fn chat_status_from_disk(
    project_key: &str,
    task_id: &str,
    chat_id: &str,
) -> Result<CallToolResult, McpError> {
    // Poll session.json for modes/models (may not be written yet if agent just started)
    let timeout = tokio::time::Duration::from_secs(60);
    let metadata = tokio::time::timeout(timeout, async {
        loop {
            if let Some(meta) = acp::read_session_metadata(project_key, task_id, chat_id) {
                return meta;
            }
            tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        }
    })
    .await
    .map_err(|_| {
        McpError::internal_error("Timeout waiting for remote session metadata (60s)", None)
    })?;

    // Load history from disk and compact
    let history = chat_history::load_history(project_key, task_id, chat_id);
    let compacted = chat_history::compact_events(history);

    build_chat_status_json(
        &compacted,
        &metadata.available_modes,
        &metadata.available_models,
        &metadata.available_thought_levels,
        metadata.current_thought_level_id.as_deref(),
        metadata.thought_level_config_id.as_deref(),
    )
}

/// Build the chat status JSON response from compacted events and mode/model info
fn build_chat_status_json(
    compacted: &[acp::AcpUpdate],
    available_modes: &[(String, String)],
    available_models: &[(String, String)],
    available_thought_levels: &[(String, String)],
    current_thought_level_id: Option<&str>,
    thought_level_config_id: Option<&str>,
) -> Result<CallToolResult, McpError> {
    let last_message = extract_last_message(compacted);
    let plan = extract_last_plan(compacted);
    let turn_count = compacted
        .iter()
        .filter(|e| matches!(e, acp::AcpUpdate::Complete { .. }))
        .count();
    let permission = extract_pending_permission(compacted);

    let state = if permission.is_some() {
        "permission_needed"
    } else {
        let last_significant = compacted.iter().rev().find(|e| {
            matches!(
                e,
                acp::AcpUpdate::Complete { .. }
                    | acp::AcpUpdate::UserMessage { .. }
                    | acp::AcpUpdate::MessageChunk { .. }
                    | acp::AcpUpdate::ToolCall { .. }
                    | acp::AcpUpdate::ThoughtChunk { .. }
            )
        });

        match last_significant {
            Some(acp::AcpUpdate::Complete { .. }) => "idle",
            Some(_) => "busy",
            None => "idle",
        }
    };

    let mut result = json!({
        "state": state,
        "turn_count": turn_count,
        "last_message": last_message,
        "available_modes": available_modes.iter().map(|(id, name)| json!({"id": id, "name": name})).collect::<Vec<_>>(),
        "available_models": available_models.iter().map(|(id, name)| json!({"id": id, "name": name})).collect::<Vec<_>>(),
    });

    if !available_thought_levels.is_empty() {
        result["available_thought_levels"] = json!(available_thought_levels
            .iter()
            .map(|(id, name)| json!({"id": id, "name": name}))
            .collect::<Vec<_>>());
    }
    if let Some(id) = current_thought_level_id {
        result["current_thought_level_id"] = json!(id);
    }
    if let Some(id) = thought_level_config_id {
        result["thought_level_config_id"] = json!(id);
    }

    if let Some(plan_entries) = plan {
        result["plan"] = plan_entries;
    }

    if let Some(perm) = permission {
        result["permission"] = perm;
    }

    if let Some(plan_file) = extract_last_plan_file(compacted) {
        result["plan_file"] = json!(plan_file);
    }

    ok_json(result)
}

/// Extract the last plan file path from events
fn extract_last_plan_file(events: &[acp::AcpUpdate]) -> Option<String> {
    events.iter().rev().find_map(|e| match e {
        acp::AcpUpdate::PlanFileUpdate { path, .. } => Some(path.clone()),
        _ => None,
    })
}

async fn list_chats_impl(p: ListChatsParams) -> Result<CallToolResult, McpError> {
    let (project_key, _, _) = resolve_project_for_mcp(&p.project_id)?;
    let _ = resolve_task_for_mcp(&project_key, &p.task_id)?;

    let chats = tasks::load_chat_sessions(&project_key, &p.task_id)
        .map_err(|e| McpError::internal_error(format!("Failed to load chats: {e}"), None))?;
    let readonly = tasks::load_readonly_chats(&project_key, &p.task_id)
        .map_err(|e| McpError::internal_error(format!("Failed to load chats: {e}"), None))?;

    let items: Vec<serde_json::Value> = chats
        .iter()
        .filter(|c| match &p.query {
            Some(q) => fuzzy_matches(&c.title, q) || fuzzy_matches(&c.agent, q),
            None => true,
        })
        .map(|c| {
            json!({
                "id": c.id,
                "title": c.title,
                "agent": c.agent,
                "created_at": c.created_at.to_rfc3339(),
                "history_path": chat_history::history_file_path(&project_key, &p.task_id, &c.id),
                "readonly": readonly.get(&c.id),
            })
        })
        .collect();

    ok_json(json!({ "chats": items }))
}

/// Extract the last assistant message from compacted history.
/// Finds all MessageChunk events after the last Complete, or the last MessageChunk before
/// the most recent Complete if the agent is idle.
fn extract_last_message(events: &[acp::AcpUpdate]) -> Option<String> {
    // Find the position of the last Complete
    let last_complete_pos = events
        .iter()
        .rposition(|e| matches!(e, acp::AcpUpdate::Complete { .. }));

    // If there's a Complete, get the MessageChunk right before it (after previous Complete/start)
    if let Some(complete_pos) = last_complete_pos {
        // Find the previous Complete (or start of events)
        let prev_complete_pos = events[..complete_pos]
            .iter()
            .rposition(|e| matches!(e, acp::AcpUpdate::Complete { .. }))
            .map(|p| p + 1)
            .unwrap_or(0);

        // Collect all MessageChunk text in this turn
        let text: String = events[prev_complete_pos..complete_pos]
            .iter()
            .filter_map(|e| match e {
                acp::AcpUpdate::MessageChunk {
                    message_id: _,
                    text,
                } => Some(text.as_str()),
                _ => None,
            })
            .collect();

        if !text.is_empty() {
            return Some(text);
        }
    }

    // Also check for MessageChunk after last Complete (agent currently working)
    let start = last_complete_pos.map(|p| p + 1).unwrap_or(0);
    let text: String = events[start..]
        .iter()
        .filter_map(|e| match e {
            acp::AcpUpdate::MessageChunk {
                message_id: _,
                text,
            } => Some(text.as_str()),
            _ => None,
        })
        .collect();

    if !text.is_empty() {
        Some(text)
    } else {
        None
    }
}

/// Extract the last PlanUpdate entries from history
fn extract_last_plan(events: &[acp::AcpUpdate]) -> Option<serde_json::Value> {
    events.iter().rev().find_map(|e| match e {
        acp::AcpUpdate::PlanUpdate { entries } => Some(json!(entries
            .iter()
            .map(|entry| json!({
                "content": entry.content,
                "priority": entry.priority,
                "status": entry.status,
            }))
            .collect::<Vec<_>>())),
        _ => None,
    })
}

/// Extract pending permission request (last PermissionRequest without a matching PermissionResponse)
fn extract_pending_permission(events: &[acp::AcpUpdate]) -> Option<serde_json::Value> {
    // Walk backwards to find the last PermissionRequest
    let mut last_perm_req = None;
    let mut last_perm_resp_pos = None;
    let mut last_perm_req_pos = None;

    for (i, e) in events.iter().enumerate().rev() {
        match e {
            acp::AcpUpdate::PermissionResponse { .. } if last_perm_resp_pos.is_none() => {
                last_perm_resp_pos = Some(i);
            }
            acp::AcpUpdate::PermissionRequest {
                description,
                options,
                ..
            } if last_perm_req.is_none() => {
                last_perm_req = Some((description.clone(), options.clone()));
                last_perm_req_pos = Some(i);
            }
            _ => {}
        }
        if last_perm_req.is_some() {
            break;
        }
    }

    // Only return if PermissionRequest comes after PermissionResponse (or no response exists)
    if let (Some((desc, opts)), Some(req_pos)) = (last_perm_req, last_perm_req_pos) {
        let is_resolved = last_perm_resp_pos.is_some_and(|resp_pos| resp_pos > req_pos);
        if !is_resolved {
            return Some(json!({
                "description": desc,
                "options": opts.iter().map(|o| json!({
                    "option_id": o.option_id,
                    "name": o.name,
                    "kind": o.kind,
                })).collect::<Vec<_>>(),
            }));
        }
    }

    None
}

/// Get task context from environment variables
fn get_task_context() -> Option<(String, String)> {
    let task_id = env::var("GROVE_TASK_ID").ok()?;
    let project_path = env::var("GROVE_PROJECT").ok()?;
    if task_id.is_empty() || project_path.is_empty() {
        return None;
    }
    Some((task_id, project_path))
}

/// Filter one scope's comments, refresh outdated status, and shape the
/// read_review group (resolved comments are counted but not listed).
fn build_review_group(
    scope: &ReviewScope,
    mut data: comments::CommentsData,
    params: &ReadReviewParams,
) -> ReviewGroupEntry {
    if let Some(ref query) = params.file_search {
        let query_lower = query.to_lowercase();
        data.comments.retain(|c| {
            c.file_path
                .as_ref()
                .is_some_and(|path| path.to_lowercase().contains(&query_lower))
        });
    }

    if let Some(id) = params.comment_id {
        data.comments.retain(|c| c.id == id);
    }

    // 动态检测 outdated
    if !scope.worktree.is_empty() && !scope.target.is_empty() {
        comments::apply_outdated_detection(&mut data, |file_path, side| {
            if side == "DELETE" {
                git::show_file(&scope.worktree, &scope.target, file_path).ok()
            } else {
                git::read_file(&scope.worktree, file_path).ok()
            }
        });
    }

    let (open, resolved, outdated) = data.count_by_status();
    ReviewGroupEntry {
        project_id: scope.project_key.clone(),
        project_name: scope.project_name.clone(),
        scope: if scope.is_current {
            "current"
        } else {
            "linked"
        },
        path: scope.worktree.clone(),
        open_count: open,
        resolved_count: resolved,
        outdated_count: outdated,
        comments: data
            .comments
            .iter()
            .filter(|c| c.status != comments::CommentStatus::Resolved)
            .map(|c| ReviewCommentEntry {
                comment_id: c.id,
                comment_type: match c.comment_type {
                    comments::CommentType::Inline => "inline".to_string(),
                    comments::CommentType::File => "file".to_string(),
                    comments::CommentType::Project => "project".to_string(),
                },
                status: match c.status {
                    comments::CommentStatus::Open => "open".to_string(),
                    comments::CommentStatus::Resolved => "resolved".to_string(),
                    comments::CommentStatus::Outdated => "outdated".to_string(),
                },
                file_path: c.file_path.clone(),
                side: c.side.clone(),
                start_line: c.start_line,
                end_line: c.end_line,
                content: c.content.clone(),
                agent: c.agent.clone(),
                model: c.model.clone(),
                role: c.role.clone(),
                replies: c
                    .replies
                    .iter()
                    .map(|r| ReviewReplyEntry {
                        reply_id: r.id,
                        content: r.content.clone(),
                        agent: r.agent.clone(),
                        model: r.model.clone(),
                        role: r.role.clone(),
                    })
                    .collect(),
            })
            .collect(),
    }
}

/// One Code Review an MCP review tool can read or write: the current task's
/// own review, or a linked Repo project's Local Task review (the same review
/// the user sees on that project's own page).
struct ReviewScope {
    project_key: String,
    project_name: String,
    task_id: String,
    worktree: String,
    target: String,
    is_current: bool,
}

impl ReviewScope {
    /// project_id echoed in tool results; None for the current task so
    /// single-project output stays unchanged.
    fn result_project_id(&self) -> Option<String> {
        (!self.is_current).then(|| self.project_key.clone())
    }
}

fn current_review_scope(project_key: &str, task_id: &str) -> ReviewScope {
    let project_name = workspace::load_project_by_hash(project_key)
        .ok()
        .flatten()
        .map(|p| p.name)
        .or_else(|| env::var("GROVE_PROJECT_NAME").ok())
        .unwrap_or_default();
    ReviewScope {
        project_key: project_key.to_string(),
        project_name,
        task_id: task_id.to_string(),
        worktree: env::var("GROVE_WORKTREE").unwrap_or_default(),
        target: env::var("GROVE_TARGET").unwrap_or_default(),
        is_current: true,
    }
}

/// Reviews of the Repo projects linked to the current task, in link order.
fn linked_review_scopes(project_key: &str, task_id: &str) -> Vec<ReviewScope> {
    let Ok(ids) = tasks::load_linked_project_ids(project_key, task_id) else {
        return Vec::new();
    };
    let Ok(registered) = workspace::load_projects() else {
        return Vec::new();
    };
    ids.into_iter()
        .filter_map(|id| {
            let project = registered
                .iter()
                .find(|p| workspace::project_hash(&p.path) == id)?;
            if project.project_type != workspace::ProjectType::Repo
                || !workspace::project_directory(project).is_dir()
                || !crate::model::loader::sync_local_task(&project.path)
            {
                return None;
            }
            let local = tasks::get_task(&id, tasks::LOCAL_TASK_ID).ok().flatten()?;
            Some(ReviewScope {
                project_key: id,
                project_name: project.name.clone(),
                task_id: local.id,
                worktree: local.worktree_path,
                target: local.target,
                is_current: false,
            })
        })
        .collect()
}

fn describe_linked_scopes(linked: &[ReviewScope]) -> String {
    if linked.is_empty() {
        return "This task has no linked projects.".to_string();
    }
    let list = linked
        .iter()
        .map(|s| format!("{} ({})", s.project_key, s.project_name))
        .collect::<Vec<_>>()
        .join(", ");
    format!("Available linked project_id values: {list}")
}

/// Resolve a tool call's optional `project_id` to the review it targets.
/// None or the current project → current task; a linked project → its Local
/// Task; anything else is rejected so tools can't reach unrelated projects.
fn resolve_review_scope(
    project_key: &str,
    task_id: &str,
    project_id: Option<&str>,
) -> Result<ReviewScope, String> {
    match project_id.map(str::trim).filter(|id| !id.is_empty()) {
        None => Ok(current_review_scope(project_key, task_id)),
        Some(id) if id == project_key => Ok(current_review_scope(project_key, task_id)),
        Some(id) => {
            let linked = linked_review_scopes(project_key, task_id);
            let summary = describe_linked_scopes(&linked);
            linked
                .into_iter()
                .find(|s| s.project_key == id)
                .ok_or_else(|| {
                    format!(
                        "project_id {id} is neither the current project nor a linked project. {summary}"
                    )
                })
        }
    }
}

fn is_studio_project(project_key: &str) -> bool {
    matches!(
        workspace::load_project_by_hash(project_key),
        Ok(Some(p)) if p.project_type == workspace::ProjectType::Studio
    )
}

// ============================================================================
// Server Entry Point
// ============================================================================

/// Run the MCP server with stdio transport
pub async fn run_mcp_server() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use rmcp::transport::io::stdio;

    let server = GroveMcpServer::new();
    let transport = stdio();

    let service = server.serve(transport).await?;
    service.waiting().await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    // MCP tests mutate HOME and the global DB connection — serialize with every
    // other test module that does the same (storage + handler tests) via the
    // crate-wide `test_lock` in `crate::storage::database`. Previously this
    // module had its own `tokio::sync::Mutex`, which only serialized MCP tests
    // among themselves; concurrent taskgroups tests flipped the DB path under
    // us and produced flaky failures.
    use crate::storage::database::test_lock;

    /// Regression: `focus` and `gap` in arrow bindings must round-trip
    /// through the typed `SketchElement` schema. Before the fix these fields
    /// were silently dropped by serde because `SketchElementBinding` only
    /// modeled `fixedPoint`, leaving Excalidraw's reconciler no valid
    /// binding → it reset `startBinding`/`endBinding` to `null` on load and
    /// arrows detached on drag.
    #[test]
    fn binding_focus_gap_roundtrip() {
        let input = serde_json::json!({
            "type": "arrow",
            "id": "a1",
            "x": 0.0, "y": 0.0,
            "points": [[0.0, 0.0], [100.0, 0.0]],
            "startBinding": {"elementId": "r1", "focus": 0.0, "gap": 1.0},
            "endBinding": {"elementId": "r2", "focus": -0.5, "gap": 2.5},
        });
        let el: SketchElement = serde_json::from_value(input).unwrap();
        let out = serde_json::to_value(&el).unwrap();
        let sb = out.get("startBinding").unwrap();
        assert_eq!(sb["elementId"], "r1");
        assert_eq!(sb["focus"], 0.0);
        assert_eq!(sb["gap"], 1.0);
        let eb = out.get("endBinding").unwrap();
        assert_eq!(eb["elementId"], "r2");
        assert_eq!(eb["focus"], -0.5);
        assert_eq!(eb["gap"], 2.5);
    }

    // ---- EnvGuard: RAII env-var restore (panic-safe) ----

    struct EnvGuard {
        saved: Vec<(String, Option<String>)>,
    }

    impl EnvGuard {
        fn new() -> Self {
            Self { saved: Vec::new() }
        }

        fn set(&mut self, key: &str, value: &str) {
            if !self.saved.iter().any(|(k, _)| k == key) {
                self.saved.push((key.to_string(), std::env::var(key).ok()));
            }
            std::env::set_var(key, value);
        }

        fn remove(&mut self, key: &str) {
            if !self.saved.iter().any(|(k, _)| k == key) {
                self.saved.push((key.to_string(), std::env::var(key).ok()));
            }
            std::env::remove_var(key);
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (key, value) in &self.saved {
                match value {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    // ---- McpTestClient: MCP protocol test harness ----

    struct McpTestClient {
        writer: tokio::io::WriteHalf<tokio::io::DuplexStream>,
        reader: BufReader<tokio::io::ReadHalf<tokio::io::DuplexStream>>,
        server_task: tokio::task::JoinHandle<Result<(), String>>,
    }

    impl McpTestClient {
        async fn start() -> Self {
            let (client_stream, server_stream) = tokio::io::duplex(64 * 1024);
            let (server_read, server_write) = tokio::io::split(server_stream);

            let server_task = tokio::spawn(async move {
                let server = GroveMcpServer::new();
                let service = server
                    .serve((server_read, server_write))
                    .await
                    .map_err(|e| e.to_string())?;
                service.waiting().await.map_err(|e| e.to_string())?;
                Ok::<(), String>(())
            });

            let (client_read, writer) = tokio::io::split(client_stream);
            let reader = BufReader::new(client_read);

            Self {
                writer,
                reader,
                server_task,
            }
        }

        async fn send(&mut self, v: serde_json::Value) {
            let mut s = serde_json::to_string(&v).unwrap();
            s.push('\n');
            self.writer.write_all(s.as_bytes()).await.unwrap();
            self.writer.flush().await.unwrap();
        }

        async fn recv_for_id(&mut self, id: i64) -> serde_json::Value {
            loop {
                let mut line = String::new();
                let n = self.reader.read_line(&mut line).await.unwrap();
                assert!(n > 0, "server closed connection");
                let v: serde_json::Value = serde_json::from_str(line.trim()).unwrap();
                if v.get("id").and_then(|x| x.as_i64()) == Some(id) {
                    return v;
                }
            }
        }

        async fn handshake(&mut self) {
            self.send(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "grove-test", "version": "0"}
                }
            }))
            .await;
            let init_resp = self.recv_for_id(1).await;
            assert!(init_resp.get("result").is_some());

            self.send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
                .await;
        }

        async fn call_tool(
            &mut self,
            id: i64,
            name: &str,
            args: serde_json::Value,
        ) -> serde_json::Value {
            self.send(json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": {"name": name, "arguments": args}
            }))
            .await;
            self.recv_for_id(id).await
        }

        async fn shutdown(self) {
            let Self {
                mut writer,
                reader,
                server_task,
            } = self;
            writer.shutdown().await.unwrap();
            drop(writer);
            drop(reader);
            tokio::time::timeout(std::time::Duration::from_secs(3), server_task)
                .await
                .expect("server did not exit")
                .expect("server task join failed")
                .expect("server returned error");
        }
    }

    // ---- Test helpers ----

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let mut p = std::env::temp_dir();
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        p.push(format!("{}-{}-{}", prefix, pid, nanos));
        p
    }

    fn git(repo: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(repo)
            .status()
            .expect("failed to run git");
        assert!(status.success(), "git command failed: {:?}", args);
    }

    fn init_git_repo(repo: &Path) {
        std::fs::create_dir_all(repo).unwrap();
        git(repo, &["init"]);
        git(repo, &["config", "user.email", "test@example.com"]);
        git(repo, &["config", "user.name", "Test"]);
        std::fs::write(repo.join("README.md"), "test").unwrap();
        git(repo, &["add", "."]);
        git(repo, &["commit", "-m", "init"]);
    }

    /// Remove git env vars that leak from pre-commit hooks into test subprocesses.
    fn clear_git_env(env: &mut EnvGuard) {
        for key in &[
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ] {
            env.remove(key);
        }
    }

    fn with_isolated_home<T>(f: impl FnOnce(&Path) -> T) -> T {
        let _guard = test_lock().blocking_lock();

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        let out = f(&temp_home);

        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
        out
    }

    // ---- Sync tests ----

    #[test]
    fn add_project_invalid_path_returns_success_false() {
        with_isolated_home(|home| {
            let missing = home.join("does-not-exist");
            let v = add_project_by_path_json(missing.to_string_lossy().as_ref());
            assert_eq!(v["success"].as_bool(), Some(false));
            assert_eq!(v["error"].as_str(), Some("invalid_path"));
        })
    }

    #[test]
    fn add_project_is_idempotent_and_project_id_resolves() {
        with_isolated_home(|home| {
            let repo = home.join("repo");
            init_git_repo(&repo);

            let v1 = add_project_by_path_json(repo.to_string_lossy().as_ref());
            assert_eq!(v1["success"].as_bool(), Some(true));
            let project_id = v1["project_id"].as_str().unwrap().to_string();
            let repo_path = v1["path"].as_str().unwrap().to_string();

            let v2 = add_project_by_path_json(repo.to_string_lossy().as_ref());
            assert_eq!(v2["success"].as_bool(), Some(true));
            assert_eq!(v2["project_id"].as_str(), Some(project_id.as_str()));

            let p = load_project_by_id(&project_id)
                .expect("project should resolve")
                .expect("project should resolve");
            assert_eq!(p.path, repo_path);
        })
    }

    #[test]
    fn list_projects_contains_registered_project() {
        with_isolated_home(|home| {
            let repo = home.join("repo");
            init_git_repo(&repo);

            let v = add_project_by_path_json(repo.to_string_lossy().as_ref());
            let project_id = v["project_id"].as_str().unwrap().to_string();

            let list = list_projects_json(None);
            assert_eq!(list["success"].as_bool(), Some(true));
            let projects = list["projects"].as_array().unwrap();
            assert!(projects
                .iter()
                .any(|p| p["project_id"].as_str() == Some(&project_id)));
        })
    }

    #[test]
    fn add_project_non_git_repo_returns_success_false() {
        with_isolated_home(|home| {
            let dir = home.join("not-a-repo");
            std::fs::create_dir_all(&dir).unwrap();

            let v = add_project_by_path_json(dir.to_string_lossy().as_ref());
            assert_eq!(v["success"].as_bool(), Some(false));
            assert_eq!(v["error"].as_str(), Some("not_git_repo"));
        })
    }

    #[test]
    fn create_task_unknown_project_returns_success_false() {
        with_isolated_home(|_home| {
            let v = create_task_json(&CreateTaskParams {
                project_id: "deadbeef".to_string(),
                name: "task".to_string(),
            });
            assert_eq!(v["success"].as_bool(), Some(false));
            assert_eq!(v["error"].as_str(), Some("project_not_found"));
        })
    }

    #[test]
    fn create_task_and_list_tasks_only_returns_active() {
        with_isolated_home(|home| {
            let repo = home.join("repo");
            init_git_repo(&repo);

            let add = add_project_by_path_json(repo.to_string_lossy().as_ref());
            let project_id = add["project_id"].as_str().unwrap().to_string();

            let created = create_task_json(&CreateTaskParams {
                project_id: project_id.clone(),
                name: "MCP Task".to_string(),
            });
            assert_eq!(created["success"].as_bool(), Some(true));
            let task_id = created["task"]["task_id"].as_str().unwrap().to_string();
            let worktree_path = created["task"]["worktree_path"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(std::path::Path::new(&worktree_path).exists());

            let list = list_tasks_json(&project_id, None);
            assert_eq!(list["success"].as_bool(), Some(true));
            let tasks_arr = list["tasks"].as_array().unwrap();
            assert!(tasks_arr
                .iter()
                .any(|t| t["task_id"].as_str() == Some(task_id.as_str())));

            // Archive task and ensure list_tasks_json doesn't include it (active only)
            tasks::archive_task(&project_id, &task_id).unwrap();
            let list2 = list_tasks_json(&project_id, None);
            assert_eq!(list2["success"].as_bool(), Some(true));
            let tasks_arr2 = list2["tasks"].as_array().unwrap();
            assert!(!tasks_arr2
                .iter()
                .any(|t| t["task_id"].as_str() == Some(task_id.as_str())));
        })
    }

    #[test]
    fn list_projects_query_filters_correctly() {
        with_isolated_home(|home| {
            let repo_alpha = home.join("alpha-project");
            init_git_repo(&repo_alpha);
            let repo_beta = home.join("beta-service");
            init_git_repo(&repo_beta);

            add_project_by_path_json(repo_alpha.to_string_lossy().as_ref());
            add_project_by_path_json(repo_beta.to_string_lossy().as_ref());

            // No filter → both projects
            let all = list_projects_json(None);
            assert_eq!(all["projects"].as_array().unwrap().len(), 2);

            // Filter "alpha" → only alpha
            let filtered = list_projects_json(Some("alpha"));
            let projects = filtered["projects"].as_array().unwrap();
            assert_eq!(projects.len(), 1);
            assert!(projects[0]["path"].as_str().unwrap().contains("alpha"));

            // Case-insensitive: "BETA" → only beta
            let filtered = list_projects_json(Some("BETA"));
            let projects = filtered["projects"].as_array().unwrap();
            assert_eq!(projects.len(), 1);
            assert!(projects[0]["path"].as_str().unwrap().contains("beta"));

            // No match → empty
            let filtered = list_projects_json(Some("nonexistent"));
            assert_eq!(filtered["projects"].as_array().unwrap().len(), 0);
        })
    }

    #[test]
    fn list_tasks_returns_error_for_unknown_project() {
        with_isolated_home(|_home| {
            let v = list_tasks_json("nonexistent-hash", None);
            assert_eq!(v["success"].as_bool(), Some(false));
            assert_eq!(v["error"].as_str(), Some("project_not_found"));
        })
    }

    #[test]
    fn list_tasks_query_filters_by_name() {
        with_isolated_home(|home| {
            let repo = home.join("repo");
            init_git_repo(&repo);

            let add = add_project_by_path_json(repo.to_string_lossy().as_ref());
            let project_id = add["project_id"].as_str().unwrap().to_string();

            create_task_json(&CreateTaskParams {
                project_id: project_id.clone(),
                name: "Auth Login".to_string(),
            });
            create_task_json(&CreateTaskParams {
                project_id: project_id.clone(),
                name: "Dashboard UI".to_string(),
            });

            // No filter → both created tasks plus the auto-created Local task
            let all = list_tasks_json(&project_id, None);
            assert_eq!(all["tasks"].as_array().unwrap().len(), 3);

            // Filter "dashboard" → only dashboard task
            let filtered = list_tasks_json(&project_id, Some("dashboard"));
            let tasks = filtered["tasks"].as_array().unwrap();
            assert_eq!(tasks.len(), 1);
            assert_eq!(tasks[0]["name"].as_str(), Some("Dashboard UI"));

            // Case-insensitive: "AUTH" → only auth task
            let filtered = list_tasks_json(&project_id, Some("AUTH"));
            let tasks = filtered["tasks"].as_array().unwrap();
            assert_eq!(tasks.len(), 1);
            assert_eq!(tasks[0]["name"].as_str(), Some("Auth Login"));

            // No match → empty
            let filtered = list_tasks_json(&project_id, Some("nonexistent"));
            assert_eq!(filtered["tasks"].as_array().unwrap().len(), 0);
        })
    }

    #[test]
    fn add_project_from_subdirectory_resolves_to_root() {
        with_isolated_home(|home| {
            let repo = home.join("my-repo");
            init_git_repo(&repo);

            let subdir = repo.join("src").join("lib");
            std::fs::create_dir_all(&subdir).unwrap();

            // Register via subdirectory path
            let v = add_project_by_path_json(subdir.to_string_lossy().as_ref());
            assert_eq!(v["success"].as_bool(), Some(true));

            // Returned path should be repo root, not subdirectory
            let returned_path = v["path"].as_str().unwrap();
            assert!(
                !returned_path.ends_with("src/lib"),
                "expected repo root, got subdirectory: {}",
                returned_path
            );

            // Register via root path → same project_id (idempotent)
            let v2 = add_project_by_path_json(repo.to_string_lossy().as_ref());
            assert_eq!(v2["project_id"].as_str(), v["project_id"].as_str());
        })
    }

    #[test]
    fn filter_tools_outside_task_returns_orchestrator_surface() {
        let _guard = test_lock().blocking_lock();

        let mut env = EnvGuard::new();
        env.remove("GROVE_TASK_ID");
        env.remove("GROVE_PROJECT");

        let server = GroveMcpServer::new();
        let tools = filter_tools(server.tool_router.list_all());
        let names: HashSet<String> = tools.into_iter().map(|t| t.name.to_string()).collect();

        // Management tools are visible to the orchestrator.
        for name in [
            "add_project_by_path",
            "list_projects",
            "create_task",
            "list_tasks",
            "edit_note",
            "list_agents",
            "start_chat",
            "send_prompt",
            "chat_status",
            "list_chats",
        ] {
            assert!(
                names.contains(name),
                "expected tool '{}' outside task",
                name
            );
        }
        // In-task tools (including sketch — Studio-worker-exclusive) must NOT appear.
        for name in [
            "status",
            "read_notes",
            "read_review",
            "reply_review",
            "add_comment",
            "complete_task",
            "sketch_read_me",
            "sketch_list",
            "sketch_read",
            "sketch_draw",
            "design_read_me",
            "design_read",
        ] {
            assert!(!names.contains(name), "tool '{}' leaked out of task", name);
        }
    }

    #[test]
    fn filter_tools_inside_task_with_unknown_project_returns_common_only() {
        let _guard = test_lock().blocking_lock();

        let mut env = EnvGuard::new();
        env.set("GROVE_TASK_ID", "task-1");
        env.set("GROVE_PROJECT", "/tmp/unregistered-path");

        let server = GroveMcpServer::new();
        let tools = filter_tools(server.tool_router.list_all());
        let names: HashSet<String> = tools.into_iter().map(|t| t.name.to_string()).collect();

        // Only the always-on in-task pair is visible in this degraded state.
        for name in ["status", "read_notes"] {
            assert!(names.contains(name), "expected '{}' in unknown state", name);
        }
        // Coding-only, Studio-only, and management tools are all hidden.
        for name in [
            "read_review",
            "reply_review",
            "add_comment",
            "complete_task",
            "sketch_read_me",
            "sketch_list",
            "sketch_read",
            "sketch_draw",
            "add_project_by_path",
            "list_projects",
            "create_task",
            "list_tasks",
            "edit_note",
            "list_agents",
            "start_chat",
            "send_prompt",
            "chat_status",
            "list_chats",
        ] {
            assert!(
                !names.contains(name),
                "tool '{}' must be hidden when project is unresolved",
                name
            );
        }
    }

    #[test]
    fn get_instructions_switches_on_task_context() {
        let _guard = test_lock().blocking_lock();

        // Outside task → management instructions
        {
            let mut env = EnvGuard::new();
            env.remove("GROVE_TASK_ID");
            env.remove("GROVE_PROJECT");
            let instr = get_instructions();
            assert!(
                instr.contains("Parallel Task Orchestration"),
                "expected management instructions outside task"
            );
        }

        // Inside task with unregistered project → unknown-task instructions
        {
            let mut env = EnvGuard::new();
            env.set("GROVE_TASK_ID", "task-1");
            env.set("GROVE_PROJECT", "/tmp/unregistered-path");
            let instr = get_instructions();
            assert!(
                instr.contains("Task (unknown type)"),
                "expected unknown-task instructions when project can't be resolved"
            );
        }
    }

    // ---- Async integration tests ----

    #[tokio::test(flavor = "current_thread")]
    async fn mcp_newline_protocol_smoke_test() {
        let _guard = test_lock().lock().await;

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        let repo = temp_home.join("repo");
        init_git_repo(&repo);

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        let add_resp = client
            .call_tool(
                2,
                "add_project_by_path",
                json!({"path": repo.to_string_lossy()}),
            )
            .await;
        let add_text = add_resp["result"]["content"][0]["text"].as_str().unwrap();
        let add_json: serde_json::Value = serde_json::from_str(add_text).unwrap();
        assert_eq!(add_json["success"].as_bool(), Some(true));
        let project_id = add_json["project_id"].as_str().unwrap().to_string();

        let create_resp = client
            .call_tool(
                3,
                "create_task",
                json!({"project_id": project_id, "name": "mcp smoke task"}),
            )
            .await;
        let create_text = create_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        let create_json: serde_json::Value = serde_json::from_str(create_text).unwrap();
        assert_eq!(create_json["success"].as_bool(), Some(true));
        assert!(create_json["task"]["task_id"].as_str().is_some());

        client.shutdown().await;
        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn mcp_management_tools_rejected_inside_task_context() {
        let _guard = test_lock().lock().await;

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        let repo = temp_home.join("repo");
        init_git_repo(&repo);

        env.set("GROVE_TASK_ID", "task-1");
        env.set("GROVE_PROJECT", repo.to_string_lossy().as_ref());

        fn assert_tool_rejected(resp: &serde_json::Value) {
            assert!(
                resp.get("error").is_some(),
                "expected error, got: {}",
                serde_json::to_string(resp).unwrap()
            );
            let err_json = serde_json::to_string(&resp["error"]).unwrap();
            assert!(
                err_json.contains("only available outside a Grove task"),
                "unexpected error: {err_json}"
            );
        }

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        let resp_2 = client
            .call_tool(
                2,
                "add_project_by_path",
                json!({"path": repo.to_string_lossy()}),
            )
            .await;
        assert_tool_rejected(&resp_2);

        let resp_3 = client.call_tool(3, "list_projects", json!({})).await;
        assert_tool_rejected(&resp_3);

        let resp_4 = client
            .call_tool(
                4,
                "create_task",
                json!({"project_id": "deadbeef", "name": "task"}),
            )
            .await;
        assert_tool_rejected(&resp_4);

        let resp_5 = client
            .call_tool(5, "list_tasks", json!({"project_id": "deadbeef"}))
            .await;
        assert_tool_rejected(&resp_5);

        let resp_6 = client
            .call_tool(
                6,
                "edit_note",
                json!({"project_id": "deadbeef", "task_id": "t1", "content": "hello"}),
            )
            .await;
        assert_tool_rejected(&resp_6);

        // New ACP management tools should also be rejected inside task context
        let resp_7 = client.call_tool(7, "list_agents", json!({})).await;
        assert_tool_rejected(&resp_7);

        let resp_8 = client
            .call_tool(8, "start_chat", json!({"project_id": "x", "task_id": "y"}))
            .await;
        assert_tool_rejected(&resp_8);

        let resp_9 = client
            .call_tool(
                9,
                "send_prompt",
                json!({"project_id": "x", "task_id": "y", "chat_id": "z", "text": "hi"}),
            )
            .await;
        assert_tool_rejected(&resp_9);

        let resp_10 = client
            .call_tool(
                10,
                "chat_status",
                json!({"project_id": "x", "task_id": "y", "chat_id": "z"}),
            )
            .await;
        assert_tool_rejected(&resp_10);

        let resp_11 = client
            .call_tool(11, "list_chats", json!({"project_id": "x", "task_id": "y"}))
            .await;
        assert_tool_rejected(&resp_11);

        client.shutdown().await;
        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn mcp_grove_status_returns_full_context() {
        let _guard = test_lock().lock().await;

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        let repo = temp_home.join("repo");
        init_git_repo(&repo);

        env.set("GROVE_TASK_ID", "my-task");
        env.set("GROVE_PROJECT", repo.to_string_lossy().as_ref());
        env.set("GROVE_TASK_NAME", "My Task");
        env.set("GROVE_BRANCH", "feature/my-task");
        env.set("GROVE_TARGET", "main");
        env.set("GROVE_PROJECT_NAME", "test-project");

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        // status should return all task context fields
        let resp = client.call_tool(2, "status", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let status: serde_json::Value = serde_json::from_str(text).unwrap();

        assert_eq!(status["in_grove_task"].as_bool(), Some(true));
        assert_eq!(status["task_id"].as_str(), Some("my-task"));
        assert_eq!(status["task_name"].as_str(), Some("My Task"));
        assert_eq!(status["branch"].as_str(), Some("feature/my-task"));
        assert_eq!(status["target"].as_str(), Some("main"));
        assert_eq!(status["project"].as_str(), Some("test-project"));

        client.shutdown().await;
        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn mcp_execution_tools_roundtrip() {
        let _guard = test_lock().lock().await;

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        let repo = temp_home.join("repo");
        init_git_repo(&repo);

        // Register project — use the canonical path returned by git
        let add = add_project_by_path_json(repo.to_string_lossy().as_ref());
        assert_eq!(add["success"].as_bool(), Some(true));
        let project_id = add["project_id"].as_str().unwrap().to_string();
        let canonical_repo = add["path"].as_str().unwrap().to_string();
        let project_key = workspace::project_hash(&canonical_repo);

        let created = create_task_json(&CreateTaskParams {
            project_id,
            name: "Roundtrip Task".to_string(),
        });
        assert_eq!(created["success"].as_bool(), Some(true));
        let task_id = created["task"]["task_id"].as_str().unwrap().to_string();

        env.set("GROVE_TASK_ID", &task_id);
        env.set("GROVE_PROJECT", &canonical_repo);

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        // --- read_notes: no notes exist → friendly message ---
        let resp = client.call_tool(2, "read_notes", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(text, "No notes yet.");

        // --- read_notes: save notes, then read back ---
        notes::save_notes(&project_key, &task_id, "Remember to add tests").unwrap();
        let resp = client.call_tool(3, "read_notes", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(text, "Remember to add tests");

        // --- add_comment: project-level → success ---
        let resp = client
            .call_tool(
                4,
                "add_comment",
                json!({
                    "comments": [{"comment_type": "project", "content": "Needs more tests"}]
                }),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let add_result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(add_result["created"].as_array().unwrap().len(), 1);
        let comment_id = add_result["created"][0]["comment_id"].as_u64().unwrap();
        assert_eq!(add_result["created"][0]["type"].as_str(), Some("project"));

        // --- add_comment: inline missing file_path → error ---
        let resp = client
            .call_tool(
                5,
                "add_comment",
                json!({
                    "comments": [{"comment_type": "inline", "content": "fix this", "start_line": 1}]
                }),
            )
            .await;
        assert!(
            resp.get("error").is_some(),
            "expected error for inline comment without file_path, got: {}",
            serde_json::to_string(&resp).unwrap()
        );

        // --- read_review: returns the created comment ---
        let resp = client.call_tool(6, "read_review", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let review: serde_json::Value = serde_json::from_str(text).unwrap();
        let own = &review["reviews"][0];
        assert_eq!(review["reviews"].as_array().unwrap().len(), 1);
        assert_eq!(own["scope"].as_str(), Some("current"));
        assert_eq!(own["project_id"].as_str(), Some(project_key.as_str()));
        assert_eq!(own["open_count"].as_u64(), Some(1));
        assert_eq!(
            own["comments"][0]["content"].as_str(),
            Some("Needs more tests")
        );
        assert_eq!(own["comments"][0]["type"].as_str(), Some("project"));

        // --- reply_review: reply to existing comment → success ---
        let resp = client
            .call_tool(
                7,
                "reply_review",
                json!({
                    "replies": [{"comment_id": comment_id, "message": "Done, added tests"}]
                }),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let reply_result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(reply_result["replies"][0]["success"].as_bool(), Some(true));

        // --- reply_review: empty replies → error ---
        let resp = client
            .call_tool(8, "reply_review", json!({"replies": []}))
            .await;
        assert!(
            resp.get("error").is_some(),
            "expected error for empty replies array"
        );

        // --- reply_review: nonexistent comment → error ---
        let resp = client
            .call_tool(
                9,
                "reply_review",
                json!({"replies": [{"comment_id": 9999, "message": "hello"}]}),
            )
            .await;
        assert!(
            resp.get("error").is_some(),
            "expected error for reply to nonexistent comment"
        );

        // --- linked project: its Local Task review joins read_review ---
        let linked_repo = temp_home.join("linked-repo");
        init_git_repo(&linked_repo);
        let add = add_project_by_path_json(linked_repo.to_string_lossy().as_ref());
        assert_eq!(add["success"].as_bool(), Some(true));
        let linked_key = workspace::project_hash(add["path"].as_str().unwrap());
        tasks::replace_linked_project_ids(
            &project_key,
            &task_id,
            std::slice::from_ref(&linked_key),
        )
        .unwrap();

        let resp = client.call_tool(10, "read_review", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let review: serde_json::Value = serde_json::from_str(text).unwrap();
        let groups = review["reviews"].as_array().unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[1]["scope"].as_str(), Some("linked"));
        assert_eq!(groups[1]["project_id"].as_str(), Some(linked_key.as_str()));
        assert_eq!(groups[1]["comments"].as_array().unwrap().len(), 0);

        // --- add_comment / reply_review with a linked project_id ---
        let resp = client
            .call_tool(
                11,
                "add_comment",
                json!({
                    "comments": [{"comment_type": "project", "content": "Linked note", "project_id": linked_key}]
                }),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let add_result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(
            add_result["created"][0]["project_id"].as_str(),
            Some(linked_key.as_str())
        );
        let linked_comment_id = add_result["created"][0]["comment_id"].as_u64().unwrap();

        let resp = client
            .call_tool(
                12,
                "reply_review",
                json!({
                    "replies": [{"comment_id": linked_comment_id, "project_id": linked_key, "message": "Ack"}]
                }),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let reply_result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(reply_result["replies"][0]["success"].as_bool(), Some(true));

        // Stored on the linked project's Local Task, not on this task.
        let linked_data = comments::load_comments(&linked_key, tasks::LOCAL_TASK_ID).unwrap();
        assert_eq!(linked_data.comments.len(), 1);
        assert_eq!(linked_data.comments[0].content, "Linked note");
        assert_eq!(linked_data.comments[0].replies.len(), 1);
        let own_data = comments::load_comments(&project_key, &task_id).unwrap();
        assert_eq!(own_data.comments.len(), 1);

        // --- unrelated project_id → rejected ---
        let resp = client
            .call_tool(
                13,
                "add_comment",
                json!({
                    "comments": [{"comment_type": "project", "content": "x", "project_id": "0000000000000000"}]
                }),
            )
            .await;
        assert!(
            resp.get("error").is_some(),
            "expected error for unrelated project_id, got: {}",
            serde_json::to_string(&resp).unwrap()
        );

        client.shutdown().await;
        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
    }

    /// Env vars point to a project/task that was never registered or created.
    /// Write operations (add_comment, reply_review) must reject with clear errors.
    /// Read operations (read_notes, read_review) degrade gracefully.
    #[tokio::test(flavor = "current_thread")]
    async fn mcp_execution_tools_with_nonexistent_task() {
        let _guard = test_lock().lock().await;

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        // Point to a directory that exists but was never registered as a project.
        // GROVE_TASK_ID refers to a task that was never created.
        let fake_project = temp_home.join("not-a-project");
        std::fs::create_dir_all(&fake_project).unwrap();
        env.set("GROVE_TASK_ID", "ghost-task");
        env.set("GROVE_PROJECT", fake_project.to_string_lossy().as_ref());

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        fn assert_error_contains(resp: &serde_json::Value, expected: &str) {
            assert!(
                resp.get("error").is_some(),
                "expected error, got: {}",
                serde_json::to_string(resp).unwrap()
            );
            let err_json = serde_json::to_string(&resp["error"]).unwrap();
            assert!(
                err_json.contains(expected),
                "expected error containing '{}', got: {}",
                expected,
                err_json
            );
        }

        // read_notes: no data on disk → graceful message, not a crash
        let resp = client.call_tool(2, "read_notes", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(text, "No notes yet.");

        // read_review: no data on disk → graceful message
        let resp = client.call_tool(3, "read_review", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(text, "No code review comments yet.");

        // reply_review: project not registered → rejected
        let resp = client
            .call_tool(
                4,
                "reply_review",
                json!({"replies": [{"comment_id": 1, "message": "hi"}]}),
            )
            .await;
        assert_error_contains(&resp, "Project not found");

        // add_comment: project not registered → rejected (no orphan data)
        let resp = client
            .call_tool(
                5,
                "add_comment",
                json!({
                    "comments": [{"comment_type": "project", "content": "orphan comment"}]
                }),
            )
            .await;
        assert_error_contains(&resp, "Project not found");

        // --- Now register project but DON'T create the task ---
        let repo = temp_home.join("real-repo");
        init_git_repo(&repo);
        let add = add_project_by_path_json(repo.to_string_lossy().as_ref());
        let canonical_repo = add["path"].as_str().unwrap().to_string();
        env.set("GROVE_PROJECT", &canonical_repo);
        // GROVE_TASK_ID still points to "ghost-task" which doesn't exist

        // add_comment: project exists but task doesn't → rejected
        let resp = client
            .call_tool(
                6,
                "add_comment",
                json!({
                    "comments": [{"comment_type": "project", "content": "orphan comment"}]
                }),
            )
            .await;
        assert_error_contains(&resp, "Task not found");

        // reply_review: project exists but task doesn't → rejected
        let resp = client
            .call_tool(
                7,
                "reply_review",
                json!({"replies": [{"comment_id": 1, "message": "hi"}]}),
            )
            .await;
        assert_error_contains(&resp, "Task not found");

        client.shutdown().await;
        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
    }

    /// grove_edit_note: management tool roundtrip — write notes, read back via worker context.
    #[tokio::test(flavor = "current_thread")]
    async fn mcp_edit_note_roundtrip() {
        let _guard = test_lock().lock().await;

        let temp_home = unique_temp_dir("grove-mcp-home");
        std::fs::create_dir_all(&temp_home).unwrap();

        let mut env = EnvGuard::new();
        env.set("HOME", temp_home.to_string_lossy().as_ref());
        clear_git_env(&mut env);

        let repo = temp_home.join("repo");
        init_git_repo(&repo);

        // --- Management phase: outside task context ---
        env.remove("GROVE_TASK_ID");
        env.remove("GROVE_PROJECT");

        // Register project and create task
        let add = add_project_by_path_json(repo.to_string_lossy().as_ref());
        assert_eq!(add["success"].as_bool(), Some(true));
        let project_id = add["project_id"].as_str().unwrap().to_string();
        let canonical_repo = add["path"].as_str().unwrap().to_string();

        let created = create_task_json(&CreateTaskParams {
            project_id: project_id.clone(),
            name: "Note Test Task".to_string(),
        });
        assert_eq!(created["success"].as_bool(), Some(true));
        let task_id = created["task"]["task_id"].as_str().unwrap().to_string();

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        // edit_note: project not found → error
        let resp = client
            .call_tool(
                2,
                "edit_note",
                json!({"project_id": "nonexistent", "task_id": &task_id, "content": "x"}),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(result["success"].as_bool(), Some(false));
        assert_eq!(result["error"].as_str(), Some("project_not_found"));

        // edit_note: task not found → error
        let resp = client
            .call_tool(
                3,
                "edit_note",
                json!({"project_id": &project_id, "task_id": "ghost", "content": "x"}),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(result["success"].as_bool(), Some(false));
        assert_eq!(result["error"].as_str(), Some("task_not_found"));

        // edit_note: success
        let resp = client
            .call_tool(
                4,
                "edit_note",
                json!({
                    "project_id": &project_id,
                    "task_id": &task_id,
                    "content": "## Task Spec\nImplement feature X"
                }),
            )
            .await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let result: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(result["success"].as_bool(), Some(true));
        assert_eq!(result["task_id"].as_str(), Some(task_id.as_str()));
        assert_eq!(result["content_length"].as_u64(), Some(32));

        client.shutdown().await;

        // --- Worker phase: switch to task context, read back ---
        env.set("GROVE_TASK_ID", &task_id);
        env.set("GROVE_PROJECT", &canonical_repo);

        let mut client = McpTestClient::start().await;
        client.handshake().await;

        let resp = client.call_tool(2, "read_notes", json!({})).await;
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(text, "## Task Spec\nImplement feature X");

        client.shutdown().await;
        drop(env);
        let _ = std::fs::remove_dir_all(&temp_home);
    }
}
