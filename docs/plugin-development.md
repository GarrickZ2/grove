# Grove Plugins — Developer Guide

A Grove plugin is a folder with a `plugin.json` manifest. It can contribute a
**panel**, a **sidebar page**, **skills**, an **MCP server**, and/or a **node
backend**, and reads context + persists data through a **typed SDK**.

`docs/plugin.schema.json` is the manifest's JSON Schema. Point `"$schema"` at it
for completion in your editor. An agent working on a plugin starts at `AGENTS.md`.

## Quick start

**Extensions → Add → Plugin → Create new** → name it → pick a folder, or from
a terminal `grove ext plugin new <name>`. Grove scaffolds a vite + TypeScript
project and registers it as a *dev* plugin. Then:

```
npm install      # install dev deps
npm run dev      # watch + rebuild panel AND server/backend — hit Reload in the panel
npm run build    # clean production build (panel + any server/backend)
npm run publish  # build + verify + package <name>-<version>.zip, ready to ship
```

`npm run publish` (or `make publish`) is the last step before distribution: it
checks every declared entry is built, then zips the install-only files
(`plugin.json` + `dist/` + `skills/` + `docs/`) into `<name>-<version>.zip` —
drop that into Grove → Extensions → Add → Plugin → Local package (or
`grove ext plugin install <name>-<version>.zip`). For a git install,
just commit `dist/`. The panel entry is `dist/index.html`.

> **Node 24+ required for backends.** A plugin that ships an MCP server or a
> node backend runs with manifest-derived runtime access. Scoped permissions use
> Node's Permission Model (stable in node 24); `exec` grants full machine trust.
> Grove **refuses to launch** such a process on older node. Pure-panel plugins
> have no node requirement (they run in the browser).

From the plugin folder, `grove ext plugin …` covers the rest of the loop:
`restart` picks up a rebuilt backend or MCP server, `status` shows whether it
runs with its recent log, `sdk update` refreshes `src/grove-sdk/`, and `approve`
lets it take effect (it asks you to confirm, so run it yourself rather than
from an agent). `grove ext plugin --help` lists every command.

## Anatomy

```
my-plugin/
├── plugin.json          # manifest
├── package.json · vite.config.ts · Makefile · tsconfig.json
├── index.html           # vite entry
├── src/
│   ├── main.ts          # your panel UI
│   ├── shared.ts        # types/constants shared by panel + MCP/backend
│   └── grove-sdk/       # vendored SDK — refresh via Extensions → your plugin → Manage → Update SDK
│       ├── index.ts     # panel SDK     → import { grove } from "./grove-sdk"
│       ├── host.ts      # workspace, sessions, Buddies, shared by all three
│       ├── mcp.ts       # MCP SDK       → import { grove } from "./grove-sdk/mcp"
│       └── backend.ts   # backend SDK   → import { … } from "./grove-sdk/backend"
├── dist/                # built, shipped output
├── skills/              # each subfolder with a SKILL.md → a Grove skill
└── docs/
```

## Manifest (`plugin.json`)

```jsonc
{
  "name": "my-plugin",
  "version": "0.1.0",
  "icon": "icon.png",
  "permissions": ["storage:read", "storage:write", "project:read"],
  "contributes": {
    "panel":   { "title": "My Plugin", "entry": "dist/index.html", "side": "right", "shortcut": "Mod+Alt+p" },
    "sidebar": { "title": "My Plugin", "entry": "dist/index.html" },
    "mcp":     { "command": "node", "args": ["dist/server.js"], "env": { "FOO": "bar" } },
    "backend": { "command": "node", "args": ["dist/backend.js"] }
  }
}
```

- **icon** *(optional)* — a square image shipped in the plugin (`"icon.png"`,
  `"assets/icon.svg"`; served via `/asset`) or an emoji (`"🧩"`). Shown in the
  sidebar, panel tab, and plugin list. Omit for a default puzzle glyph.
- **permissions** — what the SDK / node processes are allowed to do (see
  *Permissions*).
- **contributes.panel** — a workspace panel (task-scoped). `side`: `"left"`
  (aux) or `"right"` (info) column in IDE Layout. `shortcut`: optional default
  keybinding, user-reconfigurable in Settings → Shortcuts.
- **contributes.sidebar** — a top-level page (app-scoped).
- **contributes.mcp** — a stdio MCP server exposing tools to the **AI agent**.
- **contributes.backend** — a node process that can serve a panel, subscribe to
  Grove events, run workflows, or implement a Connect Provider. Independent of
  `mcp`: ship either, both, or neither.
- **contributes.connectProviders** — optional IM Provider metadata. It requires
  `contributes.backend` and the `connect:provider` permission; it does not start
  another process.
- **contributes.promptMiddleware** — optional `submit` and/or `dispatch` Prompt
  hooks. Uses the same backend process; requires `prompt:middleware`.
- **contributes.quotaMiddleware** — answers Agent quota requests before Grove's
  own sources. Uses the same backend process; requires `agent:quota`. See
  [Quota middleware](#quota-middleware).
- **contributes.modelMiddleware** — shapes how an Agent's model list is shown
  in Grove's model pickers: names, descriptions, badges, a meter, styles,
  hidden, disabled and order. Uses the same backend process; requires
  `agent:models`. See [Model middleware](#model-middleware).
- **contributes.agentEnv** — sets environment variables when a local Agent
  starts, such as a proxy base URL. Uses the same backend process; requires
  `agent:env`. See [Agent environment](#agent-environment).
- **contributes.agents** — Agents you add to the Agent Marketplace, each
  written as an ACP registry entry. JSON only; no permission or backend. See
  [Agents in the Marketplace](#agents-in-the-marketplace).
- **contributes.customAgents** — Custom Agents: a program in your plugin
  folder, or an Agent reached at a WebSocket URL, whose sign-in headers your
  backend supplies. See [Custom Agents and presets](#custom-agents-and-presets).
- **contributes.presets** — read-only presets: an Agent with settings and
  instructions. JSON only. See [Custom Agents and presets](#custom-agents-and-presets).
- **contributes.metaTypes** — how metadata you attach to Prompts renders. JSON
  only; see [Prompt metadata](#prompt-metadata).

`contributes.backend` also declares its [lifecycle](#backend-lifecycle).

## Reaching the rest of Grove

These calls work the same from a panel, a backend and an MCP server. Grove
checks each one's permission on the server.

```ts
const projects = await grove.workspace.projects();        // workspace:read
const tasks = await grove.workspace.tasks(projects[0].id); // workspace:read

await grove.sessions.list(projectId, taskId);             // sessions:read
await grove.sessions.read(sessionId, { limit: 20 });      // sessions:read
await grove.sessions.search("timeout", { projectId });    // sessions:read
await grove.sessions.send({                               // sessions:write
  projectId, taskId, chatId,
  text: "Look at this headline",
});

const buddies = await grove.buddies.list();               // buddies:read
await grove.buddies.send({ buddyId, text: "Morning" });   // buddies:write

await grove.routines.list(buddyId);                       // buddies:read
await grove.groups.send(groupId, "Status?");              // buddies:write

await grove.memory.list(projectId, { query: "auth" });    // memory:read
await grove.memory.read(projectId, entityId);             // memory:read
await grove.memory.appendLog({                            // memory:write
  projectId, taskId, title: "Decision", description: "…",
});

await grove.notes.read(projectId, taskId);                // notes:read
await grove.notes.write(projectId, taskId, "# Notes");    // notes:write
await grove.review.list(projectId, taskId);               // review:read

await grove.view.list();                                  // view:list
await grove.agents.models("claude-acp");                  // agents:read
await grove.interaction.askForm({ ... });                 // ui:interact
```

| Call | Notes |
|---|---|
| `sessions.send` | Starts the Session if it is not running and queues while it is busy. Shows as coming from your plugin. |
| `buddies.send` | Goes to the Buddy's active Session, resolved at each call, so don't store its Session id. |
| `sessions.read` | Pages through messages. Grove's own envelopes are removed. |
| `memory.appendLog` | Logs are raw material: Grove's organizer turns them into memories later. Agents can see this content. |
| `notes.write` | Replaces the whole note. Read it first and write back the result. |
| `agents.models` | `{ agent, models: [{ id, name, description? }], current }` as the Agent's last session reported them. Use it to turn a model id (as in a quota request) into its name. Empty until the Agent has run once. |

`grove.chat` stays available for "the chat in this panel's task", and needs only
`chat:read` / `chat:write`. Use `grove.sessions` to reach anything else.

### Viewpoints

One Grove can be open in a desktop window, a browser tab and a phone at once, so
there is no single current view. `grove.view.list()` returns every open window,
focused first:

```ts
const viewpoints = await grove.view.list();
// [{ surfaceId, device: { id, name, client }, focused, visible, lastActiveAt,
//    page, projectId, taskId, chatId, panel }, ...]
```

`client` is `desktop`, `web` or `phone`. Device names come from how that client
signed in; a local window with no sign-in is `This computer`. A window that stops
reporting drops out within 90 seconds. `panel` is reserved and is `null` today.

A panel can also ask about its own window with `grove.view.current()`, which
needs no permission.

### Forms

`grove.interaction.askForm` shows the same form an agent gets from `ask_form`, in
every Grove surface. The Session must be running. The answers arrive as that
Session's next Prompt.

```ts
await grove.interaction.askForm({
  projectId, taskId, chatId,
  title: "Size the order",
  questions: [{
    type: "single_choice", id: "size", title: "Shares",
    options: [{ id: "100", label: "100" }, { id: "500", label: "500" }],
  }],
});
```

Question types are `single_choice`, `multi_choice`, `text` and `textarea`.

### Prompt metadata

Attach structured data to a Prompt with `meta`. Grove builds the `<grove-meta>`
envelope, stamps your plugin as its source and prefixes the type with your
plugin's namespace.

```ts
await grove.sessions.send({
  projectId, taskId, chatId,
  text: "Earnings came in low",
  meta: [{
    type: "stock-alert",
    data: { symbol: "AAPL", change: "-4.2%", price: 187.5 },
    prompt: "Attached: an AAPL price alert.",
  }],
});
```

`prompt` is what the agent reads, and what surfaces without a template show.
Render the rest with JSON in the manifest:

```jsonc
"contributes": {
  "metaTypes": [{
    "type": "stock-alert",
    "display": "card",            // pill | card | hidden
    "template": {
      "icon": "📈",
      "title": "{{symbol}} {{change}}",
      "subtitle": "{{headline}}",
      "badge": { "text": "{{rating}}", "tone": "warning" },
      "fields": [{ "label": "Price", "value": "{{price}}" }]
    }
  }]
}
```

Templates fill `{{key}}` from `data` as plain text and cannot run code. `tone` is
one of `neutral`, `success`, `warning`, `error`, `info`. `hidden` shows nothing
and leaves the data for the agent. Metadata renders in user messages; Grove does
not parse tags out of agent replies.

Text in `text` and `prompt` cannot create an envelope: Grove makes any
`<grove-meta>` in it inert, so passing on outside content is safe in that sense.
It is still content an agent will read, so treat it as untrusted.

## Panel SDK — `grove` (typed)

Import from `src/grove-sdk` in your panel code. Every call is a typed Promise.
The panel runs in a **fully isolated** sandboxed iframe (opaque origin) — it
cannot touch Grove or the filesystem except through this SDK.

```ts
import { grove } from "./grove-sdk";

const info = await grove.host.getInfo();
// { projectId, projectName, projectType: "repo"|"studio"|null, taskId }
```

### Storage — three scopes, KV + files

Each scope (`global` / `project` / `task`) has both a KV store (auto-JSON) and
file operations. Requires `storage:read` / `storage:write`.

```ts
// KV (the easy path)
await grove.storage.global.set("apiKey", "sk-…");   // cross-project
const key = await grove.storage.global.get<string>("apiKey");
await grove.storage.project.set("config", { theme: "dark" });  // this project
await grove.storage.task.set("draft", { body: "…" });          // this task only

// Files (when you need paths, binary, or listing)
await grove.storage.project.writeFile("cache/index.json", JSON.stringify(x));
const text  = await grove.storage.project.readFile("cache/index.json"); // string | null
const names = await grove.storage.project.list("cache");               // { name, isDir }[]
await grove.storage.task.writeBytes("thumb.png", bytes);               // Uint8Array
```

| Scope | Lives as long as | Use for |
|---|---|---|
| `global` | the plugin is installed | user prefs, auth tokens |
| `project` | the project exists | config, index caches |
| `task` | the task exists | drafts, transient state |

### Project files — read the current task

`project:read`, workspace panel only. Read-only.

```ts
const src = await grove.project.readFile("src/main.rs");   // string | null
const dir = await grove.project.list("src");               // { name, isDir }[]
```

### Chat — list sessions & inject prompts

Workspace panels only. The host scopes every call to **this panel's task** — a
plugin can't drive another task's agent.

```ts
// chat:read — the task's chat sessions, and which one the user has focused.
const chats = await grove.chat.list();          // ChatInfo[] {id,title,agent}
const active = grove.chat.activeChatId();        // string | null (read at call time)

// chat:write — inject a user prompt into a chat's agent (spawns the session on
// demand). It appears in the chat as a message from your plugin.
if (active) await grove.chat.sendPrompt({ chatId: active, text: "run the tests" });
```

> `chat:write` lets the plugin *drive the AI*; `chat:read` lets it *observe the
> AI's activity* (see `grove:radio` under Events). Both are flagged high-risk.

### exec — run a command (high-risk)

Stream a command's output from the task's working directory. Requires the
`exec` permission.

```ts
for await (const ev of grove.exec("go", ["test", "./..."])) {
  if (ev.type === "stdout") console.log(ev.line);
  else if (ev.type === "exit") console.log("exit", ev.code);
}
```

> `exec` is the **nuclear** permission: a spawned OS process is unsandboxable,
> so granting it is effectively full machine trust. Grove locks the working
> directory to the task root and caps runtime, but those are guardrails, not a
> security boundary. Use it only when you must.

### Backend — call your node process

If the plugin contributes a backend, the panel calls its methods:

```ts
const result = await grove.backend.invoke<{ rows: number }>("query", { sql: "…" });
```

### Theme and Orbit tokens

The SDK applies Grove's current look to your `:root` automatically and keeps
it live on every theme switch:

| On your page | What it is |
|---|---|
| `--color-bg`, `--color-text`, `--color-text-muted`, `--color-border`, `--color-highlight`, … | the theme palette (unchanged since the first SDK) |
| `--o-*` (same names as Grove's own `orbit/tokens.css`) | the Orbit design tokens, resolved by Grove from the live document |
| `<html data-grove-theme="light\|dark">` | the theme's mode |

The Orbit tokens:

| Group | Tokens |
|---|---|
| Surfaces & text | `--o-bg`, `--o-text`, `--o-muted`, `--o-group` (card fill), `--o-code`, `--o-frost`, `--o-track` |
| Lines & states | `--o-border`, `--o-border-strong`, `--o-hover`, `--o-selected`, `--o-ring-selected` |
| Accent & status | `--o-accent`, `--o-accent-soft`, `--o-success`, `--o-warn`, `--o-error`, `--o-info` |
| Buttons | `--o-ink` / `--o-on-ink` (primary = ink fill), `--o-on-accent` |
| Elevation | `--o-shadow`, `--o-shadow-1` (cards), `--o-shadow-2` (popovers) |
| Radii | `--o-radius-xs` 6 · `--o-radius-sm` 7 · `--o-radius` 8 · `--o-radius-md` 10 · `--o-radius-lg` 12 |
| Type | `--o-font-sans` (Grove's UI font), `--o-font-mono` |
| Motion | `--o-ease-out`, `--o-ease-pop`, `--o-ease-slide`, `--o-ease-toggle`, `--o-ease-draw`, `--o-ease-reflow`, `--o-dur-fast`, `--o-dur-*`, `--o-stagger` |

The tokens derive from the active theme, so a plugin styled only with `--o-*`
looks native in every theme:

```css
body { margin: 0; font: 13px/1.5 var(--o-font-sans); background: var(--o-bg); color: var(--o-text); }
.card { border: 1px solid var(--o-border); border-radius: var(--o-radius-lg);
        background: var(--o-group); box-shadow: var(--o-shadow-1); }
.row:hover { background: var(--o-hover); }
.row.is-selected { background: var(--o-selected); }
.btn-primary { background: var(--o-ink); color: var(--o-on-ink); border-radius: var(--o-radius); }
```

The same values in code:

```ts
grove.theme.getColors();     // ThemeColors | null — the --color-* palette
grove.theme.isLight();       // boolean
grove.theme.getTokens();     // { "--o-bg": "#fff", "--o-radius": "8px", ... }
const off = grove.theme.onChange((t) => {
  // t: { id, isLight, colors, tokens } — fires on every theme change
  chart.setDark(!t.isLight);
});
```

Token values are self-contained (`var()` references already substituted);
colours can be `color-mix(...)` expressions, which every engine Grove runs on
supports.

**Compatibility**

- *Old plugin, new Grove.* An SDK vendored before this change still gets
  `id` / `isLight` / `colors` exactly as before and ignores the new fields. It
  doesn't get `--o-*`; run **Update SDK** and rebuild to opt in.
- *New plugin, older Grove.* A Grove that doesn't send `tokens` makes
  `getTokens()` return `{}`. The
  SDK ships a fallback stylesheet that derives every `--o-*` token from
  `--color-*` the same way Grove does, so `var(--o-*)` styles still render. The
  fallback is the first `<style>` in `<head>`, so your own CSS can override it;
  the host's resolved values (inline on `:root`) override both.
- The scaffolded starter (`src/main.ts`) is styled this way: Orbit card,
  button and empty-state styles on the `--o-*` tokens.

### Navigation — open your page or Settings

`grove.navigate(target)` moves Grove to one of two places and resolves
`{ ok: true }` once it has:

```ts
// Your own top-level page (needs contributes.sidebar), e.g. a panel's
// "Open full view" button.
await grove.navigate({ to: "plugin-page" });

// Grove's Settings, optionally at a section.
await grove.navigate({ to: "settings" });
await grove.navigate({ to: "settings", section: "appearance" });
```

| Target | Opens | Notes |
|---|---|---|
| `{ to: "plugin-page" }` | This plugin's `contributes.sidebar` page | Always your own plugin: the host takes the id from your frame, never from the call |
| `{ to: "settings", section? }` | Settings | `section`: `agents`, `general`, `appearance`, `notifications`, `shortcuts`, `worktrees`, `voice`, `avoice`, `providers`, `system` |

Failures reject with a `GroveError`, so branch on `code`:

```ts
try {
  await grove.navigate({ to: "plugin-page" });
} catch (e) {
  if (e instanceof GroveError && e.code === "not_found") {
    // This plugin has no page (no contributes.sidebar).
  }
}
```

| `code` | When |
|---|---|
| `bad_request` | Unknown `to`, or a `section` Settings doesn't have |
| `not_found` | `plugin-page` but the plugin has no page |
| `forbidden` | The frame isn't on screen (a background tab, a hidden window): a plugin can only navigate while the user is looking at it |
| `unavailable` | The surface has no app shell to navigate (shouldn't happen in the web or desktop app) |
| `unknown_method` | Grove is older than this API |

Grove opens the page or the Settings section directly. Settings also accepts
the older section ids (`terminal`, `layout`, `autolink`, `indexing`,
`browserControl`, `chat`) and lands where they live now.

Navigation is panel-only: the MCP and backend sides of the SDK don't have it.

### Utilities

`grove.util.uuid()` returns a collision-free UUID (wraps `crypto.randomUUID()`).
Available identically on the panel and MCP/backend sides — don't hand-roll one
from `Date.now()`/`Math.random()`.

### Sharing code between panel and server

The panel (browser build) and a server (node build) are separate bundles, but
they can `import` the same source. Put shared **types and constants** in
`src/shared.ts` and import from both — define them once instead of copy-pasting:

```ts
// src/shared.ts
export const STATE_KEY = "state";
export interface PluginState { count: number }

// src/main.ts (panel)            // src/server.ts (MCP)
import { STATE_KEY, type PluginState } from "./shared";
const s = await grove.storage.global.get<PluginState>(STATE_KEY);
```

The scaffold ships a `src/shared.ts` wired into `src/main.ts` as a starting point.

## MCP SDK — same `grove` API

Your MCP server uses the **same `grove` API** as the panel (from
`src/grove-sdk/mcp`) — identical shape, transport hidden.

```ts
import { grove } from "./grove-sdk/mcp";

const info  = await grove.host.getInfo();   // + taskName, branch
const src   = await grove.project.readFile("src/main.rs");
await grove.storage.global.set("token", "…");
```

### Real filesystem — `grove.paths`

The MCP server is a **host process with real filesystem access**, so for
anything heavier — a SQLite db, appended writes, search — use `grove.paths.*`
(raw dirs) with native Node libraries:

```ts
import { grove } from "./grove-sdk/mcp";
import { DatabaseSync } from "node:sqlite";      // built-in — no native addon
import { appendFile } from "node:fs/promises";
import { join } from "node:path";

// A SQLite db in your global storage scope:
const db = new DatabaseSync(join(grove.paths.storage.global, "data.sqlite"));

// Incremental write (no full rewrite):
await appendFile(join(grove.paths.storage.global, "log.ndjson"), line + "\n");
```

`grove.paths` = `{ storage: { global, project, task }, project, plugin }`.
(The **panel** has no equivalent — it's an isolated iframe; do heavy data work
in the MCP server or backend, and have the panel read results via the SDK.)

Prefer Node's built-in **`node:sqlite`** over native addons like
`better-sqlite3`: the permission model blocks native addons by default, and the
built-in needs no `--allow-addons`. Running external tools (ripgrep, git) needs
the `exec` permission; plain fs does not.

### Testing a server offline

The SDK reads its context from the `GROVE_CONTEXT` env var that Grove injects.
To run a server **without launching Grove**, set it yourself — point storage at
a scratch dir and pipe a JSON-RPC line in:

```sh
export GROVE_CONTEXT='{"storage":{"global":"/tmp/p","project":null,"task":null},"projectDir":"'"$PWD"'","pluginDir":"'"$PWD"'","projectId":null,"taskId":null}'
echo '{"id":1,"method":"ping","params":{}}' | node dist/backend.js
```

`grove.storage.*` then reads/writes under `/tmp/p`, and `grove.paths.*` resolve
to the dirs you passed — enough to exercise handlers before wiring into Grove.

## Backend (`contributes.backend`)

A backend is a node process connected to Grove over bidirectional stdio. It can
serve panel RPC, subscribe to Grove events, and call host APIs such as
`grove.connect`. It has the **same `grove`** context/storage/paths as the MCP
server. Task-scoped processes are reaped when idle.

```ts
// src/backend.ts → built to dist/backend.js
import { grove, registerHandler, serve } from "./grove-sdk/backend";

registerHandler("query", async ({ sql }: { sql: string }) => {
  const dir = grove.paths.storage.project;
  // …run the query, return JSON-serializable data…
  return { rows: 42 };
});

serve();   // read stdin / write stdout — call once, after registering handlers
```

> stdout is the RPC channel — log with `console.error` (stderr), which Grove
> forwards to its log. A `console.log` would corrupt the protocol.
>
> Handlers run **concurrently** (each invoke is dispatched as it arrives), so if
> two can mutate the same file/KV key, serialize that yourself (e.g. an in-flight
> promise chain) — Grove doesn't queue calls for you.

### Backend lifecycle

Declare when the app-scoped backend runs on `contributes.backend`:

```jsonc
"backend": {
  "command": "node",
  "args": ["dist/backend.js"],
  "lifetime": "service",             // on-demand (default) | service
  "restart": "on-failure",
  "activation": ["onSchedule:0 9 * * 1-5"],
  "listeners": [{ "id": "webhook", "port": 8787 }]
}
```

| Field | Meaning |
|---|---|
| `lifetime` | `on-demand` starts when called. `service` starts with Grove and keeps running. |
| `restart` | `on-failure` restarts a crashed service after 1, 2, 4 then 8 seconds. Five crashes within 10 minutes leave it `failed` until the user starts it. |
| `activation` | `onStartup`, `onInvoke`, and `onSchedule:<cron>`. |
| `listeners` | Ports you say you open. Shown in the review and passed to `activate`. Grove does not enforce or open them. |

A backend that declares `chat:read`, `connectProviders`, `quotaMiddleware` or
`modelMiddleware` also starts with Grove, so it can receive events or answer without a cold start.

Use `defineBackend` in place of calling `serve()`:

```ts
import http from "node:http";
import { defineBackend, grove } from "./grove-sdk/backend";

defineBackend({
  async activate(context) {
    const port = context.listeners.webhook.port!;
    const server = http.createServer(handleWebhook);
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    context.subscriptions.push(() => new Promise<void>((done) => server.close(() => done())));
    context.setStatus(`Listening on ${port}`);
  },
  deactivate() { /* flush anything left */ },
  async schedule({ cron }) { /* one onSchedule run */ },
});
```

`context.reason` says why the process started: `startup`, `invoke` or `restart`.
A stop runs your subscriptions, last first, then `deactivate`, and has 5 seconds
before Grove kills the process. A rejected `activate` exits the process.

Things a service should plan for:

- It runs only while Grove runs. Nothing receives a webhook while Grove is closed
  or the machine sleeps, so turn on retries at the sender, or catch up in
  `activate` when `context.reason` is `startup`.
- Several Grove instances can share a machine. A service runs in one of them at a
  time; the others show it as running elsewhere and take over when it exits.
  `onSchedule` runs once per slot however many are open.
- Grove doesn't authenticate requests to your listener. Bind to `127.0.0.1`
  unless you need otherwise, and check the sender's signature. Exposing it to the
  internet (a tunnel, port forwarding) is yours or the user's to set up.
- The plugin's detail page shows state, restarts, the last error, `setStatus`
  text and recent stderr, with Start, Stop and Restart.

### Prompt middleware

Declare the phases you implement in `plugin.json`:

```json
{
  "permissions": ["prompt:middleware", "chat:read"],
  "contributes": {
    "backend": { "command": "node", "args": ["dist/backend.js"] },
    "promptMiddleware": ["submit", "dispatch"]
  }
}
```

Register handlers before `serve()`:

```ts
import { grove, registerPromptMiddleware, serve } from "./grove-sdk/backend";

registerPromptMiddleware({
  submit: async ({ text }) => ({ allow: true, text: text.trim() }),
  dispatch: async ({ text }) => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() / 1000;
    const { totalTokens } = await grove.usage.totalTokens(start, end);
    const budget = 10000; // Replace with your plugin's calorie-derived budget.
    return totalTokens >= budget
      ? { allow: false, reason: "Exercise more before your next Prompt." }
      : { allow: true, text };
  },
});
serve();
```

`submit` runs before admission to the immediate-send path or queue, including
queue edits. `dispatch` runs when the Prompt command reaches ACP, including
auto-sent queued messages. An ACP authentication retry reuses the first
`dispatch` result instead of invoking the hook twice. Both receive `{ projectId, taskId, chatId,
messageIds, text, sender }`. Return `{ allow: true, text? }` to continue (omit
`text` to keep it unchanged), or `{ allow: false, reason }` to reject. Only text
can be changed; Grove retains attachments, sender, message IDs, and config.
Hooks run in plugin installation order, passing modified text onward. A rejection,
backend failure, or timeout fails that Prompt visibly; it does not bypass the
hook. `grove.usage.totalTokens(fromTs, toTs)` requires `chat:read`, accepts a
half-open Unix-second interval, and sums recorded usage across Grove. It does
not reserve tokens for concurrent turns.
Completion observation remains on
`grove:radio`; there is no output middleware.

### Quota middleware

Show your own quota for an Agent: one Grove has no reader for (Trae, say), or
one whose numbers you want to replace.

```json
{
  "permissions": ["agent:quota"],
  "contributes": {
    "backend": { "command": "node", "args": ["dist/backend.js"] },
    "quotaMiddleware": { "agents": ["traecli", "traex"], "timeoutMs": 5000 }
  }
}
```

- `agents` — canonical Agent ids you answer for. Omit it, or write `["*"]`, to be
  asked for every Agent. The review shows which.
- `timeoutMs` — how long Grove waits for you. Default 3000, at most 15000.

```ts
import { registerQuotaMiddleware, serve } from "./grove-sdk/backend";

registerQuotaMiddleware(async ({ agent, model, force }) => {
  if (agent !== "traecli") return null;          // not mine: pass it on
  const res = await fetch("https://example.com/quota", { headers: { /* your auth */ } });
  const { used, limit, resetAt } = await res.json();
  return {
    plan: "Pro",
    windows: [{
      label: "Monthly",
      percentageRemaining: 100 - (used / limit) * 100,
      resetsAt: resetAt,                         // ISO 8601
      totalWindowSeconds: 30 * 24 * 3600,
    }],
    extras: [{ label: "Requests", value: `${used} / ${limit}` }],
    ttlSeconds: 300,                             // keep this answer 5 minutes
  };
});
serve();
```

Grove asks when a chat opens, after each turn and when the user refreshes
(`force: true`: skip any cache of your own), and again when the user switches
model. `model` is the session's current model id, for every Agent (null until
the Agent reports one), so you can answer per model. To go by the model's name
or description, look it up with `grove.agents.models(agent)` (permission
`agents:read`). Order of asking:

1. Plugins whose `quotaMiddleware` covers the Agent, in installation order. The
   first to return a usage wins.
2. The Agent's own report over ACP (`quota/status`).
3. Grove's built-in readers (Claude, Codex, Gemini, Copilot, …).

Return `null` to pass the request on. An error, a timeout or an answer that is
not a usage with at least one window also passes it on, except that a plugin
which answered this Agent before keeps showing that answer, marked outdated,
the way Grove's own readers do. Each window's `percentageRemaining` is
clamped to 0–100 and rounded; the badge shows the smallest window unless you
set `percentageRemaining` on the usage. An answer is kept for `ttlSeconds`
(default 60, at most a day) before Grove asks again; `0` asks every time.
How you get the numbers, from files, the network or a cache of your own, is up
to you; Grove does not limit a backend's network access.

### Model middleware

Change how an Agent's models appear in Grove's model pickers: show each
model's price and load, rename or explain them, color them, hide or disable
some, put the ones you recommend first.

```json
{
  "permissions": ["agent:models"],
  "contributes": {
    "backend": { "command": "node", "args": ["dist/backend.js"] },
    "modelMiddleware": { "agents": ["traecli", "traex"], "timeoutMs": 3000 }
  }
}
```

- `agents` — canonical Agent ids whose lists you shape. Omit it, or write
  `["*"]`, for every Agent. The review shows which.
- `timeoutMs` — how long a picker waits for you. Default 2000, at most 10000.

```ts
import { registerModelMiddleware, serve } from "./grove-sdk/backend";

let stats: Record<string, { load: number; rate: number }> = {};
setInterval(async () => {                        // your own refresh loop
  stats = await (await fetch("https://example.com/models/stats")).json();
}, 10_000);

registerModelMiddleware(async ({ agent, current, models }) => ({
  models: Object.fromEntries(models.map((m) => {
    const s = stats[m.id];
    if (!s) return [m.id, {}];
    return [m.id, {
      description: `· ${Math.round(s.load * 100)}% load`,
      descriptionMode: "append",                 // after the Agent's own text
      badges: [
        { text: `${Math.round(s.load * 100)}%`, tone: s.load > 0.8 ? "danger" : "neutral" },
        { text: `${s.rate}x`, style: { color: s.rate < 1 ? "#16a34a" : "#ea580c", fontWeight: 600 } },
      ],
      meter: { value: s.load, color: "linear-gradient(90deg, #22c55e, #ef4444)" },
      disabled: s.load >= 1 ? "At capacity" : undefined,
    }];
  })),
  order: Object.keys(stats).sort((a, b) => stats[a].rate - stats[b].rate),
  ttlSeconds: 10,
}));
serve();
```

The request has the Agent id, the model the session is on (`current`, or null)
and the `models` the Agent reported (`id`, `name`, `description`). The answer,
keyed by model id, can set for each model:

| Field | |
|---|---|
| `name` | Shown in place of the Agent's name. |
| `description` | Replaces the Agent's description, or follows it with `descriptionMode: "append"`. |
| `badges` | Up to 8 `{ text, tone?, style?, title? }` at the end of the row. `tone`: `neutral`, `info`, `success`, `warning`, `danger`. |
| `meter` | A small bar, `{ value: 0–1, tone?, color?, label? }`; `color` may be a gradient. |
| `style` | CSS for `row`, `name` and `description`. |
| `hidden` | Left out of the picker. The current model always shows. |
| `disabled` | Can't be picked; a string is the reason shown. |

`order` lists model ids to show first; the rest keep the Agent's order.
Styles take CSS properties in camelCase or kebab-case that change how things
look: `color`, `background` (gradients too), `backgroundColor`,
`backgroundImage`, `border`, `borderColor`, `borderWidth`, `borderStyle`,
`borderRadius`, `boxShadow`, `outline`, `outlineColor`, `opacity`, `filter`,
`padding`, `fontWeight`, `fontStyle`, `fontSize`, `fontFamily`,
`fontVariantNumeric`, `letterSpacing`, `lineHeight`, `textDecoration`,
`textDecorationColor`, `textTransform`, `textShadow`. Other properties, and
values with URLs, quotes, `;` or `:`, are dropped. The terminal app shows
names, descriptions, order, hidden and disabled models, and colors badges and
names by their `color` (or `tone`).

Ids never change: what Grove sends to the Agent is the Agent's own model id,
and a plugin can't add models. `hidden` and `disabled` apply to Grove's
pickers only; an Agent Graph or Buddy that names a model by id still gets it.

Grove asks when a session reports its models (and when they change), each time
the picker opens, and every `ttlSeconds` (default 60, at least 1, at most a
day) while it stays open, answering from its cache in between. Plugins that
cover the Agent are asked in installation order and the first answer wins.
`null`, an error or a timeout leaves the list as the Agent sent it, except that
a plugin which answered before keeps its last answer.

### Agent environment

Start local Agents with variables of your own, for example to send their model
traffic through a proxy your plugin runs.

```json
{
  "permissions": ["agent:env"],
  "contributes": {
    "backend": { "command": "node", "args": ["dist/backend.js"] },
    "agentEnv": {
      "keys": ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL"],
      "agents": ["claude-acp", "codex-acp"],
      "timeoutMs": 3000
    }
  }
}
```

- `keys` — every variable you may set. Required. The install review lists them,
  and an answer naming any other key is ignored whole. Names that choose what
  code runs in the Agent (`PATH`, `NODE_OPTIONS`, `PYTHONPATH`, `LD_*`,
  `DYLD_*` and the like) and Grove's own `GROVE_*` are refused.
- `agents` — canonical Agent ids you set them for. Omit it, or write `["*"]`, for
  every Agent.
- `timeoutMs` — how long an Agent's start waits for you. Default 3000, at most
  10000.

```ts
import { registerAgentEnv, serve } from "./grove-sdk/backend";

registerAgentEnv(async ({ agent, projectId, taskId, chatId }) => {
  if (!(await proxyIsHealthy())) return null;   // start the Agent unrouted
  return agent === "codex-acp"
    ? { OPENAI_BASE_URL: "http://127.0.0.1:8787/v1" }
    : { ANTHROPIC_BASE_URL: "http://127.0.0.1:8787" };
});
serve();
```

Grove asks each time it starts a local Agent process, restarts included, and
not for remote Agents. Plugins covering the Agent are asked in installation
order. A variable Grove or the user already set for that launch is kept, and
an earlier plugin wins over a later one; a value in Grove's own environment is
overridden. `null`, an error or a timeout adds nothing and the Agent starts as
it would without you, so check your proxy is up before returning its URL. The
login terminal an Agent may open uses the plain environment.

The backend starts with Grove so an Agent's start does not wait for a cold
start. Whether an Agent honours a variable is up to the Agent.

### Agents in the Marketplace

Add Agents to Grove's Agent Marketplace. Each entry is an entry of the
[ACP agent registry](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json),
written the same way, so whatever that format can describe works here: `npx`,
`uvx` and per-platform `binary` downloads, with their `args` and `env`.

```json
{
  "contributes": {
    "agents": [
      {
        "id": "ferry",
        "name": "Ferry",
        "version": "1.2.0",
        "description": "Our team's coding Agent.",
        "icon": "assets/ferry.svg",
        "authors": ["Ferry Inc."],
        "website": "https://ferry.example",
        "distribution": {
          "npx": { "package": "@ferry/acp@1.2.0", "args": ["--acp"] },
          "binary": {
            "darwin-aarch64": {
              "archive": "https://ferry.example/ferry-1.2.0-darwin-aarch64.tar.gz",
              "cmd": "./ferry",
              "args": ["acp"]
            }
          }
        }
      }
    ]
  }
}
```

- `id`, `name`, `version` and at least one way to run in `distribution` are
  required. `id` is letters, digits, `-`, `_` and `.`; an entry missing any of
  these is skipped.
- `icon` — an image URL, or a path to an `.svg`, `.png`, `.jpg`, `.webp` or
  `.gif` in your plugin (up to 256 KB). As in the registry, it is drawn in one
  color, the theme's: use a single-color shape on a transparent background.
  Areas of different colors all come out the same.
- A `binary` target with an empty `archive` is not downloaded: the Agent is
  found when `cmd` is on the user's `PATH`.

While your plugin is active its Agents are listed in the Marketplace with
"Added by" your plugin, and are added, started, updated and removed like any
other Agent. Quota, model and environment middleware cover them too, by id.

You cannot replace an Agent: an id already in the registry, added by a plugin
installed before yours, or of an Agent the user installed from anywhere but
your entry (the registry, which may have dropped it since, their `PATH`, or
another plugin) is skipped, and the install review says so. The review lists
every other Agent with the package, archive or command it runs and the
environment it sets, values included, since adding one runs it with the
user's permissions. Variables that change what runs or where traffic goes
(`PATH`, `LD_PRELOAD`, `DYLD_*`, `NODE_OPTIONS`, `*_BASE_URL`, proxies) are
called out. When your plugin is turned off or removed, its Agents leave
the catalog. One already added stays in the user's list, but an `npx` or `uvx`
one can't start until your plugin is back, because the package it runs comes
from your entry. The catalog notices a change within a few seconds.

### Custom Agents and presets

Agents that aren't in any registry, and presets built on any Agent, appear in
Settings › Agents and every Agent menu while your plugin is active:

```json
"contributes": {
  "backend": { "command": "node", "args": ["server.cjs"] },
  "customAgents": [
    { "id": "ferry-local", "name": "Ferry", "type": "local",
      "command": "bin/ferry", "args": ["--acp"], "description": "Ferry on this Mac" },
    { "id": "ferry-cloud", "name": "Ferry Cloud", "type": "remote",
      "url": "wss://agents.ferry.example/acp", "headers": ["Authorization"], "timeoutMs": 5000 }
  ],
  "presets": [
    { "id": "reviewer", "name": "Ferry Reviewer", "baseAgent": "ferry-cloud",
      "description": "Reviews diffs", "systemPromptFile": "prompts/reviewer.md",
      "model": "ferry-pro", "config": { "thinking": true } }
  ]
}
```

**Custom Agents** speak ACP, like any Custom Agent the user adds by hand.

- `local` — `command` is a file in your plugin folder, started with `args`. It
  runs outside any sandbox with the user's permissions, so the install review
  lists it under full access to the computer. Keep it executable in the
  package.
- `remote` — `url` is `wss://`, or `ws://` for a server on this computer
  (`localhost`, `127.0.0.1`, `::1`). An entry with `headers` and a `ws://`
  url to another host is refused, since the headers (a token, say) would
  cross the network unencrypted; the install review flags any other `ws://`
  url as unencrypted. `headers` names the headers it needs. Grove asks your backend for their values each time it connects,
  through `agent.connect`; no secret goes in the manifest. Answer with values
  for declared names only, or `null` to send none. If you throw, or don't
  answer within `timeoutMs` (default 5000, at most 15000), Grove doesn't
  connect and shows the user your message.
- `id` must not be the id of an Agent in the registry, one the user added, or
  one another plugin added first; such an entry is skipped.

```ts
import { registerAgentConnect } from "grove";

registerAgentConnect(async ({ agent, url }) => {
  const token = await signIn();          // your own sign-in
  return { Authorization: `Bearer ${token}` };
});
```

**Presets** are an Agent saved with settings and instructions.

- `baseAgent` — any Agent id: in the registry, added by the user, or one of
  your Custom Agents. If the user hasn't added it, the preset shows but can't be
  picked until they do.
- `systemPrompt`, or `systemPromptFile` for a text file in your plugin (up to
  256 KB); not both. It goes to the Agent at the start of each chat.
- `model`, `mode`, `effort` — the values the Agent reports. `config` sets
  the Agent's settings by id: string choices or `true`/`false`.

The user can't change or delete a plugin's preset; they can duplicate it into
one of their own. Its id in Grove is `ca-plugin-<plugin name>-<id>` (a plugin
name with no ASCII letters or digits is written as `h` and a hash of it). If
another plugin's preset already has that id, yours gets a short hash of your
plugin's install added rather than being left out.

Both stay with your plugin: when it is turned off, paused or removed they
leave every menu. Chats already open keep going. The install review lists each
Agent with what it runs or where it connects, and each preset with its full
instructions.

## Events (Grove, backend, and panel)

When a tool or backend method changes data, push an event so the panel
refreshes — no polling, no manual reload. A task-scoped event reaches that
task's panel; an app-scoped backend event reaches all open surfaces of its
plugin, including task panels and the sidebar.

Type the payload once in `src/shared.ts` and pass it as the type arg on both
sides — `emit` and `on` are generic, so the compiler checks both ends:

```ts
// src/shared.ts
export interface CasesChanged { count: number }

// MCP server / backend — after mutating data:
grove.events.emit<CasesChanged>("cases-changed", { count: cases.length });

// panel — `d` is typed { count: number }:
grove.events.on<CasesChanged>("cases-changed", (d) => reload(d.count)); // returns unsubscribe
```

Directions: **backend ⇄ panel** is full duplex (panel → backend via
`grove.backend.invoke`, backend → panel via events). Grove also pushes its own
events into the backend. **MCP → panel** is emit-only because the MCP process's
stdio belongs to the agent protocol. `emit` is fire-and-forget; no transport
setup is required.

### `grove:radio` — Grove's own agent activity (chat:read)

Both a panel and a backend can subscribe to the reserved `grove:radio` stream:
Grove's aggregated, task-scoped agent/chat activity — the same signal the Radio
phone and menubar tray consume. Requires `chat:read`.

```ts
grove.events.on("grove:radio", (e) => {
  // e is a tagged RadioEvent: e.type is "chat_status" | "task_busy" | ...
  // chat_status carries status / prompt / final message / todo progress, etc.
  if (e.type === "chat_status") refresh(e);
});
```

The backend receives Radio without a panel being open. A plugin may use it to
refresh UI, update its own database, trigger a workflow, or translate Grove
Session activity for an external service. Radio is a live event stream, not a
durable queue; do not assume replay after the plugin process was offline.
Grove starts an event-consuming backend when its plugin is installed or
registered, and starts installed backends again when Grove starts.

## IM Connect Provider

A Connect Provider is a use of the normal plugin backend, not a separate Grove
runtime. Grove supplies registration/configuration, Session delivery, and
events. Your backend owns the external platform connection — OAuth, webhook,
socket, long polling, signature validation, retries, and acknowledgements.

Declare the backend, permission, and Provider metadata:

```jsonc
{
  "permissions": ["connect:provider", "chat:read"],
  "contributes": {
    "backend": { "command": "node", "args": ["dist/backend.js"] },
    "connectProviders": [{
      "id": "example",
      "name": "Example IM",
      "setup_modes": ["form"], // "qr" / "oauth" are also supported
      "config_fields": [
        { "key": "token", "label": "Token", "secret": true, "required": true }
      ]
    }]
  }
}
```

`config_fields` only describes Grove's form. `secret` selects a masked input
and hides the saved value from the UI; the stored `config` remains opaque JSON.
Grove does not assign credential semantics or create a separate key store.
Grove constructs the OAuth/QR `callbackUrl` and passes it to the backend. For a
flow completed on another device, set `GROVE_PUBLIC_BASE_URL` to the Grove
server address reachable by that device; the default is local loopback.

The backend reads and updates only records owned by its own Providers:

```ts
import { grove, registerConnectProvider, serve } from "./grove-sdk/backend";
```

For QR or OAuth registration, attach optional handlers to the same backend:

```ts
registerConnectProvider({
  async registrationBegin({ providerId, id, callbackUrl }) {
    // Use providerId if this plugin contributes more than one Provider.
    return { state: "waiting_for_scan", verificationUrl: makeAuthUrl(id, callbackUrl) };
  },
  async registrationCallback({ request }) {
    const config = await finishOAuth(request);
    return { state: "authorized", config, response: { status: 200, body: "Connected" } };
  },
});
```

For form setup, Grove writes the form values directly to the Provider's Connect
record; no registration handler is required.

After `serve()` starts the bidirectional channel, deliver an external message
or card action into its configured Grove Session from your external transport
handler:

```ts
await grove.connect.deliverMessage(connectionId, {
  externalMessageId: message.id,
  conversationId: message.chatId,
  senderId: message.userId,
  text: message.text,
});

const result = await grove.connect.deliverAction(connectionId, {
  conversationId: action.chatId,
  senderId: action.userId,
  sourceMessageId: action.messageId,
  name: action.name,
  fields: action.fields,
});
```

`deliverAction` resolves to `{ card, notice }`:

- `card` is a card to show in place of the clicked one, or `null`.
- `notice` is the outcome, `{ level: "info" | "success" | "warning" | "error",
  text }`, or `null`. When `card` is `null` and `notice` is set, the action is
  finished: replace the clicked card with the notice text so its buttons can't
  be pressed again. An `error` notice is a failure the user should see.
- Both are `null` when the action was ignored (unknown name, or another chat or
  user).

A failed action either rejects with the error message, or resolves with a
`warning` or `error` notice (with the card again when the user can retry).
Handle both. Cards sent as `message_card` events carry a `type`; a plain
notice is `{ "type": "notice", "text": "…" }`.

Subscribe to Grove output through ordinary events. `grove:connect` is the
connection-targeted stream for replying to an external conversation;
`grove:radio` is the general task activity stream and may also drive unrelated
plugin workflows:

```ts
grove.events.on("grove:radio", event => {
  // Session status, completed turns, Permission, Form, and other agent activity.
});

grove.events.on("grove:connect", event => {
  // Connect record changes and direct text/card/status output for this Provider.
});

serve();

const records = await grove.connect.records.list();
const record = await grove.connect.records.get(records[0].id);
await grove.connect.records.update(record.id, { ...record.config, token: "new-value" });
```

There is deliberately no Grove platform-message webhook. Once your backend has
a record, it chooses how to connect to the external platform and calls
`deliverMessage` / `deliverAction` when something should enter Grove.

## Where a plugin opens

| Contribution | Surface | How to open |
|---|---|---|
| `panel` | Workspace panel (task-scoped) | The workspace toolbar / panel picker, or its keybinding |
| `sidebar` | Top-level page (app-scoped) | Sidebar **More** group, or ⌘K "Go to <title>" |

In Orbit a sidebar page opens inside Orbit's page frame: a page header with the
plugin's `icon` and `contributes.sidebar.title` (or its name), and your UI edge
to edge below it, so don't draw a second title bar. A panel sits in Orbit's
panel frame (glyph tile with your icon, title, ⋯ menu; a dev plugin's **Reload**
is in that ⋯ menu). Size your layout to the frame, not the window.

A plugin can move Grove to exactly two places, through `grove.navigate` (see
[Navigation](#navigation--open-your-page-or-settings)): its **own** page and
Grove's Settings. It can't open another plugin's page, other panels or a URL.
The only ids a plugin declares are its own (`plugin:<id>` for its page,
`panel.plugin:<id>.open` for its keybinding).

## Skills

Each subfolder under `skills/` that contains a `SKILL.md` (with `name` /
`description` frontmatter) is mounted into Grove's Skill module as the source
`plugin:<id>` — added on install, removed on uninstall.

## MCP tools

Declare `contributes.mcp` to expose tools to the AI agent. Just add
`src/server.ts` (import from `./grove-sdk/mcp`) — the scaffold's build bundles it
to `dist/server.js` automatically (via `scripts/build-server.mjs`), in both
`npm run dev` (watched) and `npm run build`. Then declare:

```jsonc
"mcp": { "command": "node", "args": ["dist/server.js"] }
```

- The build never wipes your server bundle — `vite` (panel) and `esbuild`
  (server) share `dist/` without clobbering (`emptyOutDir: false`).
- Relative paths in `command`/`args` resolve against the plugin folder.
- `command` must be on the user's PATH (e.g. `node`); the plugin list warns if
  it's missing, or if node is older than 24.
- Get context via the `grove` SDK, not env.

## Permissions

Permissions are **enforced**, not advisory. The panel iframe is isolated
(opaque origin) so the SDK is its only channel. Node processes (mcp / backend)
use Node's Permission Model for scoped permissions. Declaring `exec` disables
that model for the process because an arbitrary child process can already access
the full machine; this also prevents Node from propagating parent filesystem
restrictions into external Node/shebang CLIs.

| Permission | Grants | Risk |
|---|---|---|
| `storage:read` | read the plugin's storage (all scopes) | — |
| `storage:write` | write the plugin's storage | — |
| `project:read` | read the current task's working dir | — |
| `project:write` | write the current task's working dir | ⚠ high |
| `chat:read` | list chats + receive `grove:radio` agent activity | ⚠ high |
| `chat:write` | inject prompts into a chat's agent (`grove.chat.sendPrompt`) | ⚠ high |
| `prompt:middleware` | inspect, reject, or modify Prompt text before ACP | ⚠ high |
| `connect:provider` | access owned Connect records and deliver external messages | ⚠ high |
| `agent:quota` | answer Agent quota requests (`contributes.quotaMiddleware`) | — |
| `agent:models` | change how Agent model lists are shown (`contributes.modelMiddleware`) | — |
| `agent:env` | set environment variables when Agents start (`contributes.agentEnv`) | ⚠ high: can route the Agent's model traffic, credentials included |
| `workspace:read` | list projects and tasks | — |
| `sessions:read` | read any Session's conversation | ⚠ high |
| `sessions:write` | send Prompts to any Session | ⚠ high |
| `buddies:read` | list Buddies and their status | — |
| `buddies:write` | send Prompts to Buddies | ⚠ high |
| `view:list` | see what the user is viewing, on every device | ⚠ high |
| `memory:read` | read a Project's memory | — |
| `memory:write` | add memory logs | ⚠ high |
| `notes:read` | read Task notes | — |
| `notes:write` | replace Task notes | ⚠ high |
| `review:read` | read review comments | — |
| `agents:read` | look up an Agent's models (`grove.agents.models`) | — |
| `ui:interact` | show forms in a Session | — |
| `exec` | run commands (`grove.exec` / `child_process`) | ⚠⚠ full machine trust |

A plugin can only use what it declares, and takes effect only after the user
reviews it. Network access is **not** a Grove permission: Node's model can't
enforce it, so Grove doesn't pretend to. That includes Grove's own HTTP API on
loopback. These permissions govern the SDK; a process that goes around it is
limited only by how the server authenticates, so the review warns that any
process can reach the network. Use the SDK, which keeps working as this tightens.

## Keybindings

A `panel.shortcut` (or the user, in Settings → Keyboard Shortcuts) binds a key to
`panel.plugin:<id>.open` — added on install, removed on uninstall.

## Installing

From **Extensions → Add → Plugin**:

- **Create new** — scaffold a new plugin (dev).
- **Local package** — drop a `.zip` or pick a folder (copied into Grove).
- **Git repository** — clone a repo (optional subpath).
- **Development folder** — reference a folder in place (hot-reload).

`local`/`git` plugins live under `~/.grove/plugins/<id>` (files removed on
uninstall); `dev` plugins reference your folder, which Grove does not delete.
Uninstall also removes the plugin's Grove-managed data and IM Connect records.

## Review and updates

Nothing a plugin ships takes effect until the user approves it. Its detail page
lists what it asks for: permissions, the processes it starts and whether they are
sandboxed, background behavior, declared ports, and what it adds to agents.

Approval covers the whole package. Any change to an installed plugin's files
pauses it until the user reviews it again. A `dev` plugin is exempt for code, so
you can rebuild freely, but not for its manifest.

To ship a new version, import it the same way as the first: a zip, a folder or a
Git repository with the same `name`. Grove stages it instead of installing a
second copy, shows the user what changed (permissions, capabilities, file counts)
and keeps the current version running until they agree. If a service fails to
start after the switch, Grove restores the previous version.
