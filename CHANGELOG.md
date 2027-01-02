# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.17.4] - 2027-01-01

### Added

- **Word and PowerPoint files** — `.docx` and `.pptx` files show their pages and slides in the file preview and in Code Review.
- **Apps can use the microphone** — An App that records says so in `app.json`. It is listed on the App's page, where you can turn it off.
- **Global dictation** — On macOS, voice input works in any app: a small floating card records, and the text is pasted into the app in front. Turn it on under Settings › Voice input; it needs the Accessibility permission. Other audio can be muted while recording.
- **Transcripts** — A new settings page lists what voice input wrote in the last 30 days, to search, copy or delete, with statistics by day and by app. The texts stay on this machine, and no audio is kept.
- **Apps can run programs** — An App names the programs it needs in `app.json`. Each is off until you allow it on the App's page, and only you can use it, not the people you share the App with. Allowed programs run as you, with access to your files and the network.

### Changed

- **Long sessions open faster** — A session opens with its latest 20 turns, and scrolling up loads 20 more at a time. The "Messages to load" setting is gone. Other devices receive the history compressed.
- **Subagents load when opened** — The conversation shows each Subagent's name, state and latest activity. Its work loads when you open it.
- **Smaller chat histories** — Finished tool calls are stored as one record, images as files and each Subagent's work in a file of its own. Older sessions are converted when they are opened.
- **Tool call details look the same for every tool** — Input and Output each sit in one frame that scrolls past a set height. JSON is laid out over lines, and other text is shown as the tool returned it.
- **Automation runs in the sidebar** — The Sessions an automation creates share one row, as in Blitz. It opens the latest run and unfolds to the earlier ones; runs that are pinned, working, unread or waiting keep their own row.
- **Adding a source** — The repository URL or path comes first and is ready to paste into. The name, which is filled in from it, follows.
- **Subagents by state** — The Subagents list shows the running ones first and the idle ones in a group below.

### Fixed

- **Reading position** — Earlier messages loading above no longer move what you are reading.
- **Codex usage without credits** — The usage ring no longer turns red when a Codex account has no bought credits but its plan has quota left.
- **Apps behind a sign-in page** — An App opens in a browser or on a phone when Grove is reached through a sign-in page such as Cloudflare Access, instead of staying blank.
- **Status after background work** — When Claude goes on by itself after its subagents report back, the Session shows as running until it is done, and Stop works. It no longer stays on “Working” for hours afterwards.
- **Files in a message** — A file being sent shows its upload progress, and the upload goes on and the message is sent after switching to another Task. After a page reload, a message whose files were lost asks for them again instead of offering a Retry that could not work.
- **Hours in the schedule menu** — The numbers after “Every” line up with the words beside them.

## [0.17.3] - 2026-12-29

### Added

- **Microphone in the composer** — Speak a message on the New page and in a Session, on phones too. The composer shows the recording and, with a streaming model, the words go into the input as they are heard.
- **Speech models are tested** — Testing an AI provider sends a short recording to each of its speech models and shows what works: Streaming, By sentence or One-shot. A model that fails shows the provider's own message.
- **Streaming or one-shot** — Where a speech model does both, choose which one voice input uses.
- **Soniox** — A new speech provider, for streaming and one-shot.
- **Notifications from every machine** — The inbox lists the notifications of all your paired machines, and desktop banners name the machine they are from. Opening one goes to its Session there. Filter by type or machine, group them, and clear one, a group or all.
- **New sessions on any machine** — With several machines, the New page chooses the machine outside Blitz and on a phone too.
- **Video and audio files** — They play in the file preview and in Code Review.
- **Preferences in the menu bar** — On macOS, the Grove menu has Preferences… (⌘,), which opens Settings.
- **Folders and network for people you share an App with** — An App says in `app.json` which folders and hosts it can share, and you turn each on when you release it. All are off to start with. Change them later under More › Shared access.
- **Apps can write to a folder** — When `app.json` asks for it. On macOS, files an App removes go to the Trash.
- **Who is using an App** — Its functions learn whether the caller is you, and which folders and hosts the caller can use.

### Changed

- **Hiding the Agent** — The Agent can be hidden while any panel is open, the Terminal, Graph and Info included. What is left takes its place.
- **Voice models for calls** — A call's Agent can also use Eleven v4 Turbo, v4, v3 Conversational and Multilingual v2, where the ElevenLabs account has them.
- **Narrow windows** — The sidebar is put away when the window has no room for it, and opens over the page. The workspace shows as many panels as it has room for, down to one at a time, and brings the others back when it is wider. The desktop window can be made no narrower than 600 points.
- **A provider's models** — AI providers lists each provider's models, what each is for, and the features that use the provider.
- **Choose models, not providers** — An AI provider is now only a name, a key and an address. Voice input, revision and Agent voice list the models of all your providers in one place, with a search, a provider filter and the shutdown date where the provider gives one. The models you used before stay chosen.
- **The model you chose** — Voice input always uses the model you chose. Grove no longer replaces it with another one for streaming. Test an OpenAI provider once to turn streaming on again.
- **Notifications** — Each Session has its own, with its title. An answered request leaves the inbox by itself, whichever window or machine it was answered on.
- **New** — It starts in the Task on screen.
- **Refreshing Code Review** — What is shown stays in place, selection included, until the new version arrives. The file tree's button is beside the title.
- **A smaller Grove** — The binary no longer carries the web app's source maps or its own symbols. The source maps are attached to each GitHub Release.
- **Release and Share without an Agent** — An App can be released from its page, with Can view and Can edit when it names no roles. Release shows when there is something to release, Share once it is released, and Take down ends the sharing. An Agent is only needed for custom roles.
- **More calls for visitors** — A visitor to an App can make 600 calls a minute instead of 60, of which 60 may change something.

### Fixed

- **AI providers** — An ElevenLabs account lists its text-to-speech models beside the speech-to-text ones, and the pickers in the provider and Agent voice forms line up with the text fields.
- **Switching the call Agent** — Settings › Call showed the previous Agent after a switch, and Sync could write its settings to the new one.
- **Usage ring size** — The usage ring in the composer is as large as the buttons beside it.
- **OpenRouter speech models** — Voice input works with the speech-to-text models on OpenRouter.
- **Finished agents stay finished** — In the agent graph, an agent keeps its Done or Error after Grove stops its idle process or restarts, so the count and the ring show how much of the work is finished. Agents on ACP v2 show Done and Error too.
- **Browser panel** — The panel shows the page again instead of switching between Connecting and Waiting for the page. The latest agent-browser had begun to refuse Grove's connection.
- **Audio for Agents without audio support** — It reaches them as a file instead of the message being refused.
- **Attachments and mentions in the composer** — Their remove button works, and an attachment goes in at the caret.
- **Files with non-English names** — They open and download with their own name.
- **Blank Apps from a paired machine** — Opening an App that runs on another paired machine shows it again instead of an empty window.

## [0.17.2] - 2026-12-28

### Added

- **Fork from the latest reply** — With Agents that support it, a Chat can be forked at its last reply too, and a forked Chat can be forked again at the replies it started with.
- **Who sent a message** — A message you didn't type names its sender: a Session, Buddy, Routine, Plugin, connected app or reminder.
- **Long messages** — A long message you sent is folded, with “Show more” to open it.
- **App icon on a Mac** — Spotlight, Finder and Launchpad show the icon chosen in Settings, not only the Dock while Grove runs.

### Changed

- **Mentions, commands and attachments** — They look the same in a sent message as in the composer. Titles and the terminal app show them as readable text.
- **Antigravity usage** — The shortest limit comes first, as for the other Agents.
- **Adding an extension** — Grove opens what you just added: a Source under Sources, an MCP server or Plugin in the Catalog.
- **Source icons** — A Source shows the icon of the extension it provides, or a tile of its own, instead of the same folder everywhere.
- **SKILL.md** — A Skill's instructions scroll in their own box, so what is above them stays in view.

### Fixed

- **Plugin icons** — A Plugin that isn't installed yet shows its own icon.
- **MCP sign-in from another device** — When you reach Grove over HTTPS, signing in to an MCP server now returns to Grove by itself. Where that isn't possible, the field for pasting the final address is shown right away.
- **Switching machines** — Live updates and desktop notifications follow the machine you switched to.

## [0.17.1] - 2026-12-25

### Added

- **Sharing Apps** — Release an App and send links to it, each with a role that says what people may do and see. They use the version you released, on a port that leads nowhere else in Grove. An Agent can prepare a release, but only you approve it. Needs Grove on a Mac.
- **Apps that run by themselves** — An App can have Grove call its functions on a schedule, with no window open. You can turn each one off on the App's page.
- **Apps on your Mac** — Install one locally to open it from Applications, Spotlight or the Dock. An App can also have its own icon.
- **Grove MCP on paired machines** — Apps connected to Grove can work on the machines you paired too, by naming one.
- **Design board** — Copy, cut and paste elements, marks and whole pages. Undo and redo cover everything done on the board.
- **Panning with the right button** — Drag with it to move around in Design, Sketch, the Memory graphs, the Agent graph and the image viewer.
- **New session** — Also at the end of the Session menu in a Chat's header.
- **macOS downloads** — The README links straight to the latest DMG for Apple silicon and Intel.

### Changed

- **App permissions** — Folders and websites an App names work at once, and you can turn each off on its page. Creating an App is what asks you now.
- **Blitz** — Sessions an Agent spawned sit under the one that spawned them, and a Buddy opens beside the list like any other Session. Paired machines are asked every ten seconds for what changed, so their Sessions are up to date.
- **Editing comments** — You edit only what you wrote yourself. Comments from Agents and from people with a share link can still be deleted.

### Fixed

- **Design and Sketch** — They open where you left them, and a page's frame follows its height when it gets shorter or fills the screen.
- **Long Markdown files** — The preview no longer jumps while you scroll.
- **Blitz on a phone** — No List / Board switch, as the board is only drawn on a computer.
- **Buddies** — Opening one no longer counts as activity, and its sign-in is as wide as the composer.
- **Remembered sign-in** — When Grove no longer accepts it, you are asked for the key instead of seeing “Unable to connect”.

## [0.17.0] - 2026-12-22

### Added

- **Blitz** — The sidebar lists the Sessions of every Project at once, with the same rows and marks as one Project's list. Those waiting on you, working, or finished and unread come first, then the rest by last activity, however long ago that was; group them by Project if you like. Sessions a Routine started sit folded at the bottom until one needs you. Switch with the ⚡ button (it counts what waits on you), ⇧⌘A or the palette; with nothing open, the Session at the top opens.
- **Grove Apps** — Ask an Agent for a small tool, form or tracker and it builds one with its own window and data, kept under Extensions › Apps. It runs in a sandbox, and you allow each folder and website it asks for. Only for yourself so far: sharing one is not built yet.
- **Tasks from the New page** — Make a Task there without leaving the page.

### Changed

- **Session lists in the sidebar** — Five Sessions show at first and eight more at a time, with their dates.
- **MCP tools** — Every Grove tool says whether it only reads, adds, or may change and remove things, so Agents know when to ask you.
- **ACP 5.10.0** — Updated agent-client-protocol. Rewind now needs an Agent that uses ACP v2.

### Fixed

- **Slow window with a very large diff** — The Review file tree draws only the rows in view, a closed panel no longer slows down typing and clicking, and a panel that was closed when Grove was last used isn't loaded until you open it.
- **Composer light while an Agent works** — It no longer repaints the page on every frame, which cost more the longer the page was.
- **Long replies while they stream** — Only the end of the reply is drawn again as text arrives, so a long one stays as smooth as a short one.
- **Switching to a Chat with long replies** — Chats with a lot of text draw only the turns near the view, not just those with more than 50 turns.
- **Very large files in Code Review** — A file with more than 300 lines draws only the lines near the view, so one with thousands of changed lines opens and scrolls like a short one.
- **Closed Browser panel** — It no longer keeps asking Grove for its status in the background, and is up to date as soon as you open it.
- **Closed Code Review** — It no longer reloads the changes after every turn of the Agent, only once when you open it again.
- **Idle window** — Grove no longer checks several times a second which Chat is on screen.
- **Buddies that watch the pointer** — Their eyes follow it with far less work, so moving the pointer stays smooth while a large Buddy is on screen.
- **Working Buddies** — The light moving over “Working…” costs a fraction of what it did, and the text of a delegation in progress pulses again.
- **Opening Grove from a phone or another computer** — The app's files are sent compressed, about 2.2 MB instead of 7.7 MB the first time, and kept by the browser until they change.
- **Design panel, while hidden** — It no longer keeps reading the designs, or reports a page as failing to load to the agent because it could not be drawn out of sight. It catches up as soon as it is shown.
- **Starting Grove** — Pages, the terminal and the Mermaid diagram code are read after the app is up instead of before, so there is over a quarter less to download before anything shows.
- **Notifications** — A permission request names the tool and its arguments in words instead of JSON, a command is said once, and a finished reply is shown without its Markdown marks. The tray, Blitz and the Dashboard say a request the same way, and a call on an App names the App.
- **Code editor** — Opens without the internet: it comes with Grove now instead of from a CDN.
- **Sessions open in two Groves** — A Session that another Grove on this computer runs says which one, such as the desktop app or Grove Remote and its port, instead of naming the Agent. Continuing here asks first when a turn may be going on there.
- **File links in Chats** — A `file://` link opens the file instead of doing nothing.
- **Idle subagents** — They show as idle instead of “Status unknown”.
- **Composer** — Pressing its bars keeps the input focused, so the cursor and the placeholder no longer show on top of each other.

## [0.16.7] - 2026-12-18

### Added

- **Agents and presets from plugins** — A plugin can add Agents to the Marketplace (`contributes.agents`), Custom Agents (`contributes.customAgents`) and read-only presets (`contributes.presets`). The install review shows what each one runs, its environment variables and any id it can't take because an installed Agent already has it.
- **Preset launch settings** — A preset can add launch arguments and environment variables to its base Agent and pick the ACP protocol version. Arguments are edited like a shell line; `GROVE_*` variables are kept for Grove.
- **Grove.app from the CLI** — `grove app install` makes a Grove.app from the Grove you installed with Homebrew, install.sh or cargo, signed with a certificate made once per Mac so macOS keeps its permissions across updates. Updates go through the CLI's own channel and rebuild the app; "Restart to update" reopens Grove in the mode it was running.
- **Update entry in the sidebar** — The Orbit sidebar shows when an update is ready, also when collapsed, and a web page reloads itself once Grove is back.
- **`grove ext`** — Extensions from the terminal: Sources, Skills, MCP servers and Plugins, plus the plugin developer loop (`plugin new | link | sdk update | restart`).
- **Rewind a session** — Go back to before one of your messages in Agents that support it.
- **DeepSeek Harness** — Added to the Agents, with a clear message when Node.js is too old for it.
- **Quota links** — A quota pool links to the page its Agent names.

### Changed

- **TraeX is part of Trae** — Chats, presets and settings that used TraeX move to Trae, keeping their launch settings.
- **ACP 5.9.0** — Updated agent-client-protocol.
- **Bundled Agent list** — Refreshed from the ACP registry.

### Fixed

- **Cost stats** — Each turn counts its own cost, in Stats, Memory and automations alike; a resumed session no longer counts its earlier cost again, a new one counts in full, and a rewind doesn't double it.
- **Rewind** — Shows right after a Chat is reopened, is refused while the Agent works, keeps rewind and fork buttons on later messages, cuts the same messages in the page as on disk, and never loses events written meanwhile.
- **Long Chats** — Tidying a long Chat's history no longer holds up the rest of Grove.
- **Updates** — An app outside /Applications no longer relaunches over and over; install.sh updates Grove where it is; Intel Homebrew installs are recognized; a CLI without the window can't make an app; `grove gui` from a dev build runs itself; double-clicking Restart starts one update; old update errors clear.
- **Plugins** — A plugin can't take over an Agent you installed elsewhere and gets its own Agents back when reinstalled; plugin preset ids no longer collide; a missing plugin Agent or preset names its plugin; your Custom Agent wins over a plugin's with the same id; a remote Custom Agent's headers never go over plain `ws://`.
- **Arguments with spaces and Windows paths** — Kept whole in Agent and preset settings.
- **Database migration** — Safe when two Grove processes start at once.
- **Windows file links** — A file an Agent names by its relative path opens on Windows too.

## [0.16.6] - 2026-12-17

### Added

- **Model list from plugins** — A plugin can change how an Agent's models are listed (`contributes.modelMiddleware`, permission `agent:models`): rename and describe them, add badges and a meter (for rates or load), style rows, names and descriptions with allowlisted CSS, and hide, disable or reorder them. It applies to the composer's model menu and the terminal app's model picker, refreshes while the menu is open, and never changes which model the Agent runs.
- **Agent environment from plugins** — A plugin can set declared environment variables when Grove starts a local Agent (`contributes.agentEnv`, permission `agent:env`), for example to route its model traffic through a local proxy.
- **Usage ring on the New page and in Buddies** — The New page shows the chosen Agent's quota for the model it will start on. A Buddy's composer shows its context fill, with Compact when the Agent offers it, and its Agent's quota.
- **Copy plugin commands** — Add plugin shows its commands in full with a copy button.

### Fixed

- **Quota per model** — Quota plugins get the session's model for every Agent, and the first request waits until the session reports it, so a plugin is never asked without a model.
- **Plugin icons** — An image icon fills its slot instead of sitting in a frame.
- **Plugin attention action** — The button reads Review, Update or Fix instead of Open.

## [0.16.5] - 2026-12-17

### Added

- **Agent voice in Orbit** — Settings › Agent voice is back for making Speaking profiles, and the composer's session setup menu has an Agent voice row that turns read-aloud on for a session with a profile, or off. While a reply is being read, a button beside the composer stops it.
- **Agent quota from plugins** — A plugin can supply an Agent's quota (`contributes.quotaMiddleware`, permission `agent:quota`), for Agents Grove has no reader for or to replace Grove's numbers. Plugins are asked before the Agent's own report and Grove's built-in readers; the install review shows which Agents a plugin covers.
- **Fixed remote passkey** — `grove remote --passkey-file` reads the passkey from an owner-only file, so a server started by launchd or systemd keeps the same passkey, and the devices trusted under it, across restarts.
- **Agent icons in the sidebar** — Each Session shows its Agent's icon before its name.

### Changed

- **Agent graph edges** — Each edge is shaped by where its agents sit: an S from below the parent's name into the top of the child, so children fan out to their own sides and a straight drop stays straight. Arrows into or out of the same agent land side by side, edges steer around agents in their way, and task labels move along their edges so they no longer cover each other.

### Fixed

- **Session order** — A Session moves up the list only when you message it, not when its Agent finishes a turn.
- **Spawned Sessions** — Sessions started from the Agent graph use the installed Agent's launch settings (environment, pinned command and arguments), the same as opening the chat.

### Removed

- **Workbench** — Orbit is now Grove's only interface. The Workbench UI (the Zen task list, Blitz, the Dynamic Island sidebar and the Workbench settings pages) and the Settings → General → Interface choice are gone, along with the `web.interface` setting and the task group HTTP routes only Blitz used. Plugins: `grove.theme.getInterface()`, `data-grove-interface` and the `interface` field of `host.getInfo` / the theme payload are removed; run **Update SDK** to pick up the new SDK.

## [0.16.4] - 2026-12-08

### Added

- **Open any file from a chat link** — A file link in chat opens the file even when it lives outside the task, in a File panel beside the chat (Buddy shows it in its side panel).
- **Markdown frontmatter** — The frontmatter at the top of a Markdown file is shown as a table in previews.
- **One automation editor** — Orbit edits Automations inline, and Buddy routines use the same editor as the Workbench dialog.
- **Edit a paired machine** — A paired machine can be connected again at a new address or with a new passkey, keeping its record.

### Changed

- **ACP 5.7** — Agent quota is read through the protocol where the agent reports it.
- **Buddies on other machines** — Buddies, their groups, delegations and resources are reached on the machine they live on, from whichever machine the window shows.
- **Call voices** — The voice library shows which languages each voice speaks and which voices need a paid plan; picking a language picks a voice model ElevenLabs accepts for it, and unsynced edits are kept while Grove is open.
- **Agent graph** — Agents connected both ways get two bent arrows instead of one overlapping line, and opening a child keeps a folded stack folded.

### Fixed

- **"Other" answers to agent questions** — A free-text answer to Claude's multiple-choice questions is sent in the field the agent reads.
- **Paired machines after a new passkey** — A window on that machine keeps working instead of losing its connection, and radio events over a paired machine are signed correctly.
- **Bold in Chinese text** — Bold next to Chinese text and punctuation, or wrapped around inline code, now renders as bold instead of showing `**`.
- **Sidebar row menus** — The "…" and pin buttons line up with the row's text, and the open "…" button stays inside its row on touch screens.
- **Copy and download in image previews** — Right-click an image in a preview to copy it (as PNG, SVG included) or download it; the webview's own image menu did nothing in the desktop app.
- **Live Activity on iPhone Duo** — The upright Dynamic Island in the side column shows the Grove mark and a status symbol instead of cut-off text.

## [0.16.3] - 2026-12-03

### Added

- **Call agent settings** — Settings → Call shows your ElevenLabs agent as it is and lets you change its name, voice (browse and preview voices in Explore), voice model, language, language model, temperature, first message, system prompt, turn timeout and call length. Changes are written to ElevenLabs only when you press Sync; Reload reads it again.
- **Choose the call agent** — Pick any agent in your ElevenLabs account, or make a new one.

### Changed

- **Calls leave the agent as it is** — A call no longer overrides or rewrites the agent's settings, so edits made in ElevenLabs stay.
- **Retired model replaced** — Agents still on gemini-2.5-flash move to deepseek-v41-flash.

### Fixed

- **A new "Grove Call" agent on calls** — A call no longer makes a new agent when the picked one can't be found; it asks you to pick one in Settings.

## [0.16.2] - 2026-12-03

### Added

- **Grove MCP** — Claude Code, Codex, Cursor and other apps can manage your Projects, Tasks, Sessions, Buddies and Routines. Connect on this computer with `grove mcp serve`, or over HTTP at `/mcp` with OAuth sign-in. Approved apps are listed in Settings → Grove MCP.
- **Calls with a Buddy** — Call your Buddy from its header or the mini window. It answers as itself, and its calls are kept in the chat and in a Calls tab beside it.
- **Choose the agent for a Buddy's new Session** — A Buddy can pick the agent, model, mode and thought level when it starts a Session.

### Changed

- **`grove mcp` outside a Task** — The old orchestrator tools are replaced by Grove MCP (`grove mcp serve`).

### Fixed

- **Call bar in narrow windows** — The status gives way to the transcript and hang-up buttons, and the hang-up button stays red.

## [0.16.1] - 2026-12-02

### Fixed

- **Networks that inspect HTTPS** — Requests to ElevenLabs and other providers trust the certificates installed on this computer, so they work behind company proxies.
- **Deleting a provider or Speaking Profile** — Asks in Grove's own dialog; the desktop app showed nothing and kept it.
- **Call settings** — The voice, language and service menus match the rest of Settings, with provider icons and voice samples. "None" is gone from the service menu, and a deleted provider no longer shows as an id.
- **Clearer errors** — A refused key, an untrusted certificate or no network each say so, and a call refused for its key offers Change key.
- **Provider form** — No blank space beside the API key.
- **Buddy avatar picker** — Surprise me and Redesign sit under the options.

## [0.16.0] - 2026-12-02

### Added

- **Agent Call** — Talk to a session's agent on a realtime voice call (ElevenLabs). It can send your words, stop the turn, answer permission requests and read the latest reply. Each call is kept in the chat and in a new Calls panel.
- **Buddies speak with `say`** — Every Buddy message is a chat bubble, with cards for numbers and timelines, choices you tap to answer, and emoji reactions both ways. A Buddy can also change its look.
- **Agent library** — Browse, add and configure agents in Settings → Agents. A preset you turn off stays out of every agent menu.
- **Home Studio** — Every Grove starts with a Studio to chat in, before any project is added.
- **Project order** — Drag projects into the order you want, or move them from the menu on touch.
- **Chat and Permissions settings** — How chats behave while an agent works, and what agents may reach on this computer.

### Improved

- **Spawned sessions** — Sessions an agent starts sit under the session that started it in the sidebar, and are archived, restored or deleted along with it.
- **Agent Graph** — Child sessions fold by count, so large graphs stay readable.
- **Statistics** — Short ranges show activity by day and hour, in local time.
- **Voice input** — Live transcription where the speech provider supports it.
- **First-run setup** — Shown until it is finished or skipped, in either interface. Antigravity is downloaded in the background on first start.
- **Studio tasks** — Archiving keeps their files and says so.

### Removed

- **Voice Control** — Replaced by Agent Call.

## [0.15.4] - 2026-11-25

### Added

- **Workspace toolbar** — Every panel on the toolbar shows its name. A few are on it and the rest are under More; drag panels between the two and into the order you want, kept apart for Coding and Studio.
- **Fork from a reply** — Start a new session from any point of a conversation, with the history before it, where the agent supports it.
- **Steering** — A queued message joins the running turn when the agent supports it.
- **Prompt suggestions** — Shown as gray text in the empty composer; Tab or → takes one.
- **Speed** — Fast mode sits next to the model.
- **iOS app** — Sign in to a server behind a sign-in page.
- **Agent replies** — Choose whether they fold into the work summary.

### Improved

- **New Session** — Written in its task's workspace, with the panels at hand.
- **Comments** — One list and thread across Design, Sketch, previews and share links. A preview comment follows its text when the file is rewritten.
- **Panel icons** — One icon for each panel on desktop, touch, share links and chat.
- **Read-only tools** — Grove's read-only MCP tools are marked so agents can let them through without asking.
- **Failed messages** — A file or message that could not be sent says why, in place.

### Fixed

- **View zoom** — A zoomed page fits the window again; the composer no longer falls below the edge.
- **Free layout** — The toolbar shows which panels are open, and clicking an open one closes it instead of opening another.
- **Agents** — Auto update runs at startup and after a manual refresh.
- **Config** — Several Grove processes can change the config without losing each other's changes.
- **Touch** — Split and fold headers stay over the conversation, and banners clear the safe area.

## [0.15.3] - 2026-11-20

### Added

- **iPhone, iPhone Duo and iPad** — Touch layouts for phones and tablets. On iPhone Duo the panel buttons sit in the column beside the screen; folded like a laptop, the upper screen shows the conversation and the lower screen is a workbench with the plan, the branch and the agent; opened flat or on a wide screen, a panel and the chat sit side by side, with a divider you can drag.
- **iOS app** — Its own launch screen and icon, and the page follows the keyboard and safe areas.
- **Math in Markdown** — LaTeX with `$…$` and `$$…$$`, following Typora and Obsidian's rules.
- **Routines from a Task** — A task's chat can schedule a Routine that runs back in the same Task.
- **Faster PWA start** — The app's own files stay on the device.

### Improved

- **Floating controls on touch** — The header floats over the page, content scrolls under it, and buttons share one glass look.
- **Pinch zoom** — In file previews, the Memory graph and the Agent Graph.
- **Forms** — Next instead of Submit until the last question.

### Fixed

- **Design panel** — A task with no designs shows that, with its Project's design system one tap away.
- **Subagents in chat** — Messages to a subagent fold into its card, and its cards stay outside the work summary.
- **Pasting** — Text pasted together with files is kept.
- **Previews** — Fullscreen header, comment pins and a steady reading position.
- **Markdown** — The blank line between paragraphs that start in bold is kept.
- **Artifacts links** — Links the Artifacts panel can't open stay plain text.
- **Memory tools** — A slow memory tool times out on its own instead of cancelling the turn.

## [0.15.2] - 2026-11-18

### Added

- **Edit and delete shared comments** — People on a share link can edit or delete their own comments and replies; deleting a comment removes its thread.
- **Live comments** — Comments and replies, the agent's included, reach every open review, design board, sketch, file preview and share page as they are written, with no reload. Design and Sketch boards get a refresh button.
- **In-app share alerts** — A banner in Grove when someone comments or replies through a share link.

### Improved

- **Orbit on small screens** — Panel buttons that don't fit move under ⋯, the docked layout stands in while the window is too small for yours, and a phone turned sideways stays in the phone layout.
- **Opening a Session** — A quiet loading indicator while its history arrives.

### Fixed

- **Take control** — Taking over a session another window holds no longer leaves you read-only.
- **New chat on phones** — The composer stays above the keyboard, and Grove's agent picker no longer clashes with an Agent setting of the same name.
- **Markdown previews** — Keep their scroll position when the page around them updates.

## [0.15.1] - 2026-11-11

### Added

- **Sketch comments** — Comment on one element of a sketch, several, a group or an area of the canvas. Pins follow their elements; reply, resolve and send to the agent as with design comments. Share links carry the Task's sketches.
- **Share scope** — Each link shows the whole Task or the reviews, design boards, sketches and output files you pick, including Code Reviews of linked Projects. The scope can be changed later from the link's menu.
- **Share notifications** — You are notified when someone comments or replies through a share link.
- **Always show agent narration** — A chat setting that shows every agent reply as it streams, with thinking and tool calls expanded inline.
- **Background work** — Orbit lists what the agent keeps running, with elapsed time, and cancels what allows it (Agents on ACP v2).

### Improved

- **ACP 5.2** — Sign-in state shows before a prompt fails, and a sign-in made outside Grove resumes the request. Archiving and renaming a Chat reach the Agent, and a session the Agent no longer knows is retired without a failed resume.
- **New page config** — Config chosen on the New page goes out when the session is created and is restored on resume.
- **Session titles** — Your rename wins over the Agent's titles, which win over the first-prompt title.
- **Design panel layout** — The Sketch page gets the Design board's picker and view controls.
- **Test browser** — Uses the browser agent-browser was given, and where the download fails (as on Linux ARM64) tells the agent how to install Chrome or Chromium.
- **macOS downloads** — Separate DMGs for Apple Silicon and Intel instead of one universal DMG.

## [0.15.0] - 2026-11-10

### Added

- **Design (Studio)** — Agents design UI as HTML pages on a board you can play, edit, annotate and comment on, with one design system per Project. Import and export as a zip of plain files, or a page as a single HTML file or an image.
- **Share a Task** — Share a Task by link, read-only or with comments. People on the link see the changes, files and designs, read every comment thread and reply.
- **Browser control and computer use** — Agents drive a test browser per Task or, with your approval, your own browser, and can use the computer.
- **Plugins** — Grove opens to plugins through a host API.
- **Windows** — Grove runs on Windows.
- **First-run setup** — A new install checks for Node.js and Git and helps install them.
- **Grok Build** — Added as a built-in agent in place of Qwen Code.

### Improved

- **Comments** — Comments on an Artifacts preview are kept with the Task as threads, like design and review comments, and go to the agent when you send them. A comment follows its element when the content around it changes, and is marked when the element is rewritten or gone.
- **Startup** — Shows the step it is on, and no longer waits for the notification bundle to build.
- **Orbit** — Redundant subtitles are gone and subagents fold into live work.

### Fixed

- **Send to agent** — Stays available after switching sessions and while the chat is put away.
- **Machines** — Switching works everywhere and stays in place.
- **Chat** — Agent messages collapse and tool output is cleaner.
- **Orbit New page** — Keeps its agent config.
- **Memory** — No notification when memory organization finishes.
- **Computer use** — `computer_help` has its own input schema.

## [0.14.3] - 2026-11-05

### Added

- **Multiple machines** — Pair with other Grove servers and switch between them from the sidebar, behind a setting that is off by default. Each machine keeps its last page and selection.
- **Buddies across machines** — See every machine's Buddies and groups, create Buddies and groups on another machine, and reach them by @ mention or by name.
- **Transfers dock** — Track uploads and downloads; desktop downloads stream to disk and can be opened or revealed afterwards.
- **Terminal docking** — Dock the Orbit terminal on the left or at the bottom.

### Improved

- **Agent Graph replies** — A target's final response returns to the sender automatically, replacing `graph_reply`. Agents share session reading, search and queue tools with Buddies, and `graph_send` can interrupt.
- **Message delivery** — A sender hears when a message wasn't taken, with the reason, instead of reading it as sent.
- **Turn results** — Task Complete notifications, the Tray and Radio use the turn's final reply, and Buddy replies reach IM connections with no inbound message to answer.
- **Radio announcements** — Say who stopped or removed something, and announce queue removals.
- **Binary files** — Open an info page instead of reading them as text.
- **First paint** — Use the last theme instead of the dark default.

### Fixed

- **Installed app icon** — Install the icon chosen in Settings, without a black border on iOS.
- **Installed app restore** — Reopen on the page, Project and Task you left.
- **Agent sign-in** — Ask for a sign-in inside a Buddy's conversation, and fail at once when an Agent Graph target needs one.
- **Agent Graph dock** — Keep agent names and icons visible in a narrow dock.
- **Image lightbox** — Follow trackpad gestures without shaking.
- **Plugin actions** — Answer plugin `deliverAction` calls that end in a notice.

## [0.14.2] - 2026-11-03

### Added

- **Buddy group chats** — Chat with several Buddies in a group, with animations as groups and members come and go.
- **Read-only sessions** — Open sessions in a read-only mode.
- **Send behavior** — Choose whether sending while a turn runs queues the message or interrupts the turn.
- **Agent auto-update** — Update Agents automatically and guide first setup.
- **Editor project switching** — Switch to linked Projects from the editor.
- **Sidebar resizing** — Drag to resize the Orbit sidebar.

### Improved

- **Session memory** — Keep recent Sessions and Buddies in memory for faster switching.
- **Buddy work** — Buddies can interrupt Sessions, work on their queues, stay quiet on turns you needn't see, and update Routines field by field.
- **Buddy chat** — Fold finished delegations by when they ended, hide automatic approval notes, and highlight @mentions in the composer.
- **Mini Buddy** — Open collapsed, stay connected while collapsed, show groups, react to the cursor, and play an arrival when opened.
- **Buddy settings** — Leave Grove settings to the main app.
- **Remote GUI** — Show the launch page on remote GUIs too.

### Fixed

- **Terminal output** — Store only the final output of each ACP v2 terminal.
- **Mind map** — Open the full mind map above its dialog.
- **Grove-meta** — Read envelopes as text outside the bubble and stop an Agent's echo showing raw grove-meta.
- **Plain HTTP** — Stop relying on `crypto.randomUUID` over plain HTTP.
- **Cancelled turns** — Stop notifying about turns the user cancelled.
- **Phone composer** — Keep the composer clear of the home bar.

## [0.14.1] - 2026-11-03

### Added

- **Terminal app** — `grove tui` is now a thin client of the Grove server, with projects, tasks and sessions beside the chat; `grove cli` runs sessions from scripts and agents, locally or on another machine.
- **Launch window** — Pick Web, App, CLI or Remote from one launcher, plus a mini Buddy window.
- **Buddy messaging** — A messenger-style Buddy list with pins, gestures and @-mentions; Buddies can message each other and hand on files.
- **Telegram and Slack** — Connect Buddies to Telegram and Slack with live turn progress.
- **Per-task AI usage** — Task statistics show AI usage instead of file-edit counts.
- **New session button** — Start a local session from the sidebar Sessions header.

### Improved

- **Memory graph** — Load up to 600 memories and their relations so the star map's clusters show.
- **Theme preview** — Preview a theme only after the pointer rests on it.
- **Usage ring** — Color the context ring by severity, matching its hover card.
- **Plugin sandboxing** — Plugins run sandboxed and require approval.

### Fixed

- **Quota parsing** — Keep showing quota when Claude, Kimi or Synthetic omit a window.
- **Mobile header** — Keep the header on screen after the keyboard closes.
- **Remote security** — Harden `grove remote` behind reverse proxies and keep worktree HTML and SVG off Grove's origin.
- **Composer** — Restore the orbit marquee speed.

## [0.14.0] - 2026-11-02

### Added

- **Buddies** — Persistent Buddies with chat, routines, delegation, and paged history.
- **Orbit plugin pages** — Host plugin pages inside Orbit with theme and navigation bridging.
- **Standalone review** — Review changes on their own page with merge readiness checks and sending open comments to agents.
- **Project default links** — Set linked projects at the project level for tasks to inherit.
- **Artifact downloads** — Download task artifacts as a zip archive.

### Improved

- **Orbit redesign** — Rebuild Orbit pages, workspace, review, projects, overlays, and first run on a shared UI kit.
- **Chat timelines** — Consolidate tool activity into persistent expandable timelines and answer requests inline.
- **Icons** — Replace the generic bot icon with context-specific icons.

### Fixed

- **Desktop titlebar** — Preserve window dragging and double-click maximization.
- **Orbit sidebar** — Keep the chosen sidebar mode when resizing windows.
- **IME input** — Prevent the IME confirmation Enter from sending a new chat.
- **Lightbox** — Isolate Escape handling between preview instances.
- **Session targets** — Reset unavailable session targets to auto new.
- **Project registration** — Report database errors without panicking.
- **Transcript selection** — Keep selection gutters transparent in WebKit.

## [0.13.1] - 2026-10-30

### Added

- **Session and task organization** — Pin sessions to the top, browse archived sessions and tasks, and reorder tasks by dragging.
- **Linked project reviews** — Read, add, and reply to review comments across linked projects from Studio and Grove's MCP tools.
- **Session attention** — Show pending input requests and unread completions in the Orbit sidebar.

### Improved

- **Orbit navigation** — Refine sidebar layout and startup screens, and support swipe gestures for the mobile drawer.
- **Code review** — Refine diff styling and navigation between linked project reviews.

### Fixed

- **Rename diffs** — Detect committed and untracked file renames, retain pure renames, and display their original paths without changing the repository index.
- **Chat drafts** — Preserve drafts when session navigation and background completion events overlap.
- **Mobile composer** — Refit session options as agent controls load or change to prevent overflow.
- **Message actions** — Show assistant message actions on the final response after a turn finishes.

## [0.12.12] - 2026-10-28

### Added

- **ACP sessions** — Support ACP v2 sessions and more resilient MCP setup.
- **MCP connections** — Discover and connect packages and remote servers with unified authorization, and edit saved server display names.
- **Linked projects** — Navigate from tasks to their linked projects.
- **Application icons** — Choose from selectable Grove icon styles.

### Improved

- **ACP integration** — Update the agent client protocol and preserve message identities and session metadata across history and live updates.
- **Memory graph** — Soften graph connections and remove the sidebar beta badge.

### Fixed

- **Agent connections** — Recover sessions, report connection and marketplace errors more clearly, and trust system certificates for registry requests.
- **Chat** — Search visible conversation content, support larger attachments, and clean up previews and history limit hints.
- **Remote clients** — Keep remote GUI configuration separate from local settings.
- **Memory and graph editing** — Protect metadata updates, report read errors, and retain edge forms after dragging.
- **Navigation and dialogs** — Improve Island navigation, preserve click-open panels, restore dialog surfaces, and scope Escape handling to active controls.
- **Mobile composer and permissions** — Keep the composer open during control interactions and truncate resolved permission messages to one line.
- **HTML preview** — Navigate relative file links correctly.
- **Extensions** — Explain attention status more clearly.

## [0.12.11] - 2026-10-21

### Added

- **Task mentions** — Mention active tasks directly from Coding and Studio projects, with task names and icons in the composer.

### Improved

- **Idle agent runtimes** — Reclaim idle agent processes when their sessions can be restored safely, and reconnect on demand while protecting active work and pending interactions.

### Fixed

- **Project mention picker** — Refresh project choices while keeping cached results available, keep the project root selectable during loading, and prevent loading rows from being selected.
- **Mobile request authentication** — Sign the serialized URL so tasks with Chinese names and other encoded paths work with trusted-device and passkey connections.
- **Recent chat history** — Keep Memory, Todo, plans, and subagent activity within the selected turns; avoid stale subagent cards on reconnect while retaining active work and pending interactions.
- **Resource Monitor memory** — Use process footprint on macOS, identify each platform's memory measurement, and indicate incomplete readings.
- **Feishu QR connections** — Request the messaging permissions and card interaction subscriptions needed during QR authorization.

## [0.12.10] - 2026-10-18

### Added

- **Resource Monitor** — Inspect Grove-managed CPU, memory, and storage in Settings with interactive charts and drilldown. Track agents by session, roll up child processes, and include worktrees and grouped database files in storage usage.
- **Native iOS client** — Connect to saved Grove servers with authenticated HTTP and WebSocket transport, and recover connections when returning to the foreground.
- **Terminal authentication** — Sign in to supported agents from Grove and retry the connection after authentication.
- **Session activity** — Show agent notices and context compaction in chat history, and inspect native subagent activity in a dedicated panel with supported interaction controls.
- **Native plan operations** — Display structured agent plans and restore their updates from conversation history.

### Improved

- **ACP integration** — Upgrade to Rust SDK 3.4.0 and Schema 1.12.0, including stable elicitation, original tool names, and Codex terminal output extensions.
- **Client system prompts** — Append Grove instructions through the native client system prompt capability when supported, while preserving the existing fallback.
- **Work summaries** — Keep routine work collapsed while leaving notices and subagent activity visible in the conversation.
- **Settings** — Use consistent icon backgrounds, distinct colors, and concise section descriptions.

### Fixed

- **Todo history** — Restore main-session Todos to the Todo panel without duplicating them in the chat transcript.
- **Interrupted compaction** — Stop stale compaction indicators after cancellation or runtime exit while retaining summaries and preserving active work during reconnects.
- **iOS connection recovery** — Keep the current server usable when an inactive server's local listener cannot recover.
- **Agent configuration pickers** — Preserve the last loaded agent choices while refreshing the catalog.
- **Code review diffs** — Surface diff failures and support comparison targets that only exist on the remote.
- **Windows window and tray** — Preserve the desktop window and restore access from the tray.
- **Studio replies** — Avoid creating output documents for conversational replies unless a deliverable is requested.

## [0.12.9] - 2026-10-13

### Added

- **WeChat Connect** — Authorize personal WeChat with a QR code and use private messages to select targets, configure sessions, and respond to permission requests and forms.
- **Feishu turn progress cards** — Show live agent progress in one card per turn, then replace it with the final answer.
- **Remembered sign-in and login devices** — Stay signed in across visits and manage authorized devices from settings.
- **Pending message controls** — Track delivery and queue messages immediately; preview and edit complete pending messages, including attachments.
- **Collapsible file change summaries** — Collapse long change summaries in chat to keep conversations easier to read.

### Fixed

- **Mobile navigation and composer** — Preserve workspace and task navigation across refreshes, improve mobile project tabs and message input, and restore remote dashboard actions.
- **Agent catalog persistence** — Keep uninstalled agents removed and refresh marketplace, settings, and session pickers after catalog changes.
- **Agent icon themes** — Adapt monochrome agent artwork to light and dark themes while preserving colored icons.
- **Plugin asset authorization** — Refresh plugin asset sessions after authorization changes.
- **Windows taskbar icon** — Display Grove's application icon explicitly in the taskbar.
- **Blitz window controls** — Keep interactive controls outside draggable window regions.
- **Connection diagnostics** — Report connection and startup errors without routine diagnostic noise.

## [0.12.8] - 2026-10-03

### Improved

- **Windows ARM64 release** — Publish a native Windows ARM64 archive with each release.

### Fixed

- **Mobile chat sending** — Messages send from HTTP LAN sessions without a secure-origin UUID error.
- **Chat draft delivery** — Keep the message in the input while delivery is pending; unlock it for editing or retry after failure, timeout, or cancellation. Prevent duplicate sends during attachment upload.
- **Upgrade verification** — Preserve GUI support when updating and verify the installed version without mistaking a replaced Linux binary for a failed upgrade.
- **Release CI** — Resolve Clippy errors under the current GitHub Rust toolchain.

## [0.12.7] - 2026-10-02

### Added

- **Explicit upgrade command** — Run `grove upgrade` to check for and install updates on demand.
- **Chat history loading controls** — Configure how much conversation history the browser loads.

### Fixed

- **Windows paths and folder browsing** — Folder selection and file paths work more reliably on Windows.
- **ACP chat recovery** — Refresh restores delivery state and reconnects to existing sessions more reliably.
- **Mobile file navigation** — Opening a file shows one workspace panel without overlapping chat or info panels.
- **Sidebar mode controls** — Mode controls are simpler to use.
- **Preview comments** — Comments remain available instead of being removed automatically.

## [0.12.6] - 2026-09-24

### Added

- **Plugin prompt middleware** — Plugins can shape agent prompts through lifecycle hooks.
- **Plugin IM Connect providers** — Plugins can provide IM Connect integrations.

### Fixed

- **Remote assets and code copy** — Remote clients load authenticated assets reliably, and code blocks can be copied again.
- **Mobile session controls** — Hidden session actions no longer interfere with the mobile chat interface.
- **Remote GUI tray** — The desktop tray remains available for remote sessions.
- **Notification routing** — Banners appear on the active client.
- **File chip navigation** — File chips open through authenticated probes.
- **Artifact file menus** — Menus for files near the bottom of the panel stay within the viewport.

## [0.12.5] - 2026-09-17

### Fixed

- **Mobile chat composer** — Sending a message works on the first tap instead of requiring a second tap.
- **Image lightbox layering** — Image previews render above the sidebar when opened.
- **Feishu media messages and assets** — Feishu media messages are supported, and required package assets are included.
- **Feishu reconnect settings** — Reconnect defaults and connection settings stay aligned.

## [0.12.4] - 2026-09-15

### Added

- **Feishu and Lark IM connections** — Connect Grove to Feishu and Lark conversations for remote agent interaction.

### Improved

- **Mobile feature pages and chat composer** — AI, automation, memory, skills, and stats surfaces adapt better to mobile layouts, with a more usable mobile task composer.
- **Live chat continuity** — Active chat history remains available when switching between tasks.

### Fixed

- **Mobile plugin assets** — Plugin frames and icons authenticate reliably when loaded from mobile clients.
- **Attention event routing** — Attention notifications are routed safely across Grove surfaces.

## [0.12.3] - 2026-09-09

### Added

- **Agent voice** — Agents can speak their responses aloud through a speak tool with dedicated session runtime.
- **Companion extension protocol v2** — Companion extensions now negotiate a v2 handshake.
- **Smarter memory automation** — Scheduled memory organization runs are skipped when there is nothing to organize.

### Improved

- **Turn-based task chat scrolling** — Chat conversations virtualize turn by turn, keeping long sessions smooth and scroll positions stable.

### Fixed

- **Cross-project notifications and chat scroll** — Notifications route to the correct project, and stale scroll state no longer lingers when switching chats.
- **GUI IPC from remote origins** — App commands originating from remote origins are no longer rejected by the IPC ACL.
- **Review and tray reliability** — Review base resolution falls back correctly, tray restart detection works, Zai credit reporting is accurate, and work sessions keep alive.
- **Memory automation resilience** — Run status stays accurate after failed attempts, and a failed run no longer wedges the single-flight guard.
- **Task and chat input handling** — The new task dialog no longer leaks Enter into the `task.open` shortcut, queued message edits keep their ordering, and agent identity renders correctly in chat.
- **Content rendering** — Media embedded through MCP tools displays in tool results, and Markdown ordered lists number correctly.
- **History compaction** — Compaction no longer truncates old events.
- **Plugins and companions** — Plugin catalog lifecycle behaves reliably, and TUI-only mode no longer enforces a multiplexer requirement.

## [0.12.2] - 2026-08-13

### Added

- **Unified extension catalog** — Skills, plugins, and MCP servers can be discovered, filtered, inspected, and installed from one Extensions workspace, with source, installation, and agent-aware views.
- **Interactive memory organization** — Memory organization runs can ask for guidance while preserving clearer graph, documentation, and read-visibility context.
- **Archived session restore** — Archived chat history can be restored directly from its history actions.

### Improved

- **Recoverable automation runs and standard cron schedules** — Runs remain actionable while waiting or after an agent error, and five-field schedules now use standard Sunday `0`/`7` through Saturday `6` semantics when calculating their next execution.
- **Task chat and preview workflows** — Live chats keep their session controls through transient list refreshes, narrow composers retain settings in the overflow menu, virtualized conversations preserve their scroll position, and preview comments stay anchored to the exact selected text.
- **Extension and plugin management** — Extension sources expose clearer install state and agent bindings, while plugin installation finishes with a focused success handoff.
- **Session activity and lifecycle** — Meaningful chat activity updates recency consistently, while session cleanup and archived-history actions remain available across lifecycle states.
- **Working agent memory retrieval** — Agent instructions more reliably retrieve durable project context before substantive work.

### Fixed

- **Plugin and companion startup** — Companion installs require a valid manifest, plugin sidebars load their own declared entry, and plugins with `exec` permission can launch installed Node-based command-line tools.
- **Blitz task discovery and ordering** — Projects preserve workspace membership, repair missing task-group placement, and keep task ordering stable across views.
- **ACP lifecycle diagnostics** — Routine shutdown noise is suppressed without hiding actionable session and plugin failures.

## [0.12.1] - 2026-08-06

### Added

- **Agent configuration and memory workflows** — Agent selections reconcile with installed capabilities, recalled project memories are visible in task chat, and legacy Studio memory migration refreshes existing task instructions.

## [0.12.0] - 2026-08-05

### Added

- **Project memory** — Projects can capture durable logs and entities, organize them into a navigable memory graph, and expose memory workflows to agents and automations.
- **ACP v1 sessions** — ACP agents now support authentication, reconnect and import flows, session deletion, cancellation, terminals, plans, modes, configuration options, and form or URL elicitation.
- **Project archive and restore** — Projects can be archived from the project list and restored later without deleting their data.

### Improved

- **Memory organization and agent context** — Memory agents receive clearer project context, safer organization behavior, and dedicated navigation shortcuts.
- **Full-file previews** — Review and task surfaces now share one full-file renderer for consistent Markdown, HTML, image, and comment behavior.

### Fixed

- **ACP session commands and notifications** — Session-scoped slash commands remain available, and elicitation requests can trigger desktop notifications.
- **Homebrew hook discovery** — Active base URL lookup is gated correctly on macOS Homebrew installations.

## [0.11.10] - 2026-07-28

### Added

- **Contextual comments across chat and previews** — Selected content in chat, Markdown, HTML, and diff previews can be carried into contextual comments, with clearer diagnostics when chat rendering fails.
- **Native file actions** — Files can be dragged to native applications and revealed in the system file manager directly from task and review views.

### Improved

- **Document and HTML previews** — Markdown preserves document semantics while HTML previews fit their content more reliably, with consistent comment interactions across preview surfaces.
- **Large chat and review performance** — Task chat and multi-file diffs virtualize long content while preserving search, scrolling, selection, and interaction stability.

### Fixed

- **Streaming chat and tool-call rendering** — Streamed messages, thought state, edit paths, tool details, and ACP updates render consistently as conversations evolve.
- **Project selection on headless Linux** — When a native folder picker is unavailable, project selection falls back to the web picker.

## [0.11.9] - 2026-07-23

### Added

- **Richer completed-turn presentation** — Completed chat turns now have a clearer, more polished presentation, and notifications can be cleared all at once.
- **Markdown worktree resources and HTML previews** — Markdown now resolves local file resources consistently, including raw HTML rendered with worktree-relative iframe sources.

### Improved

- **Reliable diagnostics and quota badges** — Web sourcemaps are emitted for crash diagnostics, while providers can customize their aggregate quota badge.

### Fixed

- **Chat and agent reliability** — Billion-token counts and voice-command IDs are formatted correctly, agent icons resolve from display names, onboarding installs automatically, and the app recovers from white-screen crashes.
- **Code Review file and diff interactions** — Binary and image files render directly; preview availability is capability-aware; and split-diff selection, copying, hovering, and expand/collapse controls work correctly.

## [0.11.8] - 2026-07-13

### Added

- **Conversation minimap** — A navigable minimap for long chats, with height capped and previously-invisible ticks now rendered.
- **Compact queue send mode** — The message queue now pauses while editing a queued message, plus a new compact send mode for queuing.
- **Drag file cards into chat from Artifacts** — File cards in the Artifacts tab can now be dragged into the chat composer as file chips, matching the existing behavior from the file tree.

### Improved

- **Folder mentions in chat search** — `@` mentions now match folders, search scoring is tuned, and the result limit is raised to 20.
- **Island project switcher** — "Add Project" and "Manage Projects" are now reachable from the island sidebar's project switcher.

### Fixed

- **Code Review diff refresh** — The diff view now retriggers correctly after the cache is cleared.
- **ACP WebSocket cleanup** — The chat WebSocket is now properly closed when an ACP session ends.
- **Agent seeding race on fresh installs** — Boot-time registry refresh, curated-agent seeding, and the PATH-binary scan are now serialized, fixing a race where seeding could finish before the registry cache loaded and leave 0 agents seeded.

## [0.11.7] - 2026-07-07

### Added

- **Dynamic Island sidebar** — A new macOS-style "island" sidebar mode bundles live-activity alerts, permission handling, and theme polish into a compact floating surface.
- **Current-project tasks in the command palette** — `Cmd+K` now lists the active project's tasks as commands, so you can jump between them without leaving the palette.

### Fixed

- **Pasted file collisions in chat** — Simultaneous file pastes no longer collide; each gets a unique timestamp in the working tree. Sidebar dropdown clipping in the chat layout is also corrected.

## [0.11.6] - 2026-07-01

### Added

- **Interactive table preview** — CSV/TSV/JSONL/XLSX artifacts opened from task Artifacts or Studio resource pages now render as a sortable, filterable data grid instead of raw text.

### Improved

- **Downloads view folder navigation** — The open-folder icon now respects the current subpath instead of always jumping to the root.
- **Chat and editor polish** — Removed an arbitrary version limit, smoothed chat scrolling, and refined the task editor layout.

## [0.11.5] - 2026-06-19

### Added

- **Voice control** — Push-to-talk voice input with a settings panel and a command catalog for hands-free task navigation.
- **Resizable session rail in chat** — The session list sidebar can now be drag-resized; the resizer hit-area and bash chip label are corrected alongside it.
- **JSONL file rendering** — Chat and Studio now syntax-highlight `.jsonl` files as newline-delimited JSON.

### Fixed

- **Artifact display names** — File display names in the artifacts panel no longer include the current subdirectory prefix.
- **Blitz task tooltips** — Truncated task names in Blitz mode show a tooltip; project-type tag is now visible.
- **Blitz / tray navigation** — Notification navigation in Blitz mode and "Open in app" from phone tray now route correctly.
- **Plugin-development docs bundled** — `docs/plugin-development.md` is now included in the published crate.
- **Terminal ESC no longer exits workspace** — Pressing Escape inside the terminal now reaches the PTY (vim, shell readline, etc.) instead of closing the workspace. The `task.close` command is suppressed while the terminal panel has focus.
- **Chat scroll auto-stick** — Auto-stick re-arms correctly when new rows arrive; streamed thought chunks grow in place rather than emitting separate entries.
- **Chat scroll flicker and project palette refresh** — Eliminated a scroll flicker during streaming; project palette now refreshes after a project rename.

## [0.11.4] - 2026-06-11

### Added

- **Menubar tray sync to phone with reply + voice** — The menubar tray panel now mirrors to the mobile shell so notifications, replies, and push-to-talk voice work from a paired phone.
- **Streaming speech-to-text** — Audio capture supports a streaming STT mode for lower-latency dictation in chat.
- **Configurable push-to-talk hold delay** — Audio settings expose the hold-delay threshold so users can tune their PTT trigger.
- **Editor / Studio "Open in default app"** — Right-click an asset to hand it to the OS's default application.
- **Drag-to-resize sidebars in Editor and Code Review** — File-tree sidebar in the Editor panel and both Code Review sidebars are now drag-resizable.
- **Per-project last-view memory** — The web shell remembers each project's most recent top-level view and restores it on re-entry.
- **Agent-graph reply reminders** — Opt-in nudge for stalled allies; the underlying reply instruction is now more forceful and client-agnostic.

### Improved

- **Unified agent marketplace data flow** — Refactored ACP marketplace into a single data path with a v2.5 → v2.6 storage migration.
- **Agent usage layer split** — `agent_usage` is now `providers/` (pure API) + `agents/` (auth + dispatch), clarifying responsibilities.
- **Auto-update prompts translated to English** — Update prompts and client messages are now English-only; stray emojis removed.
- **Editor refresh and image cache** — File preview now passes `fileName` through to enable syntax highlighting; editor refresh and image cache behavior are corrected.

### Fixed

- **Enter-to-send during ACP connect** — Chat no longer fires a send while the ACP session is still connecting; a connecting hint surfaces if Enter is pressed early, while typing remains allowed.
- **Default agent reset on startup** — Web no longer resets the Claude/Codex default agent back to Gemini on startup.
- **Global hotkeys after webview reload** — Hotkeys keep working after a webview reload.
- **Hermes missing from default agent dropdown** — Added Hermes to `BUILTIN_ACP_AGENTS` so it appears in the picker.
- **OpenCode mode detection** — ACP now extracts modes from `configOptions` as a fallback for OpenCode.
- **Permission panel stale error** — Panel collapses on the "is no longer pending" stale error instead of getting stuck.
- **Agent quota popover scroll** — Header and footer are pinned; only the body scrolls.
- **Chat search viewport jump** — Search no longer yanks the viewport back to the current match while scrolling.
- **ANSI colors in tool output** — Tool output chips and bash response now render ANSI colors.
- **TaskChat scroll behavior** — Uses `auto` scroll behavior to prevent a blank viewport.
- **Code Review search highlight in focus mode** — Cross-span search highlight and sidebar search work correctly in focus mode.
- **Folder picker, audio errors, preview sandbox** — Folder-picker cancel handling, audio error UX, and preview iframe sandbox are all corrected.
- **iOS PWA standalone polish** — Eliminated zoom and bottom-gap; safe-area insets are now respected.
- **macOS traffic lights on mobile/web** — Conditionally avoided on mobile and web viewports.
- **Code-review follow-ups for v0.11.3** — Addressed outstanding review findings from the prior release.

## [0.11.3] - 2026-06-04

### Added

- **Plugin system — panels, sidebar, MCP, backend, chat & events** — Registry-driven plugin architecture lets any panel type, sidebar entry, MCP tool, backend hook, or chat event handler be contributed without touching Grove core. Plugins mount via a shared registry; skills can be authored, installed, and iterated directly from the chat surface.
- **PWA support** — Service worker with `no-store` cache strategy, maskable Android adaptive icon, CF-Access-compatible manifest link, and `Cache-Control: no-cache` on `sw.js` so browsers always fetch the latest worker without stale-cache surprises.
- **Deep link handling, Studio nav shortcut, compact dashboard UI** — Opens Grove directly to the right project from an OS-level URL; adds a Studio navigation keyboard shortcut; compacts the dashboard layout; refactors hooks for code reuse.
- **Adaptive tray / app icons** — Icons switch automatically with the system light/dark mode; macOS mobile header is alignment-corrected.
- **Smart git URL parsing** — Strips web-UI path fragments (`/tree/branch`, `/blob/branch/file`) from pasted GitHub/GitLab URLs so the project dialog accepts browser URLs without manual trimming.
- **Local skill management** — AI agents can author, install, and iterate on skills stored in `~/.claude/commands/` without leaving the chat session.

### Improved

- **GUI-only handlers feature-gated** — HTTP handlers that only make sense in a GUI build are now guarded with `#[cfg(feature = "gui")]`, eliminating dead-code warnings in non-GUI (TUI/CLI) binaries.
- **Service worker and Cache-Control consolidated** — SW fetch handler simplified to a single pass-through; `Cache-Control` headers unified in the axum middleware layer for consistency.

### Fixed

- **Sibling-chat `@` mentions sorted by recency** — The mention dropdown now orders sibling sessions newest-first instead of insertion order.
- **Tasks page hotkeys released when hidden** — Scope/context keys (j/k navigation, etc.) are properly released when `TasksPage` unmounts, preventing keystrokes from bleeding into other views.
- **Deleted-then-recreated file shows as untracked** — A file that was deleted and then recreated now appears as untracked in the git status panel rather than disappearing entirely.
- **Code Review: search refocuses on re-trigger; diff flex padding** — The code-search input correctly refocuses when retriggered; the diff panel flex layout no longer collapses its padding unexpectedly.
- **macOS IME `Shift+punctuation` bridged to PTY** — Sequences like `Shift+;` → `:` generated by the macOS IME now reach the terminal PTY correctly instead of being swallowed.
- **Hotkey `Mod`/`Shift` matching is now exact** — Bare letter shortcuts no longer accidentally fire for key combos that require an explicit modifier.
- **Code Review virtual files no longer leak into Changes mode** — Comment-based virtual file entries are filtered out of the Changes file list where they don't belong.
- **`NewTaskDialog` branch dropdown no longer clipped** — Removed `overflow-hidden` that was cutting off the branch picker popover.
- **Enter key restored after ESC from Workspace** — Pressing ESC in the Workspace view and then returning to the task list left the Enter key non-functional; fixed.
- **macOS notification permission banner hardened** — Edge cases in the permission-request flow that could leave the banner in a broken state are resolved.
- **Hover-scroll loop in command palettes fixed** — Hovering over palette items no longer triggers a feedback loop that caused unintended scrolling.
- **WAF `_sm_*` params stripped before HMAC validation** — WAF-injected query parameters starting with `_sm_` are now ignored during mobile HMAC signature verification, preventing spurious auth failures behind certain CDNs/WAFs.

## [0.11.2] - 2026-05-31

### Added

- **Web-based folder picker with native fallback** — New `FolderTreePickerDialog` lets you browse and pick a folder from the web/GUI surface when the native OS picker is unavailable, backed by a `/api/v1/folders/list` endpoint and a `listFolder` API client. Mode-based dispatch chooses native vs in-app picker, with cross-platform path handling. The dialog is restyled with the liquid-glass chrome to match the rest of the window.
- **Configurable keyboard shortcut system** — A scoped command registry powers a configurable, context-aware shortcut system: commands are gated by scope (palette, editor, file preview, etc.), the ⌘K palette toggle and exclusivity are formalized, and a help overlay surfaces the active shortcut hints. Includes a file-preview proof-of-concept consumer of the registry.
- **Code Review: hide viewed files + auto-saving reviewed state** — File-tree sidebar can hide files you've already viewed; reviewed state auto-saves statelessly and the view jumps to the first unviewed file on open. You can also send a Code Review comment straight into the active agent's chat session. Each agent's model now renders as a dimmed subtitle.
- **Interactive CLI auto-update prompt at startup** — CLI installs prompt to self-update at startup instead of silently lagging behind the latest release.

### Improved

- **ACP upgraded to 0.12 with resume / delete / close** — Session lifecycle gains explicit resume, delete, and close operations; fixes a double-replay on `traecli` history load.
- **Fuzzy matching prioritizes consecutive matches and shorter paths** — File/command fuzzy search ranks consecutive character matches and shorter path lengths higher, surfacing the intended target sooner.
- **Zoom controls, responsive toolbar, and autocomplete key handling** — Refined zoom controls, a toolbar that adapts to width, and corrected autocomplete key-event propagation.

### Fixed

- **Unmodified navigation/editing keys no longer leak out of focused inputs** — Keys like j/k and editing keystrokes are suppressed from global navigation handlers while an input is focused, so typing in a field doesn't trigger task navigation.
- **Terminal streaming UTF-8 splits and resize lag** — Multi-byte UTF-8 characters split across stream chunks no longer corrupt terminal output, and layout resize lag on the terminal is resolved.
- **Combined review feedback addressed** — Folds in fixes from loop-review, superpowers, and codex review passes, including folder-picker review feedback.
- **Non-macOS build warning silenced** — Unused `main_window` warning on non-macOS GUI builds removed.

## [0.11.1] - 2026-05-28

### Added

- **Floating glass-panel chrome with macOS overlay title bar** — Tahoe / Raycast-style window: sidebar and main are 12px-inset rounded-2xl panels separated by a gap, the OS title bar is overlaid (traffic lights float inside the sidebar at 24,32), and an invisible 24px top strip serves as a universal drag region wired through `Tauri startDragging()`. Applies to both Zen and Blitz modes; BlitzPage logo gains `data-window-drag-strip` so dragging from the logo also works. New `glass-panel` / `glass-popover` / `glass-overlay` / `glass-control` utility classes in `index.css`, plus a scroll-to-show scrollbar behavior scoped to `.blitz-area` (driven by `body.grove-scrolling` set on any scroll with 900ms decay). BlitzPage cmd-chip cleanup gets layered fallbacks (keyup / blur / visibilitychange / 3s safety timer) so chips never stay stuck when the OS swallows the Meta keyup.
- **12-color custom theme system** — Author your own theme: 12 named color slots with live preview, file-based `.grove-theme.json` sharing (drop a file onto Settings to import; export to share), and a global pop banner announcing theme installs across all windows. Each slot validates input via `CSS.supports` (rejecting `var()`, keywords, and malformed values), validates the 10-color `accentPalette` shape, and stamps a `crypto.randomUUID()` id on every theme. `ThemeContext` memoizes the provider value and uses `AbortController` on PATCH; `RadioPage` refetches `/api/v1/config` and caches custom themes + auto-mode slots in refs to honor the user's slot choice for this device's system color scheme. TUI's `save_theme_config` preserves slot assignments and writes mode/light/dark via `Theme::is_light()` + `web_id()`; backend deduplicates on `CustomThemeConfig` equality before broadcasting `RadioEvent`.
- **Code Review auto-refresh on agent turn finish** — When an ACP turn completes, Code Review silently refreshes the active diff without flashing a spinner or resetting scroll position. Mode-switch effect no longer depends on `fromVersion` / `toVersion` (read via refs), eliminating the double-fetch + scroll-jump on every dropdown click. Manual refresh and silent refresh are now separate paths — silent refresh only invalidates the active file's cache (not the whole-cache wipe). `localStorage` persistence dedupes via `lastPersistedRef`, initialized from the cached snapshot to skip the first redundant write.
- **ACP Chat: Sketch @ mentions in Studio projects + folders for external projects** — `@sketch` mention category gates on `isStudioProject` (no longer surfaces in code-only repos). External projects gain folder support in their file mention dropdown. Mention dir extraction normalizes the trailing slash and skips absolute paths.

### Improved

- **Code Review header caches version comparison + layout options per task** — Header version-selector state and layout options are keyed by `(workspace_id, task_id)` so switching back to a recently-viewed task restores the prior comparison without re-fetching. `buildVersionOpts` and `reconcileVersionSelection` extracted as helpers; reconciliation runs in all three commits-fetch sites (initial load, mode switch, manual refresh). `buildVersionOpts` no longer skips `commits[0]` — every commit between Base..HEAD gets its own Version entry (prior `skip_versions` logic silently dropped a Version when the worktree was clean).

### Fixed

- **ACP resume failure now surfaces the error instead of silently creating a new session** — Removed the auto-reconnect-then-fresh-session fallback in the ACP WebSocket bridge. When `session/resume` fails on agent restart, the failure now propagates up to the user (with a clear error panel) rather than silently spawning a new session and discarding the original conversation. Duplicate "Resume session failed" emit removed from `acp/mod.rs`. (Frontend reconnect logic on `TaskChat` still has its exponential backoff for transient WS drops — capped at 5 tries with per-chat timer cancellation, but resume-failure substring matches skip the backoff.)
- **Bezier sparkline no longer dips below baseline** — Activity chart's Bezier curve control points are clamped to `>= 0` so smoothing between two equal-or-near-zero values can't produce a dip below the x-axis. `t=0` collapse when an endpoint is on the baseline avoids the kink at zero-crossings.
- **Long task names no longer overlap header buttons in ACP Chat** — Title wrapper uses `min-w-0` (not `flex-1`) so the title truncates with an ellipsis instead of pushing New + Fork buttons off the right edge.
- **Workspace layout no longer carries stale state across task switches** — FlexLayout containers force-remount on task switch via key; project-reset effect uses `isInitialMount` instead of `initialTaskId` presence (the latter froze the workspace across project switches when an unresolvable `initialTaskId` persisted).
- **Cross-project task views resolve `isStudio` / `isGitRepo` from the task's own project** — `IDELayoutContainer`, `TaskInfoPanel`, `FlexLayoutContainer`, and `TaskChat` now resolve project context via `task.projectId` rather than the globally-selected project, so opening a Studio task in Blitz mode shows the correct tab bar (Studio tasks no longer surface Code Review / Git / Comments).
- **Cost estimation accuracy for new models** — `pricing.ts` sorts model match keys by length descending so `gpt-4o-mini` wins over the `gpt-4o` prefix (was a 16× cost overestimate for mini). Added current Claude 4.x, GPT-5, o-series, and Gemini 2.5 rates. Agent-stacked cost mode computes `avg_cost_per_token` from non-reporting agents only (was double-counting); `cost_total > 0` + `est = 0` now distributes 3-way to match `TokenSplitBar`.
- **Task editor saves on unmount** — `TaskEditor` auto-saves on unmount and awaits the save before switching files, so a dirty buffer's edits aren't silently lost on rapid file switches.
- **Path traversal hardening in `serve_remote_file`** — Rejects backslash / absolute / `..` / `.` segments via segment-equal check (not substring `contains`, which false-positived on legitimate filenames containing two dots).
- **Extension status check no longer polls every 5s** — New `/api/v1/extension/status` endpoint returns the live session state without spinning up a WS bridge or producing 400 noise. `useExtensionConnection` polling hook deleted; `SettingsPage`, `InstallExtensionDialog`, `TaskChat` fetch once on mount; `AddLinkDialog` fetches on dialog-open with a `tabsFetched` flag for the badge.

## [0.11.0] - 2026-05-26

### Added

- **Chrome companion extension + AI browser MCP tools** — End-to-end "AI drives the user's authenticated Chrome": 5 `grove_browser_*` MCP tools (open/snapshot/interact/extract/screenshot) on the existing agent_graph SSE listener, with `open` returning a Chrome tab_id that the other four require — no more active-tab sniffing; `screenshot` returns MCP image content (no token bloat). New MV3 companion extension at `grove-extension/` WS-bridges to `/api/v1/extension/ws` with on-demand DOM injection via `chrome.scripting.executeScript` (no `<all_urls>` content script). Auth via `~/.grove/extension-token` (POSIX 0600, atomic tmp+rename, constant-time compare) with a single-instance lock — second extension instance refused with AUTH_ERROR + Close(1008). Per-task Chrome Tab Group via chat_id → session → task lookup. @-mention browser tabs in chat: dropdown picks from open tabs; chip serialized as `<grove-meta v=1 type=browser_tab>`; renderer shows favicon + 40-char truncated title. New Settings → Browser Control section.
- **In-app companion installer wizard** — Replaces the broken "Download Package → GitHub source tree" link with a native 2-step install wizard backed by rust-embed of `grove-extension/dist`. New `/extension/install` unpacks into a `grove-companion/` subfolder under the user-picked path (leaves user dirs clean), `/extension/browse-install-folder` opens the native OS folder picker, `/extension/reveal-path` + `/extension/open-chrome` use LaunchServices (macOS) / xdg-settings (Linux) to detect default browser and auto-forward `chrome://extensions/` on Chromium browsers. Drops the ad-hoc loopback auth-token handshake and the popup's unused Active-Tab / Sync UI; port scan widened to 3001–3010.
- **Dual-path auto-update for CLI vs GUI installs** — Install method recorded at install time; updater picks the matching channel so a `brew`-installed CLI doesn't try to replace itself via the GUI bundle path and vice versa. UpdateBanner shows the appropriate path; new capability bits in `tauri.conf.json` / `capabilities/default.json` cover the GUI flow.
- **Cron-driven automations** — New sidebar entry between Studio and Skills. Per-project automations schedule a prompt to fire into a (task, chat session) pair — existing or freshly-spawned task, existing or new chat session with chosen agent persona; Hourly/Daily/Weekly/Custom local-time schedules; run history with cancel, manual trigger, and deep-link into the session. 30s scheduler tick atomically claims due rows and disables dead crons; executor stamps resolved ids before ACP so cancel always finds the handle; is_busy CAS picks `send_prompt` vs `queue_message`; watcher distinguishes cmd_loop drain from user trash-click via 30s DRAIN_GRACE on QueueUpdate. State machine queued → running → {success|failed|timeout|cancelled|interrupted}; startup sweep recovers queued+running rows from prior crashes into `interrupted` and refreshes parent `last_run`.
- **MCP tool naming cleanup + dynamic session titles** — Stripped `grove_` prefixes from all 20 core orchestration MCP tools; agent-graph MCP server key renamed to `grove_agent` with its graph/browser tools de-double-prefixed (`graph_spawn`, `browser_open`, `set_title`). New `grove_agent_set_title` lets agents dynamically rename their session; manual rename broadcasts `RadioEvent::ChatStatus`; TrayPopover refactored to update session metadata and titles in real time. All 353 tests pass.
- **`ask_form` MCP tool — structured forms instead of inline question lists** — Agents pop up a structured form (single/multi choice, text, textarea, number, rating, boolean) for several decisions at once. Form pills render inside the task chat; user answers come back as a regular user prompt next turn. Form payload is transient — excluded from chat history persistence, only the submitted answers persist. FormPill.tsx tabbed renderer with Prev/Next/Skip/Submit/Cancel and accessible fieldset/legend grouping; Survey toggle clears auth/permission/peer panels so the form pane doesn't silently queue behind a higher-priority pane.
- **Task Editor: image preview + live HTML/Markdown/SVG previews** — Toggle between source and preview, split-view layout, custom Mermaid code tokenization, pixel-perfect header alignment between source and preview panes, and relative-path resolution so embedded images and links resolve against the file's location.
- **Rename a task from the context menu** — New "Rename" entry opens a dialog pre-filled with the current name; submit hits `PATCH /api/v1/projects/{id}/tasks/{taskId}`. Handler trims + validates (empty / >200 char → 400) and maps NotFound → 404 instead of silently succeeding on 0 affected rows. Dialog uses parent-key remount (`key=\`rename-${taskName}\``) instead of a derived-state reset; separate try/catch around `apiRenameTask` vs `onRefresh` so refresh failures don't masquerade as rename failures.
- **Drop a Markdown file into Notes** — Drop a `.md` / `.markdown` / `.txt` onto the New Task dialog's Notes textarea to fill the field. If Task Name is still empty, the first non-empty line becomes the name with Markdown heading markers (`#`, `### Title ###`, …) stripped and whitespace trimmed. Drop detection mirrors TaskChat's chatbox pattern (dragover-based toggle + `currentTarget.contains(relatedTarget)` for leave) so it survives browsers that strip `dataTransfer.items` on enter; overlay reuses `dropFadeIn`/`dropPop` keyframes via `index.css`.
- **Studio link favicons in @ mentions** — `list_files` parses `favicon` out of each `.link.json` sidecar and returns it on `FilesResponse.metadata`; the metadata loop runs inside `tokio::task::spawn_blocking` so the async handler doesn't stall the runtime worker on N sync file reads. `slugify_for_filename` + `sanitize_symlink_name` truncate to 200 bytes with UTF-8 char-boundary safety. FileMentionDropdown only accepts `https://` favicons — Studio link sidecars are agent-authored, so `http://`, `javascript:`, `data:`, etc. have to be rejected to keep tracking pixels and untrusted URLs out of `<img src>`.
- **ACP agent display-name normalization** — `claude-agent-acp`, `@agentclientprotocol/claude-agent-acp`, `codex-acp`, `kiro-cli acp`, `openclaw acp`, etc. now resolve to their base agent so the icon and display name match the in-app picker. Token-based match on whitespace/hyphen/underscore/dot/slash/@ boundaries in `cli/mcp.rs::normalize_agent_name`; review comments use `resolveAgentIcon().label` instead of the raw transport id.

### Fixed

- **Release binaries no longer ship an empty companion zip** — `extension.rs` embeds `grove-extension/dist` via rust-embed in release builds, but the 7 build-* release jobs only downloaded `frontend-dist` (grove-web), so every shipped grove binary served an empty zip from the in-app "Download Companion" button. `build-extension` now also uploads `grove-extension-dist` as an actions artifact; the 7 build-* jobs add `build-extension` to `needs` and download into `grove-extension/dist` right after the frontend dist. (The standalone `grove-extension-vX.Y.Z.zip` release attachment was always correct — this only affected the in-app download.)
- **CI builds the extension dist as a frontend artifact** — Without it, rust-embed silently emits a struct with no `Embed` impl in CI checkouts, so every cargo check / clippy / build job failed with "no function `get` / `iter` found for ExtensionAssets". Frontend job installs grove-extension deps, runs `pnpm run build`, and uploads `grove-extension-dist`; check / clippy / build jobs download it. setup-node now caches both pnpm-lock files.
- **CI uses pnpm 11 to match `grove-extension/pnpm-workspace.yaml`** — Workspace uses the v11-only `allowBuilds:` field; v9 doesn't recognise it and treats the file as a workspace root, erroring out demanding `packages:`. Bumps `pnpm/action-setup` `version: 9` → `11` across all 3 occurrences in `ci.yml` + `release.yml`. Both `pnpm run build` outputs match prior bundle sizes (grove-extension popup.js 207.16 kB unchanged; grove-web main chunk unchanged ±0.1%).
- **Tray popover scrolls long sections instead of squeezing or overflowing** — `TrayPopover`'s stream container was missing `min-h-0`, so the flex child's default `min-height: auto` let content dominate — a 24-row Done list overflowed the popover and two visible sections (Running + Done) appeared to squeeze each other off-screen. Adds `min-h-0` to the stream container + `shrink-0` to the header.
- **NewTaskDialog no longer wipes in-progress input** — Parent (TasksPage) now passes `key={isOpen ? "open" : "closed"}` so React remounts the dialog on each open and useState defaults take over. The dialog's open-time effect dropped its manual `setTaskName("")` / `setNotes("")` resets, so user input no longer gets wiped if `selectedProject` mutates mid-dialog (e.g. project list refresh).

## [0.10.9] - 2026-05-23

### Added

- **ACP agent marketplace + per-chat terminal launch mode** — Marketplace modal merges the CDN ACP registry (1 h cached) with 13 grove-supplement builtins (icons + `terminal_profile`) into one view; installs agents via npx (version-pinned), per-platform binary tarball under `~/.grove/agents/`, or uvx. New `installed_agents` SQLite table owns per-agent preferences (`launch_mode`, `args_override`, `env_override`, `install_path`), with auto-detected agents getting an `install_method=External` stub row on first preference touch. `ChatSession.launch_mode` (`acp` | `terminal`) is snapshotted at chat creation and immutable; terminal-mode chats spawn the agent CLI under a PTY (claude only, via `--session-id <uuid>`) and bridge stdin/stdout over WebSocket so claude persists its own conversation across reconnects. Both ACP and PTY launchers honor overrides via `storage::installed_agents::spawn_for`, which pins `npx`/`uvx` versions, falls back to PATH when `install_path` goes missing, and recovers interrupted installs on boot. Alias map keeps legacy ids working (`claude` ↔ `claude-acp` etc.); `grove mcp` + `mcp-bridge` are auto-injected via `--mcp-config` for terminal mode; AgentPicker filters to installed agents and Marketplace becomes the install/uninstall/configure surface.
- **Repository URL smart parsing** — Skills page Add Source now parses git-hosting URLs with the standard `URL` API instead of a backtracking regex: strips `/pulls`/`/issues`/`/actions`/`/settings` web routes back to the canonical repo URL, safely extracts `tree`/`blob` subpaths, and de-dupes `.git.git` via idempotent `(?:\.git)+$` suffix strip. `extractNameFromUrl` reuses the parsed URL so name fields auto-fill the repo name alone, not query parameters.
- **Drag-and-drop file moves + OS-file drops** — New `/fs/move` backend handler safely renames/moves files and directories inside the worktree; FileTree and TaskEditor accept drags onto folders or the tree root, and dropped local OS files are read and written to the target path. Window-level `installGlobalDragDropInterceptor` blocks the default browser navigate-away when files miss a drop target. Monaco editor's `grove-theme` now syncs background/foreground/line-numbers/comment colors to the active system theme.
- **Cold-open chat hydration** — `session.json` is retained across socket cleanup/discovery so historical models, available modes, thought level, and usage metrics survive. TaskChat reads the snapshot on page load and chat switch, showing correct settings before live WS frames arrive; `auth_required` panels gained a dismiss (`X`) button and auto-clear when the turn completes.
- **Terminal search** — In-terminal find across xterm.js sessions, with a typed SearchAddon state.
- **ACP mention category search + root path selection** — Improved category matching in the mention picker, project styling, and explicit root path selection when targeting an ACP session.
- **GSAP motion across the docs landing site** — Shared GSAP + ScrollTrigger layer wired into all six docs pages from `grove.js`: hero word-by-word reveal with eyebrow/lede/cta/figure cascade, section-label underline draw-in, word-clip reveals on heads + manifesto, alternating-x feature blocks, stagger-up card grids and persona/agent grids, scrubbed-parallax asset shots, scramble FIG.xx caption numbers, magnetic CTAs via `quickTo`, GSAP-driven seamless marquee, and stagger entrance on the page nav. Three-tier degradation (`prefers-reduced-motion` / `?nomotion=1` / CDN load failure) falls back to the original IntersectionObserver CSS reveal.

### Improved

- **Agent install hardened against zip-slip and stale install rows** — Marketplace validates registry-supplied `target.cmd` paths with the same `sanitize_extract_path` used on archive entries; uninstall canonicalizes `install_dir(id, ver)` before `starts_with` checking `agents_root` so a poisoned `install_path` can't redirect `remove_dir_all` outside `~/.grove/agents/`. `patch_agent` rejects `launch_mode` values not in the supplement's `supported_launch_modes` (registry-only agents with no supplement still pass). `recover_orphaned_installing` only flips rows whose `updated_at` is older than 5 minutes, so a fresh boot doesn't kill a concurrent install from a sibling grove process. Agent PTY clamps `cols` (20..=500) and `rows` (5..=200) on the WS upgrade query string.
- **Lint clean + prod noise removed** — BlitzPage / XTerminal swap setState-in-effect anti-patterns for derived state and input-boundary handlers; terminalCache / TaskEditor type the SearchAddon and Monaco instance states instead of `any`; stray `console.log` / `eprintln!` from per-chat terminal bring-up are gone. Project-git drops the `grove_branches` HashSet and two task loads that became dead after the rebase-target filter was removed.

### Fixed

- **macOS window toggle no longer needs a double press** — When the window is visible but the app isn't active, focus/activate instead of hiding, and ensure `macos_activate_app` runs when showing from a hidden state. Removes the "first press hides, second press shows" behaviour when Grove is in the background.
- **Rebase target branch filtering** — Restored the correct filter so the rebase target picker no longer lists branches that don't belong on the candidate list.

## [0.10.8] - 2026-05-18

### Added

- **ACP per-prompt config + queue** — Mode/model/thought_level now ride along with each prompt as `QueuedConfig`, applied via SetSessionMode/Model/ConfigOption right before send, so config follows the message instead of being a separate global setter. Rapid-fire prompts enqueue into `pending_queue` (with QueueUpdate events) instead of overwriting a single slot and silently dropping N-1 messages. Shell-mode terminals survive enqueue/drain.
- **Excalidraw libraries** — New `/library` PUT/GET/DELETE backend (atomic file-rename writes, 10k-item / 64 MiB caps, HashMap-indexed upsert, groupIds rewrite on instantiate) plus an `#addLibrary=` hash handler with HTTPS-only URL validation (http allowed only on localhost), install-confirm dialog, and BroadcastChannel ping so peer Sketch tabs refresh.
- **VirtualizedMarkdownRenderer** — Long markdown messages now render through react-virtuoso with CSS Custom Highlight API search, chunked RAF scanning, per-block match buckets, cross-text-node range extension, refcounted instance-scoped highlight names (so split previews don't clobber each other), heading anchor spans for hash nav, and tuple-tracked scroll dedupe so streaming search doesn't jump the viewport.
- **Tool-call request/response inline view** — TaskChat surfaces `tool_call.raw_input` end-to-end (ACP → WS → history.jsonl, back-compat via `#[serde(default)]`), renders background tools (Bash/Grep without locations) as action chips showing what was inspected, splits expanded panels into REQUEST + RESPONSE, and adds single-click inline mini-diffs with +/- coloring for Edit chips (separate ↗ button now handles file-jump).

### Improved

- **CI matrix targets shipped surface** — Check and Clippy jobs now run on macos-latest, `--target aarch64-apple-darwin --release --features gui`, matching what users actually download instead of catching only debug-mode regressions.

### Fixed

- **BranchDrawer remote checkout no longer detaches HEAD** — Strip the `<remote>/` prefix before `git checkout` so DWIM creates a local tracking branch (was checking out the remote ref directly and leaving HEAD detached, showing "unknown" branch).

## [0.10.7] - 2026-05-11

### Added

- **Add Project from Git** — New "From Git" tab in the Add Project dialog clones a remote repo into `~/.grove/cloned/<name>` via `POST /api/v1/projects/clone`. Async clone with 5-minute timeout, `GIT_TERMINAL_PROMPT=0`, and cleanup on failure.
- **ACP session fork** — When the agent advertises `unstable_session_fork` + `load_session`, a Fork button on the chat header and sidebar branches the live session into a new chat with copied history and usage parity. Buttons gate on `isConnected && !isBusy && !activeAuthMessage` with descriptive disabled titles.
- **In-chatbox ACP login panel** — ACP `-32000 AuthRequired` from `session/new` or `session/prompt` surfaces the agent's advertised auth methods as a sticky panel above the composer; click → authenticate → retry. WS reconnect mid-login re-emits AuthRequired instead of faking SessionReady.
- **Mobile localhost mode + custom passkey** — `grove mobile --private` binds to 127.0.0.1; `--passkey <key>` lets users supply their own HMAC key (≥16 chars, mixed letters+digits). Auto-generated keys print a banner pointing to `--passkey` for stability.

### Improved

- **API surface hardened against cross-origin abuse** — New CSRF middleware (Sec-Fetch-Site / Origin / Referer) wraps the entire `/api/v1` surface so random tabs can't reach the unauthenticated localhost API while `grove web` runs.
- **Git clone option-injection defenses** — Reject clone URLs starting with `-` and pass `--` end-of-options to `git clone`, closing the `--upload-pack=…` RCE class. Repo-name validation rejects `.`, `..`, slashes, NUL, and control chars; inferred-name heuristic rejects URLs without a repo path.
- **ACP auth-flow correctness** — `load_session` failure now emits an Error and preserves history instead of silently wiping the transcript on fresh-process fork open. Successful prompt clears stale `pending_auth` / `pending_auth_retry`; authenticate failure preserves the retry snapshot; `auth_succeeded` reducer matches all idle/in-progress auth rows instead of a fragile last-index fallback.
- **Release CI cache aligned with `ci.yml`** — Unified cache keys (`release-*` → `ci-*`) so release jobs fall back to master scope; `save-if: false` on tag-scoped rust-cache steps stops burning the 10GB quota writing dead-on-arrival caches; release frontend install switched to `--frozen-lockfile` to match `ci.yml`.

### Fixed

- **Mermaid container leak during streaming** — `mermaid.render` left `#d{id}` temp containers in `document.body` when input failed to parse (constant during streaming). Pre-validate with `mermaid.parse({ suppressErrors: true })` and only call render after it returns truthy. Wrap `mermaid.initialize` in try/catch (it can throw on bad theme config) and sweep `#${id}` / `#d${id}` on init, in `.finally`, and on effect cleanup.
- **Long list items overflow** — Add `break-words` to `<li>` so long URLs / paths in lists stop overflowing the container.
- **`AddProjectDialog` form leak** — Reset all fields on reopen (previously leaked `gitUrl` / `gitName`); disable the close button while a clone/create is in flight.

## [0.10.6] - 2026-05-08

### Added

- **Token-centric Statistics + Dashboard** — Stats reworked around tokens (not just messages): per-token-type breakdown across Statistics panels with agent-tinted bars, Dashboard rebuilt around the same model. Material file icons throughout.
- **Preview any text file as syntax-highlighted source** — Artifact preview falls back to a Monaco-rendered source view for arbitrary text files instead of "no preview available".
- **Per-turn ACP token usage** — Each ACP turn records its token consumption and surfaces it as message metadata; per-chat context window usage shown as a pill in the chat header.
- **ACP debug log dump + perf id pill + tray plan progress** — One-click ACP session log dump for bug reports, perf trace ID pill in the perf panel, and live plan-step progress in the tray popover.
- **Tray popover pinnable as widget** — Pin the tray popover into a free-floating widget with drag and resize handles.

### Improved

- **Review-driven cleanups across stats, ACP, tray, perf** — assorted polish from internal review across the new stats path, ACP integration, tray widget, and perf monitor.
- **Local lint matches GitHub Actions** — `make lint` / pre-commit now run `pnpm eslint src/ --max-warnings 0`, the same command CI uses, instead of `npx eslint .` against a different plugin tree.

### Fixed

- **Agent-usage endpoint returns 204 for unsupported agents** — previously returned 404, which clients couldn't distinguish from a real missing-resource error.

## [0.10.5] - 2026-05-07

### Added

- **Symbol indexing for Go (tree-sitter)** — Per-project `SymbolStore` backed by SQLite + in-memory cache, populated by a tree-sitter-go grammar that extracts top-level decls and struct fields. Index builds lazily on first access and stays current via watcher-driven incremental updates with a coalescing scheduler and mtime-gated writes. Exposed over HTTP (`lookup` / `reindex`) and wired into Monaco for cmd+click jump-to-definition, cmd+hover underline (via `DefinitionProvider`), peek preview, double-click navigation, and a multi-candidate picker when a name resolves to several symbols.
- **Symbol Indexing settings panel** — New "Code Repo Indexing" section in Settings: master toggle + per-language enable list, with VSCode-style language icons on the chips and a portal'd language picker. `openSections` init updated so the section actually expands.
- **`@ Share History` chat mention** — In a chat, `@` another chat to share its `history.jsonl` as context. Mention dropdown and `@file` chips now render VSCode file icons instead of generic glyphs.
- **Project rename via inline edit on ProjectCard** — Click to rename projects directly from the card without opening settings.
- **Drag-select preview comments** — Drag across multiple preview blocks to attach one comment to the whole range.
- **Markdown TOC + IDE keep-alive panes** — TOC for markdown previews; IDE panes survive layout changes without losing terminal/process state.
- **Per-task watcher event subscription API** — Lets clients subscribe to filesystem events scoped to a single task; tasks now activate explicitly via `/activate` instead of implicitly on first read.

### Improved

- **Local Task created at project registration** — Previously lazy-on-read, which left projects in an inconsistent state until first open. Now created up front so downstream code can rely on it existing.
- **Tasks migrated to SQLite (storage v2.3 → v2.4)** — Moves task records out of TOML into `grove.db` alongside the rest of v2.3's migrated data. Migration is guarded with the same safety checks used for the review/notes migrations.
- **Mobile web UI usability** — Layout, hit targets, and overflow handling reworked so the web IDE is actually usable on a phone (not just on tablets).
- **Misc UI polish + small backend fixes** — assorted rough edges across the web frontend and Rust handlers.

### Fixed

- **Symbols index hardening per code review** — coding-task scope honored, comprehensive Go query (no missed decls), multi-candidate UI surfaces ambiguity instead of silently picking one, peek preview shows real file content, double-click navigation routes correctly, unused `/search` endpoint removed.
- **Symbol cache lifecycle** — cached rows are dropped when a task is deleted *or* archived (previously archive leaked stale rows).
- **Settings outside-click missed portal'd picker** — outside-click handler now sees clicks landing on portal'd picker DOM; section also renamed to "Code Repo Indexing" for clarity.
- **Review hardening sweep** — fixes across symbols indexing, storage migrations, chat draft persistence, and UI per review feedback.

## [0.10.4] - 2026-05-04

### Added

- **In-app performance monitor** — Dev-only perf panel (gated behind `perf-monitor` Cargo feature + Vite `perf` mode, tree-shaken from prod) with timeline / memory / renders / network / backend tabs. Backend exposes `/api/v1/perf/*` endpoints (sysinfo, per-route latency histogram, per-trace span tree); production builds omit the dep, routes, and middleware entirely.
- **React Compiler enabled** — `babel-plugin-react-compiler@1.0.0` wired into the Vite pipeline, applying automatic component- and variable-level memoization across the entire web tree. ~97% of source files are auto-memoized; the remaining ~3% (root `App`, `XTerminal`, and dynamic-import sites in Studio / walkie-talkie / hotkeys) carry an explicit `"use no memo"` directive. Set `REACT_COMPILER_LOG=1` during `vite build` to inspect per-file compile decisions.

### Improved

- **React-19 hooks compliance sweep across 50+ files** — adopted React 19 / React Compiler safety patterns end-to-end: prop-change reset state via stored markers, `ResizeObserver` driving container size state, ref writes deferred to `useEffect`, derived state replacing `setState`-in-effect anti-patterns. Eliminated 124 hook-rule violations introduced by `eslint-plugin-react-hooks@7.1.1` and 95 `try/finally` Compiler bailouts plus 30+ `Support value blocks within try/catch` bailouts.
- **TaskGraph + TaskChat decomposition** — extracted `GraphContextToolbar` (~620 LOC, 9 sub-components) and shared graph types out of the 2900-line `TaskGraph.tsx`, and pulled four focused hooks (`useACPAvailability`, `useActiveChatId`, `useChatPositioning`, `useInitialChatLoad`) out of `TaskChat.tsx` so their internal `let`-and-cleanup patterns can be Compiler-optimized independently.
- **TaskChat virtualization** — ~7000 LOC chat view now virtualized via `react-virtuoso`, eliminating jank on long conversations.
- **Backend hot-path fork+exec elimination** — replaced shell-out git calls with `gix`, swapped plist parsing to a native crate, and parallelized eligible passes with `rayon`.
- **xterm WebGL renderer** — terminal panel now uses `@xterm/addon-webgl` for smoother scrolling and lower CPU on busy output.
- **Event timeline diagnostics** — perf monitor's event timeline reworked to actually highlight pathological spans instead of drowning them in noise.

### Fixed

- **Code review findings + GUI mic, notification deep-links, IDE resize** — addressed review feedback covering the GUI microphone permission flow, notification deep-link routing, and IDE panel resize edge cases.
- **z.ai 5-hour token quota window** — quota matcher now keys on duration instead of fragile label regex, so the 5-hour window is detected correctly.
- **Lightbox panning + fullscreen window toggle** — restored panning behavior and fixed the fullscreen toggle interaction.
- **Review-comment migration: orphaned data on non-2.2 upgrade paths** — `migrate_review_to_sqlite` now runs for any pre-2.3 user (was previously gated on `version == "2.2"`, silently skipping users coming from 1.0/1.1/2.0/2.1). Source `review.json` files are renamed to `.json.migrated` after import, and rename failures are logged instead of swallowed.
- **`gix_log_target_to_head` correctness on long-lived branches** — bidirectional BFS now correctly excludes the merge-base and its ancestors from the HEAD-only walk. Earlier, mb was discovered but never inserted into the exclusion set, so commits at the merge boundary leaked into `target..HEAD`. Walk also short-circuits once it crosses below mb's commit-time, bounding work on huge histories.
- **Bulk delete couldn't target unattributed comments** — `ConversationSidebar` was filtering on the display label `"Unknown"` while comments were stored with `agent=""`. Agent buckets now key on the raw column value (with `""` rendered as "Unknown" only for display) and the backend matches both bare-agent and legacy `"agent (role)"` display strings via a `CASE WHEN role=''` clause, so comments with empty role still match.
- **Agent display string `" (Reviewer)"`** — `formatAgentDisplay` returned a leading-space parenthesis-only string when `agent=""` and `role` was set; now falls back to `"Unknown (Reviewer)"`.
- **`normalize_agent_name` over-matched** — substring match misclassified e.g. `"openai-proxy"` as Codex; switched to token-based matching (split on whitespace / `-` / `_` / `.`) and dropped the `openai` → Codex alias entirely.
- **Typewriter 1-frame garbled flash on stream resets** — when target text was replaced (not extended), `useTypewriter` previously rendered `newTarget.slice(0, oldRevealed)` for one frame before the reset effect fired. Reset is now detected during render so the slice already reflects the new target.
- **TrayPopover stale-running header** — `totalRunning` now respects the `show.running` toggle, so disabling the section actually clears the header count and lets the empty-state placeholder render.
- **TaskGraph zoom widget overlap in narrow split-panes** — moved from bottom-right to top-right so it never competes with the centered context toolbar for horizontal space.

### Improved

- **`grove migrate` CLI shares startup migration code** — the manual subcommand now calls the same `ensure_storage_version()` chain that runs at boot (was a stale v1.0 → v1.1-only file rearranger that wrote `tasks/<id>/review.json` files the v2.3 reader doesn't pick up). `--dry-run` flag dropped — it only ever applied to the legacy step. `--prune` extended for v2.3 leftovers (per-task `review.json[.migrated]`, the older `review/` directory, and pre-2.0 `ai/<task>/` per-task review folders).
- **Review-comment SQL hardening** — `bulk_delete_comments` no longer pushes parameter values twice (the second batch was dead code); `add_comment` defaults `end_line` to `start_line` for inline comments when callers omit it.
- **AbortController for `DiffReviewPage` task-path lookup** — rapid prop changes now actually cancel the in-flight `listTasks` requests instead of just gating their `setState`.

## [0.10.3] - 2026-04-30

### Added

- **Menubar tray** — macOS-first menubar tray with a React popover, chat-grained state stream, and a Settings panel for tray and system notification preferences.
- **Agent graph tools** — `spawn`, `send`, `reply`, and `contacts` actions exposed over MCP HTTP transport, enabling orchestrator agents to drive agent-graph interactions programmatically.

### Improved

- **Preview comments as Grove meta cards** — comment blocks in the preview pane now render as styled Grove meta cards for cleaner visual hierarchy.

### Fixed

- **ACP agent availability checks** — stale availability status for ACP agents is now resolved correctly.
- **Config field cleanup** — removed dead `hooks.banner/enabled` fields and addressed follow-up findings from the ACP review.

## [0.10.2] - 2026-04-28

### Added

- **Push for branches without upstream** — Dashboard "Push" no longer requires an existing `origin/<branch>` ref. `RepoStatusResponse` now exposes `has_remote` (origin remote configured) alongside `has_origin` (upstream tracking ref); the button enables whenever a remote exists, and the backend pushes with `-u` so a brand-new local branch is published in one click.
- **README install split + `docs/install.md`** — Install section reorganised into "For Humans" (paste a prompt to your LLM agent) and "For LLM Agents" (`curl` the guide). New `docs/install.md` is an end-to-end, agent-friendly installation reference (platform detection, installers, verification, first run, uninstall).

### Fixed

- **ACP orphan permission requests** — fresh WebSocket connect now cancels permission requests left behind by a previous session so the new client doesn't inherit stale prompts.
- **Chat unblocked for npx-only setups** — surfaces npx download progress instead of looking idle while the agent CLI bootstraps.
- **Preview Comment mode stickiness** — Comment mode now persists across submissions in the preview pane.
- **TaskGraph polish** — toolbar layout, arrowhead rendering, and the Remind action UX cleaned up.
- **Tauri webview** — external links open in the system browser; embedded images resolve correctly inside the GUI.
- **Grove stays alive on macOS window close** — closing the GUI window no longer terminates the Grove process.

### Improved

- **GUI/Web devtools + sandboxed-iframe storage** — devtools shortcut wired up; sandboxed iframes get a localStorage shim; project list refreshes on Open.

## [0.10.1] - 2026-04-28

### Added

- **`grove mcp-bridge` subcommand** — stdio↔HTTP bridge for ACP agents that ignore MCP servers injected via `NewSessionRequest.mcp_servers` (Trae and similar). Users wire `command: "grove", args: ["mcp-bridge"]` into the agent's own MCP config; the bridge reads JSON-RPC from stdin, POSTs to the in-process agent_graph MCP HTTP listener, decodes SSE responses with byte-level UTF-8 buffering across chunk boundaries, and forwards results to stdout. Each request runs on its own task; configurable timeout via `GROVE_MCP_BRIDGE_TIMEOUT_SECS` (default 300s).

### Improved

- **Token / port discovery for MCP** — agent_graph token is now generated BEFORE the agent subprocess is spawned and injected into env vars (`GROVE_MCP_TOKEN`, `GROVE_MCP_PORT`), so children of the agent process (like `grove mcp-bridge`) inherit them. Listener boot atomically writes `~/.grove/mcp.port` (`<port> <pid>`) for ad-hoc fallback discovery, with cross-platform pid health check to detect stale files from a prior Grove process.
- **Agent Graph layout preservation** — the graph view no longer rearranges existing nodes when new nodes / edges arrive (post spawn / send / chat-status flip). User drags persist; synthetic pins added by the layout effect are tracked separately and released on `sim.on("end")` instead of a fixed timeout.
- **Marketing site** — index.html hero now showcases Agent Graph; new sub-blocks under § 02 AGENTS (Agent Graph) and § 03 STUDIO (a real Studio task in flight). README updated to match.

### Fixed

- **PATCH 204 "Internal Error" on graph edge purpose edits** — `apiClient.patch` was calling `response.json()` unconditionally, throwing `SyntaxError` on the empty 204 body even though the backend wrote successfully. Aligned with `put` / `delete` / `post` (text empty → `undefined`, otherwise `JSON.parse`).
- **`AgentGraphTokenGuard` dead code** — token lifetime moved entirely to `run_acp_session::EarlyTokenGuard`; the orphaned struct + Drop impl removed so future maintainers can't accidentally double-unregister.

## [0.10.0] - 2026-04-27

### Added

- **Agent Graph (DAG of agents)** — full feature stack: SQLite storage with FK + cycle detection, single-in-flight pending messages per (from, to), per-session DAG queries, edge CRUD with bidirectional/cycle/same-task guards, HTTP MCP listener (Streamable HTTP transport) injected into ACP `NewSessionRequest`, 6 MCP tools (`grove_agent_spawn` / `_send` / `_reply` / `_contacts` / `_capability` / `_get_spawn_candidates`), event-driven state machine with chat-grained `ChatStatus` / `PendingChanged` / `ChatListChanged` push, and `<grove-meta>` envelope wrapping for all agent-to-agent prompts
- **Agent Graph web UI** — d3-force rendering tab, full editing layer (spawn / connect / duty / delete), @-mention picker, hover cards with pending message data, floating context toolbar (replaces popup card), permission id-aware reconcile, narrow-width composer/sidebar fixes
- **Custom Agents (personas)** — user-defined persona layer over base agents with per-persona model/mode/effort/system-prompt; system prompt injected on Create via `<user-system-prompt-{nonce}>` envelope; `available_custom_agents` exposed to peers via `grove_agent_contacts`
- **User-driven graph operations** — graph spawn endpoint, edge add/delete with auto-`PendingChanged` events, `grove_user_remind` (envelope-wrapped reminder distinct from new user prompt), per-chat duty PATCH endpoint with `force=true` user override
- **Agent usage / quota** — provider-based quota system with 6 new agents and safe-guard water-level marker on the progress bar
- **Hooks Configuration** — UI to configure hook commands; notification sound split into Agent Response / Permission Required tracks
- **Chat polish** — Save To Note button in Plan sub-panel, Cmd+F in-panel search for Preview & Chat, link resources for Artifacts & Shared Assets, preview comments on artifact / review previews, `sketch://` chips, unified Uploads + Working Directory list, agent quota refresh on idle (vs 60s polling)

### Improved

- **ACP** — zero-config ACP via npx fallback; claude-agent-acp effort selector + toolbar fit; chat history caps tool content at 32KB and tail-reads large files; Cursor Agent / Junie support with unified agent icons
- **Storage** — SQLite-backed hooks; chat_history `compact` rename falls back to copy on cross-device EXDEV; `gc_orphans` reverse-scans (only checks tasks with sessions) and skips on IO errors instead of mass-deleting
- **HTTP API hardening** — `get_app_icon` rejects non-absolute and `..` paths; `patch_config` serialized via async mutex to prevent concurrent overwrites
- **`grove-meta` envelopes** — agent-to-agent prompts now carry structured JSON (`type` / `data` / `system-prompt`) inside `<grove-meta>` tags; receiving frontend renders meta-aware chips
- **Project add navigation, draft preservation, last tab memory** — minor UX fixes across web

### Fixed

- **Agent Graph review fixes (two rounds)**
  - **Concurrency** — `is_busy` Relaxed-load-then-branch race in `deliver_to_session` / `user_send_message` replaced with `compare_exchange(false, true)` CAS; failure path stores false to release the claim
  - **Storage error model** — new `GroveError::StorageTagged { tag, msg }`; storage layer raises stable tags via `storage_tagged`; `From<GroveError> for AgentGraphError` matches tags exactly instead of `String::contains`
  - **Migration safety** — dropped fragile `chats.toml` rename in `migrate_chats` (new service reads SQLite only); FK constraints added to `agent_edge` / `agent_pending_message` with table-rebuild migration that pre-counts and logs orphan rows being dropped
  - **Atomicity** — `graph_add_edge` now validates the edge before writing duty (and rolls back the edge on duty failure); `grove_agent_send` rolls back duty when delivery fails after a fresh duty assignment; `custom_agent::update` wrapped in transaction with row-affected check
  - **Concurrency / queue** — `resume_queue` re-inserts the popped message at the head when `try_enqueue_prompt` fails; `insert_pending_message` maps SQLite UNIQUE constraint failures to `previous_message_pending` instead of opaque internal errors
  - **User vs AI duty lock** — `update_chat_duty` gains `force: bool`; user-facing PATCH path uses `force=true`, AI tool paths use `false`; closes the bug where users couldn't edit a duty once any AI had set it
  - **MCP tool descriptions** — rewritten to describe the `<grove-meta>` envelope and warn that `grove_agent_capability` does not auto-spawn
  - **`user_remind` envelope** — new `InjectKind::Remind`, `deliver_user_remind` helper with same CAS / spawn-on-demand semantics; receiver can distinguish reminder from a fresh user request
  - **`</user-system-prompt id=...>` invalid XML** — closing tag attribute removed; nonce now baked into the tag name
  - **HTTP error mapping** — `unknown_base_agent` returns 400 instead of 500 for `POST/PATCH /custom-agents`
  - **`user_spawn_node` failure visibility** — broadcasts `ChatStatus("disconnected")` instead of only `eprintln`, so UI nodes don't hang in `connecting`
- **Test infra** — mock cmd loop now emits `Busy{true}` before `Busy{false}` to mirror prod behavior

## [0.9.3] - 2026-04-21

### Added

- **Thought-level selector** — reasoning-effort dropdown surfaced end-to-end: ACP backend plumbs the selector, MCP exposes it via `grove_chat_status` / `grove_send_prompt`, and the web chat control bar renders a per-chat dropdown
- **Sketch chips in chat** — `sketch://` references render as clickable chips that open the referenced sketch

### Improved

- **ACP 0.11 upgrade** — migrated to `agent-client-protocol` 0.11 builder API
- **Chat reliability** — second Ctrl-C now force-exits to escape a hung graceful shutdown
- **Test stability** — consolidated DB test locks to fix parallel flakiness

### Fixed

- **Sketch UX** — per-sketch history, correct arrow bindings, cross-sketch state leak, and tab UX issues
- **ACP placeholder bubbles** — empty-text thought chunks are skipped so no blank bubbles appear
- **GUI inline-code URLs** — inline-code URLs now wrap and are clickable in the GUI
- **Review follow-ups** — three rounds of code-review fixes across the v0.9.2..HEAD range

## [0.9.2] - 2026-04-20

### Fixed

- **ACP chat history integrity** — atomic `history.jsonl` appends prevent concurrent-write races (`{a}{b}` interleaving); reader now tolerates concatenated JSON
- **ACP permission lifecycle** — user replies always persist by emitting `PermissionResponse` regardless of oneshot receiver state; orphan `permission_request` entries are cleaned up on WebSocket reconnect across three cases (backend-drained, WS-only with backend pending, stale 1-shot)
- **ACP tool call updates** — `ToolCallUpdate` content/locations are now merged per ACP spec (increment, superset-replace, dup-skip) instead of overwriting; frontend reducer mirrors this behavior, covered by new `compact_events` unit tests
- **Plan tool completion** — synthesize `ToolCallUpdate{completed}` for `todo_write` / `update_plan` when `SessionUpdate::Plan` arrives, so Trae plan tools close properly; pending list is cleared on real completion
- **File explorer symlink loops** — `walkdir` now uses a `max_depth` guard to defend against symlink cycles
- **Welcome page hover** — separated entrance animation from hover transition so `Feature` icons no longer appear stuck after the cursor leaves
- **macOS folder-access prompts** — added `NSDesktopFolderUsageDescription`, Documents, Downloads, Removable / Network Volumes, and AppleEvents usage strings to `src-tauri/Info.plist` so TCC shows a clear reason and persists the grant across launches

### Improved

- **Action chip UI** — per-kind icons (bash / skill / todo / mcp / permission), labels derived from content/locations, click-to-expand inline markdown panel, trailing Chevron/ExternalLink affordance, disabled state when non-interactive
- **Terminal PATH fallback** — `/opt/homebrew/bin` is now included in the fallback PATH

## [0.9.1] - 2026-04-20

### Fixed

- **Web IDE polish** — restored IDE layout shortcuts, Studio `@` mentions, and flushed sketch thumbnail alignment
- **Agent auto-selection** — installed agents are now auto-selected on server start so users don't need to pick them manually

## [0.9.0] - 2026-04-19

### Added

- **Sketches (Excalidraw) panel** — new first-class Sketch panel type integrates Excalidraw into FlexLayout: per-task sketch storage under the task workdir, tab bar with right-click rename/delete, multi-client live updates over WebSocket, and lazy-loaded bundle to keep the main chunk small
- **Sketch REST & WS API** — list/create/delete/rename endpoints, scene GET/PUT, element-level PATCH, and a broadcast channel that ships scene payloads inside `SketchUpdated` events so clients update without refetching
- **Sketch MCP tools** — `sketch_list`, `sketch_read`, `sketch_new`, `sketch_patch`, and `sketch_replace` exposed via MCP, with management instructions and a `using-grove-sketch` skill
- **Run in Terminal** — open a task's tmux session in the system terminal, plus modernized code blocks in chat rendering

### Improved

- **Windows support** — hardened install script, native notifications, and platform gating across `grove web`, `grove mcp`, `grove acp`, and `grove gui`; agent detection now works on Windows

### Fixed

- **Terminal panel regression** — terminal panel chrome restored and task re-entry no longer drops the active session
- **Sketch data integrity** — path-traversal validation on `sketch_id`, pending-save flush on unmount/tab switch, and realtime resilience hardening



### Added

- **Windows cross-platform support** — Grove now builds and runs on Windows; `grove web`, `grove mcp`, `grove acp`, and `grove gui` work natively, while `grove tui` and `grove fp` show a clear message directing users to WSL2 or `grove web`
- **Cross-platform filesystem links** — new `fs_link` module provides unified hard links (files) and junctions on Windows / symlinks on Unix for directories, so features like skill links, studio workdir links, and artifacts work without Developer Mode
- **Windows CI & release artifacts** — CI matrix now builds on `windows-latest` (x64 and best-effort ARM64); release workflow produces a `.zip` Windows package uploaded to GitHub Releases

### Fixed

- **Git `/dev/null` portability** — `git diff --no-index` paths now pick `NUL` on Windows and `/dev/null` elsewhere, fixing diff generation on Windows
- **ACP Unix socket gating** — cross-process ACP socket listener and probe are gated to Unix; Windows falls back to in-process session lookup with a clear error for cross-process attempts
- **GUI daemonization on Windows** — uses `CREATE_NEW_PROCESS_GROUP` as the Windows equivalent of Unix process groups; PATH expansion logic restricted to macOS AppBundle only

## [0.8.9] - 2026-04-16

### Added

- **D2 diagram preview** — Studio now renders D2 diagrams inline with a source/preview toggle; All Files nav fixed
- **Shared Assets file manager** — full file manager for Shared Assets with artifact sync support
- **ImageLightbox component** — reusable fullscreen lightbox for images, SVG, mermaid, and markdown previews
- **Lightbox in FilePreviewDrawer & DiffFileView** — click any image/SVG to open fullscreen lightbox with scroll-wheel zoom panning
- **Preview mode for memory panels** — Project Memory and Workspace Instructions panels now support markdown preview mode
- **Panel rotation** — clicking a right-panel title promotes it to the main area for focused viewing
- **Linux GUI release build** — CI now produces a Linux GUI release artifact

### Improved

- **Studio tab icon** — Resource tab renamed to Studio with a Layers icon for clarity
- **Workspace state persistence** — workspace view state is preserved across tab switches; re-clicking Tasks exits the workspace
- **Panel height** — main area panels now fill full height correctly (motion.div, section, and preview div)

### Fixed

- **UX polish & stale closures** — code review pass: ESC conflict resolution, stale closure fixes, and UX refinements
- **Redundant maximize badge** — removed Maximize2 badge from main panel when content is already in main view
- **Panel rotation polish** — sidebar conditional classes, click padding, and Maximize2 tooltip improvements
- **Syntax highlighting in FilePreviewDrawer** — code files now render with proper syntax highlighting
- **ImageLightbox click wiring** — onImageClick correctly wired into MarkdownRenderer in ACP Chat messages
- **CI lockfile & env var** — fixed pnpm frozen lockfile check and `GROVE_GUI` env var reference in README

## [0.8.8] - 2026-04-13

### Added

- **IDE layout mode** — new IDE layout with a task switcher popup for quickly jumping between tasks
- **Live artifact preview refresh** — artifact preview panel now auto-refreshes while the agent is busy, showing real-time output

## [0.8.7] - 2026-04-12

### Added

- **Hermes / Kiro / OpenClaw agents** — added three new agent presets; agent list is now sorted alphabetically
- **ACP 0.10 support** — bumped ACP protocol to version 0.10
- **Studio project support** — new Studio page with resources, artifacts, and working directory management

### Improved

- **Studio resource layout** — optimized Studio project resource panel layout
- **Studio memory editor** — merged memory editor panel into Studio, resolving conflicts
- **API handler organization** — modularized handlers and unified error/studio patterns for cleaner code

### Fixed

- **API code review findings** — deduplicated logic, unified patterns, and fixed error handling across project/task/artifact handlers
- **Empty Blitz list after migration** — `task_group_slots` is now populated on migration, fixing the blank Blitz list bug
- **Radio cancel gesture + audio config** — added cancel gesture support, audio configuration, and recording quality improvements

## [0.8.6] - 2026-04-07

### Fixed

- **Radio session selection on task switch** — Radio now sends the correct target (mode + chat_id) from the tapped slot's state so Blitz switches to the right session instead of always the newest
- **Busy state on reconnect** — server sends current `Busy` state when a WebSocket reconnects to an existing ACP session, preventing stale idle/busy display after task switches
- **Chat list ordering** — Radio session dropdown now shows newest sessions first
- **TaskChat state isolation** — added `key` prop to force clean remount on task switch, preventing busy state leaking between tasks
- **WS message routing race** — `activeChatIdRef` is now synced immediately on chat switch, preventing messages from the old session polluting the new one
- **External chat switch consistency** — `grove:switch-chat` event handler now uses full `switchChat` logic (save/restore state, sync ref) instead of bare `setActiveChatId`
- **Radio hold-start target** — hold-to-record now reads the target slot's mode/session state instead of the previous slot's
- **Stale pending chat cleanup** — `__grove_pending_chat` is cleared at the start of each focus event to prevent stale values from previous tasks
- **macOS-only keychain code** — added `cfg(target_os = "macos")` to suppress dead_code warning on other platforms

## [0.8.5] - 2026-04-07

### Added

- **Radio Chat/Terminal mode switching** — per-task mode toggle on Radio page; voice transcripts can be sent to a chat session or directly to the terminal
- **Real-time Blitz sync** — Radio mode/session changes preemptively switch Blitz desktop panel (chat tab, terminal tab, or specific chat session) via SetTarget messages
- **Terminal input from Radio** — voice transcripts in terminal mode are injected into the desktop terminal via cached WebSocket with proper carriage return handling
- **ACP busy state push** — agent busy/idle transitions broadcast `RadioEvent::TaskBusy` for instant Radio status light updates, replacing pure 2-second polling
- **Chat session switching** — Radio session dropdown triggers `grove:switch-chat` CustomEvent so Blitz chat panel switches to the selected session

### Improved

- **Radio group ordering** — `_main` group is always displayed first, matching Blitz sidebar order
- **Blitz UI cleanup** — removed aurora background effect, outer padding, and rounded corners from main content area and TaskInfoPanel

### Fixed

- **Auto-scroll on Radio messages** — chat view now auto-scrolls to bottom when receiving user messages from Radio
- **AnimatePresence ref clearing** — callback ref prevents exit animation from nullifying `taskViewRef`, fixing broken panel switching after task changes
- **Auto-migration scope** — SQLite migration only runs for UI startup commands (Tui/Web/Mobile/Gui), not CLI subcommands

## [0.8.4] - 2026-04-06

### Added

- **SQLite storage backend** — migrated projects, taskgroups, AI providers/audio, and skills from file-based TOML/JSON to a single `~/.grove/grove.db` database with WAL mode, transactions, and busy_timeout for multi-process safety
- **Auto-migration (v2.0)** — startup detects legacy storage versions and chains migrations (1.0 → 1.1 → 2.0); original files left untouched for safe rollback
- **`grove migrate --prune`** — removes legacy files after confirming SQLite migration is correct
- **Grove Radio walkie-talkie** — TaskGroup-based dispatch system with channel grid, frequency bands, and real-time WebSocket synchronization
- **Agent usage quota badge** — displays Claude Code, Codex, and Gemini usage quotas with visual progress indicators
- **Non-git project support** — register and manage plain directories without git initialization

### Improved

- **Storage atomicity** — all write operations (upsert, delete, renumber) wrapped in SQLite transactions; cascading cleanup on project deletion with position renumbering
- **Skill hash stability** — `compute_repo_key` switched from `DefaultHasher` to FNV-1a for cross-Rust-version determinism; migration remaps existing keys
- **Task group lifecycle** — `create_task` auto-assigns to system groups and broadcasts GroupChanged; `delete_project` notifies Radio/Blitz clients
- **Markdown renderer** — restored inline code FileChip navigation and styled fenced code block containers; added CJK/Unicode file path support

### Fixed

- **Page scroll lock** — fixed body overflow when switching between views
- **Tool section timing** — corrected ACP tool call display order in chat
- **Permission serialization** — fixed permission prompt data marshaling
- **Review refresh** — resolved stale review panel after task operations
- **Session name tests** — adapted to dynamic `MAX_SESSION_NAME_LEN` based on platform socket path limits

## [0.8.3] - 2026-04-03

### Added

- **Mermaid diagram rendering** — markdown code blocks with `mermaid` language are rendered as interactive diagrams in preview and chat
- **Extensible preview renderer system** — new `PreviewRenderer` registry supports markdown, mermaid, SVG, and image file previews without if/else chains
- **SVG file preview** — `.svg` files render as inline graphics in the review preview drawer
- **Image file preview** — `.png`, `.jpg`, `.webp`, `.gif` files preview via API in the review drawer
- **Mermaid/MMD file preview** — `.mmd` and `.mermaid` files render as diagrams in the review preview drawer
- **Display Mode toggle** — cycle button (Code / Split / Preview) to batch-control preview state across all files in review

### Improved

- **Unified markdown rendering** — migrated `CommentsTab` from raw `ReactMarkdown` to shared `MarkdownRenderer` component
- **Agent icons** — replaced `@lobehub/icons` dependency with lightweight local SVG icons, removing heavy transitive deps (`es-toolkit`, `antd`)
- **CJK path support** — added `git_unquote()` utility to decode git's octal-escaped non-ASCII paths across all git operations (`list_files`, `diff_stat`, `conflict_files`, `get_raw_diff`, watcher)

### Fixed

- **Terminal crash loop** — disposed stale terminal cache when WebSocket is dead, preventing flash-close loop on reopen
- **All Files mode missing CJK files** — files with Chinese/Japanese/Korean names were filtered out due to git's octal path escaping

## [0.8.2] - 2026-04-02

### Added

- **Attachment labeling system** — attachments now display sequential labels (Image #1, Audio #2, File #3) with hover badges for inserting reference chips into chat
- **Workspace tab switching** — added Cmd+Shift+[/] keyboard shortcut for switching between workspace tabs

### Improved

- **Chat auto-scroll** — replaced IntersectionObserver with wheel/touch tracking for more reliable auto-scroll behavior
- **Chat input layout** — dynamic bottom padding via ResizeObserver ensures chat input area adapts correctly
- **Polling performance** — polling effect uses ref to avoid unnecessary restarts; blob URLs revoked on attachment clear to prevent memory leaks
- **Tail signature performance** — uses content length instead of full string comparison

### Fixed

- **Slash commands** — buffered WebSocket events now processed correctly for slash command responses
- **ACP session race condition** — upsert session.json for AvailableCommands to fix startup race condition
- **ACP exit code** — exit_code clamped to non-negative before u32 cast
- **Review page empty file** — empty file content no longer shows error (added null check)

## [0.8.1] - 2026-04-01

### Added

- **CLI project management commands** — new `grove register` and `grove remove` commands for managing projects directly from the command line
- **Dashboard redesign** — redesigned Dashboard with Hero section, Pulse activity view, Repo Control panel, and onboarding guidance
- **Work sidebar tab** — split Local task into a dedicated Work tab in the sidebar for better task organization

### Improved

- **Terminal instance caching** — terminal instances are now cached across task switches, preserving session state and avoiding unnecessary re-creation
- **Settings redesign** — redesigned Terminal and Chat settings pages with unified session creation flow
- **Chat session recovery** — refined chat session recovery and workspace UX improvements

## [0.8.0] - 2026-03-30

### Added

- **AI settings page** — new settings page with audio transcription configuration and AI provider management
- **Bulk comment cleanup** — review comments can now be bulk-resolved with status and author filters

### Improved

- **ACP chat session management** — refined session management UI with optimized chat history loading and prevention of load_session replay duplication
- **ACP chat tool display** — improved tool call rendering UX in chat conversations
- **ACP chat stability** — fixed message state drift, review resolve behavior, observer mode, and overall chat UI stability
- **MCP upgrade** — upgraded rmcp to 1.3 with inlined nested schemas for better agent compatibility

### Fixed

- **Weekly activity chart** — corrected bar rendering in the weekly activity chart

## [0.7.14] - 2026-03-26

### Added

- **Image lightbox** — clicking image thumbnails in chat (both input attachments and sent messages) now opens a fullscreen lightbox overlay with Escape key support, replacing the previous open-in-new-tab behavior

### Improved

- **ACP package migration** — `claude-code-acp` has been renamed to `claude-agent-acp`. Settings now prefer the new package, with automatic fallback to the deprecated name. Users with only the old package see a single upgrade banner with copy-to-clipboard install command

## [0.7.13] - 2026-03-26

### Added

- **Shell mode** — press `!` in chat to execute terminal commands directly, bypassing the AI agent. Commands run in the task's worktree with real-time streaming output, exit code display, and kill support via the stop button
- **GUI daemonize** — `grove gui` now forks to background and releases the terminal immediately. Closing the terminal no longer kills the GUI window. Logs written to `~/.grove/gui.log`

### Improved

- **Chat history compaction** — terminal output chunks are now merged during history compaction, preventing unbounded history file growth
- **Chat history replay** — unresolved terminal executions are automatically cancelled on reconnect, preventing stuck "running..." indicators
- **ESLint cleanup** — removed unnecessary eslint-disable comments across the codebase, fixing root causes instead of suppressing warnings

## [0.7.12] - 2026-03-25

### Added

- **Chat file path navigation** — clicking file path links in ACP Chat messages now opens the Review panel in All Files mode, scrolls to the target file and line, with a flash highlight animation
- **Chat attachment resource links** — chat attachments can now include resource links
- **Grove MCP server injection** — ACP sessions now have the Grove MCP server injected for task orchestration

### Fixed

- **Permission prompt resolution** — fixed permission prompt targeting to resolve against the correct chat session
- **CI build** — use pnpm for eslint CI job; use Node 20 LTS to avoid npm exit handler crash; add .npmrc with legacy-peer-deps for React 19

### Improved

- **UI selection behavior** — refined selection behavior and chat interactions across the web frontend

## [0.7.11] - 2026-03-24

### Added

- **Context-aware command palette ranking** — command suggestions are now ranked by page context and usage intent, with a dedicated ranking utility shared across Blitz and Tasks pages

### Changed

- **Task Chat composer redesign** — the Web chat composer now uses a floating, narrower workbench-style layout with integrated Todo/Plan/Pending controls, relocated Model/Mode controls, and improved panel toggling behavior
- **Task Chat busy state styling** — replaced the previous SVG-based busy border treatment with a border-focused animated highlight implementation
- **Terminal theme settings** — Web terminal theme selection is now aligned with the app theme model and no longer relies on the old standalone terminal theme config path

### Improved

- **Web terminal interactions** — improved terminal hotkeys, tab lifecycle handling, and backend terminal event behavior for better focus/restore behavior inside FlexLayout
- **Tasks page command palette flow** — palette switching behavior on the Tasks page is more reliable and consistent when moving between views

### Fixed

- **Task palette switching** — fixed incorrect command palette context switching on the Tasks page
- **Terminal lifecycle edge cases** — fixed several Web terminal lifecycle and hotkey edge cases across the frontend and terminal handler

## [0.7.10] - 2026-03-24

### Changed

- **Workspace redesign** — removed top toolbar and left sidebar activity bar; workspace now has a clean two-layer layout: breadcrumb bar + FlexLayout tabs
- **Workspace bar** — new breadcrumb bar with back button, project name, task name, branch info, and inline git action buttons (Commit/Merge/Sync + overflow menu)
- **Panel add menu** — moved to FlexLayout tab bar [+] hover dropdown; includes all panel types (Chat/Terminal/Review/Editor/Stats/Git/Notes/Comments)
- **Sidebar Search** — added Search button with ⌘K shortcut hint to app sidebar footer
- **Empty workspace state** — shows quick-add panel buttons and ⌘K hint when no panels are open
- **Default workspace** — new workspaces start empty; user chooses what to open (saved layouts still restore)

### Improved

- **Workspace padding** — reduced from 24px to 8px in workspace mode, maximizing content area
- **Workspace transition** — smooth scale + opacity animation when entering/exiting workspace
- **Tab numbering** — panel numbers now based on max existing number +1 instead of ever-incrementing counter; resets properly when all tabs close
- **Comments icon** — now uses MessageCircle to distinguish from Chat's MessageSquare
- **Maximize button** — shows Minimize2 icon when panel is maximized for clearer restore affordance
- **Code quality** — translated all Chinese comments to English, removed dead code, wrapped handlers in useCallback, fixed stale closure dependencies

## [0.7.9] - 2026-03-23

### Changed

- **Unified task display** — merged "Current Branch" and "Other Branch" tabs into a single "Active Tasks" tab; tasks from all branches are now shown together with target branch labels
- **Cross-branch merge** — merge now works regardless of which branch you're on; automatically checks out the target branch, merges, and returns to the original branch
- **Local Task Review** — Local Task now compares against the default branch (main/master) instead of HEAD, enabling meaningful code review diffs
- **Task type icons** — replaced status-based icons with type-based icons: Laptop (local), ⚡ (agent), Code (regular); consistent across TUI and Web
- **New Task dialog** — target branch is now selectable via dropdown with loading indicator and click-outside-to-close

### Improved

- **Performance: lazy file changes** — removed `file_changes` (additions/deletions) computation from task loading; data is now fetched on-demand via the diff API when viewing task details, dramatically improving load times for large projects
- **Performance: non-blocking API** — heavy git I/O handlers (`get_project`, `list_tasks`, `get_task`, `get_stats`) now run on tokio's blocking thread pool via `spawn_blocking`, preventing one slow project from blocking all other API requests
- **Performance: removed live_count computation** — project listing no longer checks session existence for every task, reducing unnecessary subprocess calls

### Fixed

- **Merge checkout warning** — if checkout back to the original branch fails after a successful merge, the warning is now displayed to the user instead of being silently ignored
- **DirtyBranchDialog** — improved error messages for main repository uncommitted changes vs worktree uncommitted changes

### Removed

- **"X live" display** — removed live task count from project selector and project cards (preparing for status model simplification)
- **File changes in task list** — removed +additions/-deletions display from task list items and TUI worktree table (data available on-demand in task detail view)

## [0.7.8] - 2026-03-19

### Added

- **Local Task** — lightweight non-worktree task per project for quick notes and planning without creating a git worktree
- **ACP: Cursor Agent and Junie support** — added new agent types with unified agent icon system
- **ACP: Plan file content embedding** — `PlanFileUpdate` events now embed the full plan file content; bottom panel UX improvements
- **Web: VSCode file icons in Review Panel** — All Files mode now displays VSCode-style file/folder icons instead of generic "M" status badges

### Fixed

- **Web: Tool section auto-expand logic** — improved auto-expand behavior and summary text for tool sections in chat
- **CI: Rust cache cross-tag sharing** — fixed cache key strategy and added full cache warm-up step

## [0.7.7] - 2026-03-03

### Added

- **Statistics page** (beta) — project-level productivity analytics with flexible time range picker; sections include AI Work Breakdown (tool calls/task, plans/task, spec-length vs interventions scatter), Review Intelligence (AI adoption rate, hit rate, rounds-per-fix), and Agent Leaderboard (canonical name aggregation, work + review panels); backed by a real `GET /api/v1/projects/{id}/statistics` API with lazy range aggregation and code snapshot on task archive

## [0.7.6] - 2026-03-02

### Added

- **GUI: macOS app bundle support** — detects `.app/Contents/MacOS/` launch path and forces GUI mode; expands `PATH` from login shell on startup so `tmux`, `claude`, and `fzf` are found correctly inside the bundle
- **GUI: In-app updates** — download progress bar and restart dialog for AppBundle installs; new `/api/v1/app-update/{start,progress,install}` endpoints; CI now produces a universal (arm64 + x86_64) DMG via `build-macos-dmg` job
- **Web: Branch drawer task actions** — all tasks in the branch drawer are now clickable and expand an action menu; active tasks support Go To Task (current branch only), Rebase (reuses `RebaseDialog` with branch picker), Archive, and Clean; archived tasks section (collapsed by default) supports Recover and Clean; dialogs open without closing the drawer

### Fixed

- **Web: Branch drawer shows archived tasks** — backend `get_project` now explicitly loads archived worktrees so they appear in the Active/Archived sections of the branch drawer
- **Web: Sidebar task counts update after mutations** — `refreshSelectedProject` now also refreshes the project list so the "x tasks • y live" counts in the project selector stay in sync after Archive, Clean, Recover, and New Task operations
- **Web: Diff review refresh reloads comments** — clicking the refresh button on the review page now reloads both the diff and the review comments simultaneously
- **Web: Branch drawer backdrop gap** — fixed a white strip at the bottom of the backdrop caused by Tailwind v4 `space-y-6` adding `margin-bottom` to the fixed overlay; resolved with `m-0`

## [0.7.5] - 2026-02-28

### Added

- **Web: Plan panel** — detect when an ACP agent writes a `.md` file via the Write tool in Plan Mode and render it in a collapsible panel with Markdown; auto-refreshes on subsequent Write or Edit operations to the same file
- **Web: Diff review refresh button** — added a refresh button to the diff review page header for manual reload
- **Web: Markdown preview** — added preview mode for `.md` files with hotkey toggle
- **Web: Full-window file drop zone** — drag-and-drop area now covers the entire Chat window instead of just the input area
- **MCP: ACP Chat management tools** — orchestrator agents can now create chats, send prompts, and read chat history via `grove_create_chat`, `grove_send_prompt`, `grove_list_chats`, `grove_read_chat_history` MCP tools
- **MCP: `grove_edit_note` tool** — orchestrator agents can programmatically edit task notes
- **MCP: Context-aware tool filtering** — tools are dynamically filtered by task context; orchestrator agents see management tools, worker agents see execution tools
- **MCP: Fuzzy search for query parameters** — `grove_list_projects`, `grove_list_tasks`, and `grove_list_chats` now support fuzzy matching (substring, word-prefix, and initials) instead of strict contains
- **MCP: `plan_file` in chat status** — `grove_chat_status` now returns the plan file path for orchestrator agents
- **Web: Read-only observation mode** — when a chat session is owned by another process (e.g., MCP agent), the Web UI enters read-only mode with 5s polling instead of showing an error
- **Web: Take Control button** — reclaim chat ownership from a remote agent directly in the Web UI
- **Web: Message sender labels** — messages sent by orchestrator agents display a sender badge (e.g., "Claude Code (Orchestrator)") to distinguish from user messages
- **`created_by` field for tasks** — tracks whether a task was created by an agent or a user
- **API: `/api/v1/read-file`** — new endpoint for reading `.md` files by absolute path (used by Plan panel)

### Fixed

- **Web: code block splitting in diff preview** — prevented code blocks from being split across chunks; unified line-level coloring
- **Web: auto-collapse panels on input expand** — Todo and Plan panels automatically collapse when the input area is expanded to keep bottom buttons visible
- **Web: chat deletion cleanup** — deleting a chat now removes the per-chat data directory and socket file, not just the `chats.toml` entry
- **Web: Blitz mode UX** — removed unnecessary polling, fixed mode switch issues, added dirty branch confirmation dialog
- **Web: auto-save notes on navigation** — notes are now saved automatically when navigating away during editing
- **Web: Blitz mode projectId passthrough** — GitTab, NotesTab, and CommentsTab now receive correct projectId in Blitz mode
- **MCP+ACP: chat message duplication** — fixed flaky MCP tests and ACP chat message duplication bug
- **MCP: planning vs execution tool clarity** — improved tool descriptions and categorization for task context filtering
- **ACP: mode tracking from SetMode commands** — `current_mode_id` is now updated from user SetMode commands (not just agent notifications) and emits `ModeChanged` events for frontend/history consistency
- **Code Review fixer** — fixed review comment resolution workflow

### Changed

- **Web: renamed Plan → Todo, Plan File → Plan** — the structured checklist from ACP Plan notifications is now called "Todo"; the new markdown plan file panel is called "Plan" with a `BookOpen` icon

## [0.7.4] - 2026-02-26

### Added

- **Web: @ file mention in Review comments** — type `@` to reference files in code review comments, with autocomplete dropdown
- **Web: Chat chip UX improvements** — better interaction for ACP Chat tool content chips

### Fixed

- **Web: Info Panel overflow** — long commit messages and branch names no longer stretch the panel beyond its container; added `min-w-0` to flex parent containers in Zen and Blitz modes
- **Web: Info Panel header simplified** — removed Chat/Terminal/Review/Editor buttons from header (both desktop and mobile); Workspace button is the entry point
- **Web: commit messages wrap** — Git tab commit messages now wrap instead of truncating, showing full content
- **Web: ACP Chat tool content rendering** — improved display of tool use results in Chat panel
- **Web: Code Review file ordering** — consistent file ordering and scroll position tracking when switching between files
- **Web: smooth crossfade on task switch** — Blitz/Zen mode now uses smooth crossfade animation when switching between tasks
- **Autolink symlinks** — excluded from git tracking, Editor file tree, and Code Review
- **Panic handling** — spawned threads (ACP session, merge, file watcher) wrapped with `catch_unwind` to log panics instead of silently crashing; bare `unwrap()` replaced with descriptive `expect()` messages; `RUST_BACKTRACE=1` enabled by default

## [0.7.3] - 2026-02-25

### Added

- **Remote access (`grove mobile`)** — access Grove from your phone, tablet, or any device on the network
  - HMAC-SHA256 request signing — secret key never travels over the wire, each request independently signed with timestamp + nonce
  - Nonce-based replay prevention with ±60s timestamp window
  - `--tls` flag for self-signed certificate HTTPS encryption
  - `--cert`/`--key` flags for user-provided CA-signed certificates
  - `--host` flag to bind to a specific address, `--public` to bind to all interfaces
  - QR code printed in terminal — scan to connect instantly with embedded secret key
  - AuthGate component for secret key extraction and HMAC verification
  - Pure JS SHA-256 fallback for HTTP non-localhost contexts where Web Crypto API is unavailable
- **Docs: "Access Remotely" section** — added to landing page and README with security mode explanations
- **`grove tui` subcommand** — explicit command to launch the TUI, same as previous `grove` (no args) behavior
- **Smart launch mode resume** — `grove` (no args) now replays the last used launch mode (`tui`/`web`/`gui`/`mobile`) with all its arguments; defaults to TUI on first run

## [0.7.2] - 2026-02-24

### Added

- **Web: Project selector improvements** — better UX for projects with long or similar names
  - Wider dropdown width (`w-72`/`max-w-sm`) to show more of long project names
  - Middle truncation for project names: splits at separator near midpoint so both start and end are visible (e.g. `open_solu...video_sync`)
  - Type-to-filter search input with auto-focus when dropdown opens
  - Tooltip (`title` attribute) on project items to show full name on hover
  - Applied to both expanded and collapsed sidebar states
- **Web: @ file mention enhancements** — folders, path fixes, Notes support, and Shift+Tab mode cycling
- **Native macOS notifications** — uses `UNUserNotificationCenter` with custom Grove icon, replacing deprecated `NSUserNotification`

### Fixed

- **ACP: Chat history real-time persistence** — write chat history to disk in real-time instead of buffering per turn
- **ACP: Cancel timeout and history compact** — fixed cancel timeout, file snapshot diff, history compaction, and stderr redirect
- **Web: Terminal resize when tab hidden** — skip terminal resize when FlexLayout tab is hidden, preventing layout issues
- **Web: Tool progress display** — fixed tool progress display, slash menu scroll, and agent filter
- **Web: Escape key in terminal** — prevent Escape key from losing focus in xterm terminal
- **Web: Auto-start sessions** — auto-start terminal and chat sessions, removing the manual start step
- **Web: Project dropdown in collapsed sidebar** — show project dropdown when sidebar is collapsed
- **Duplicate task ID rejection** — reject duplicate task IDs against both active and archived tasks
- **Empty repo error UX** — improved error message for empty repositories with no commits
- **Duplicate task error message** — clearer duplicate task error message, removed symlink logs
- **Squash merge detection** — detect squash merge via diff fallback and block re-merge

## [0.7.1] - 2026-02-22

### Added

- **Homebrew tap** — `brew tap GarrickZ2/grove && brew install grove` now supported
  - Homebrew formula for macOS (ARM/Intel) and Linux (x64/ARM)
  - Release CI auto-updates formula with correct sha256 on each release
- **New brandmark and logo** — redesigned Grove icon and wordmark with theme-aware gradients
  - `GroveIcon` component with layered SVG design (trunk, canopy, accent dot)
  - `GroveWordmark` vectorized "GROVE" text with themed gradient fill
  - Shimmer animation on sidebar logo
- **Skill dialog redesign** — per-agent install/uninstall buttons in Manage Skill dialog
  - Each agent shows individual install state and action button
  - Replaces previous bulk install/uninstall flow

### Fixed

- **YAML block scalars in SKILL.md** — frontmatter parser now handles `>` (folded) and `|` (literal) block scalar syntax correctly
- **Dark theme text in FlexLayout** — overrode CSS variable collision (`--color-text`) that caused invisible text in dark themes
- **Toolbar panel duplication** — toolbar buttons now replace the active tab instead of creating duplicate panels
- **Logo accent not following theme** — G and E detail pieces in the wordmark now use a lighter variant of the theme gradient instead of a fixed gray color

## [0.7.0] - 2026-02-19

### Added

- **Skills management system** — full-stack skill marketplace for AI agents
  - Backend: storage layer, operations module, and REST API handlers for agents, sources, and skill installation
  - Frontend: SkillsPage with Agents, Sources, and Explore tabs
  - Sidebar navigation entry for the Skills page
- **Middle-click to close tabs** — FlexLayout panel tabs can now be closed with a middle mouse click, matching browser tab behavior

### Fixed

- **Notes editor Enter key** — pressing Enter in the Notes textarea now correctly inserts a newline instead of triggering Workspace navigation
- **Notes content lost on refresh** — Notes editing state no longer resets when the project refreshes in the background
- **IME composition conflicts** — Chinese/Japanese input method Enter key no longer triggers hotkeys or sends chat messages prematurely; fixed across global hotkeys, Chat input, chat title rename, and pending message edit
- **Version bump script path** — `bump-version.sh` now correctly targets `tauri.conf.json` instead of the old `src-tauri/tauri.conf.json` path

### Removed

- **UPDATE_NOTIFICATION.md** — removed obsolete documentation file

## [0.6.2] - 2026-02-18

### Fixed

- **Tauri GUI drag-and-drop** — disabled native drag-drop handler on WebviewWindow so HTML5 DnD works correctly; fixes FlexLayout tab dragging and file/image drop into chat input
- **Settings not syncing globally** — config changes in Settings page now refresh the global ConfigContext cache so other pages see updates immediately

### Changed

- **Dead code cleanup** — removed 11 unused files, 2 unused npm dependencies (`@vscode/codicons`, `react-file-icon`), ~30 dead function/component exports, and cleaned up barrel re-exports across the web frontend
- **Version management** — added `scripts/bump-version.sh` to sync version across Cargo.toml, Tauri config, and docs from a single source

## [0.6.1] - 2026-02-18

### Added

- **IDE-level FlexLayout workspace** — multi-panel drag-and-drop layout for the Web UI
  - Integrated TaskInfoPanel tabs (Stats, Git, AI Summary, Notes, Review) into FlexLayout
  - Panel-level fullscreen support
- **Three-state Terminal/Chat UX** — Terminal and Chat panels with independent show/hide toggles and dropdown positioning fix
- **Multimedia content support (ACP)** — image, audio, and resource content blocks in agent chat
- **Agent content adapter** — per-agent tool call content rendering with system-reminder stripping for Claude
- **Agent picker for new chat** — "+" button now opens a dropdown to select which agent to use, with ACP availability detection; unavailable agents are hidden
- **Expandable chat input** — resizable text input area; tab double-click to rename chat

### Fixed

- **Chat connectivity and UI issues** — fixed WebSocket reconnection and various chat panel bugs
- **Terminal session type resolution** — resolve session type from task config instead of multiplexer field

## [0.6.0] - 2026-02-17

### Added

- **Agent Client Protocol (ACP)** — built-in chat interface for AI coding agents
  - Full ACP client implementation with JSON-RPC over stdio (`src/acp/mod.rs`)
  - Real-time streaming of agent messages, thoughts, tool calls, and plan updates
  - WebSocket bridge for live chat in the Web UI (`TaskChat.tsx`)
  - Permission request handling with approve/deny UI
  - `grove acp` CLI for headless agent sessions
- **Multi-chat support** — multiple chat sessions per task
  - Create, rename, delete, and switch between chat sessions
  - Each chat maintains independent conversation history with the agent
  - Chat list sidebar with active session indicator
- **Multi-agent support** — configure and switch between different AI agents
  - Built-in agents: Claude Code, Codex, Aider, Amp, OpenCode
  - Custom agent management: add local (command) or remote (URL) agents
  - Per-chat agent selection with model/mode configuration
  - `CustomAgentModal` for adding/editing/deleting custom agents
- **@ file mentions** — reference files directly in chat input
  - Type `@` to trigger file picker with fuzzy search
  - Selected files are injected as context into the agent prompt
- **Plan panel** — dedicated panel for viewing agent's implementation plan
  - Collapsible plan view alongside chat messages
  - Real-time plan updates during agent execution
- **Chat history persistence** — conversations saved to disk
  - JSONL format with turn-level compaction (merges chunk streams, tool call updates)
  - Automatic replay on WebSocket reconnection
  - Stored in `~/.grove/projects/{project}/tasks/{task_id}/chats/{chat_id}/history.jsonl`
- **Server-side message queue** — pending message queue with pause/resume
  - Messages queued during WebSocket disconnection, replayed on reconnect
  - Concurrent prompt cancellation support
- **Terminal protocol** — shell mode integration for ACP agents
  - Shell mode shortcut for quick terminal access within chat

### Changed

- **Storage layout migrated to task-centric structure** — `grove migrate` command
  - Per-task data consolidated into `tasks/<task-id>/` directories
  - Notes: `notes/<id>.md` → `tasks/<id>/notes.md`
  - Reviews: `review/<id>.json` → `tasks/<id>/review.json`
  - Activity: `activity/<id>.jsonl` → `tasks/<id>/activity.jsonl`
  - Automatic migration on first run, with `storage_version` tracking in config
- **Legacy backward-compat code removed** — cleaned up obsolete compatibility layers
  - Removed `chats_legacy` field and auto-migration from Task struct
  - Removed `location` string fallback from review comment API
  - Removed unused `migrateLayoutConfig` function
  - Removed legacy uppercase pane type colors, unified presets to lowercase

### Fixed

- **New Task dialog field colors** — swapped editable/readonly field colors for correct visual hierarchy

## [0.5.0] - 2026-02-14

### Added

- **AutoLink** — automatic symlink creation for worktrees
  - Symlinks node_modules, IDE configs (.vscode, .idea), and build artifacts (target, dist) from main repo to worktrees
  - Configurable glob patterns with gitignore checking for safety
  - TUI and Web UI configuration panels with preset patterns
  - Significantly reduces setup time for new tasks (no re-install, no re-build)
- **Second reminder for unsubmitted tasks** — additional notification when task remains unsubmitted after archiving
- **Remote branch lazy loading** — on-demand loading of remote branches in Web UI for better performance with large repositories
  - Collapsible remote sections (origin, upstream) with automatic folder expansion
  - Filters invalid remote branch names
  - Auto-updates task target branches when switching in main repo
- **Operation layer refactoring** — unified task operations (create/archive/recover/reset/merge/sync) eliminating TUI/Web duplication
  - New `src/operations/tasks.rs` module as single source of truth
  - 331 lines of duplicate code removed across TUI and Web API
  - Type-safe error handling with existing GroveError/Result

### Fixed

- **Editor file tree refresh** — files now appear/disappear immediately after create/delete operations
  - Includes untracked files (via `git ls-files --others`)
  - Filters out deleted files still in git index
- **Git push upstream** — auto-set upstream when pushing new branches (fixes "no upstream branch" error)
- **Terminal performance** — XTerminal component properly unmounts when hidden, avoiding layout resize overhead
- **Blitz keyboard shortcuts** — Command key state now handled via CSS to prevent text selection loss
- **Archive confirmation UX** — professional wording and improved error messages
  - "Worktree" → "Working tree", clearer warning symbols
  - Unified wording between TUI and Web interfaces
- **Dangerous hotkeys removed** — removed accidental Archive/Clean/Reset hotkeys in Blitz mode
  - 'a' (Archive), 'x' (Clean), 'r' (Reset) removed; require menu access with confirmation
  - Added proper 'r' (Review), 'e' (Editor), 't' (Terminal) shortcuts aligned with TasksPage
- **Context menu positioning** — fixed overflow issues near viewport edges in Editor

### Changed

- **Hooks refactored** — custom hooks architecture in Web frontend eliminates code duplication
  - `useTaskPageState` (~250 lines): page-level state management
  - `useTaskNavigation` (~70 lines): j/k navigation logic
  - `usePostMergeArchive` (~160 lines): post-merge archive workflow
  - `useTaskOperations` (~450 lines): all task Git operations
  - BlitzPage: 1100 → 675 lines (-39%), TasksPage: 1154 → 610 lines (-47%)
- **AutoLink config simplified** — always enabled, always checks gitignore
  - Moved to Development Tools section in Web UI
  - Removed redundant enable/check_gitignore toggles

### Performance

- **Get Project API optimized** — 70% faster with data reuse and parallelization
  - Get Project: 1600ms → 480ms (3.3x faster)
  - Convert to response: 1200ms → 80ms (15x faster)
  - FileChanges struct extended with `files_changed` field for zero-cost file counts
  - Parallel worktree processing using rayon

### Documentation

- **CLAUDE.md** — added Web frontend build requirement documentation
- **MCP config** — updated to `~/.claude.json` path, added CodeX example

### Removed

- **Dead code cleanup** — removed unused Dashboard and TaskDetail components from Web UI

## [0.4.13] - 2026-02-11

### Added

- **Web: Comment filtering in Comments tab** — Filter comments by status (All/Open/Resolved) with Outdated included under Open status
- **Web: File system operations in Editor** — Context menu support for file operations in the Editor mode
- **Web: Review/Editor keyboard shortcuts** — Removed dangerous action hotkeys and added mode-specific keyboard shortcuts

### Fixed

- **Review: Markdown rendering spacing issues** — Unified markdown rendering using MarkdownRenderer component for consistent spacing between Review comments and Notes
  - Removed `white-space: pre-wrap` inheritance from diff table that was preserving markdown source newlines
  - Added `[li>&]:mb-0` to remove margin from paragraphs inside list items
  - Fixed excessive spacing between list items in comments
- **Review: Auto-expand navigation improvements** — Enhanced comment navigation experience
  - Auto-expand collapsed code chunks when navigating to comments
  - Auto-expand collapsed files when navigating to comments
  - Auto-expand comment cards when clicking from Conversation panel
  - Use `end_line` instead of `start_line` for navigation (comments render at end_line)
  - Added retry mechanism for async gap expansion
- **Review: Comment line number clamping** — Comments with line numbers exceeding file length now render at the last line (frontend logic)
  - Properly handles both ADD and DELETE sides
  - Works for all comment statuses (resolved/open/outdated)
  - Pure view layer logic, doesn't modify backend data
- **Review: Outdated comment line number clamping** — Outdated comments now clamp to file's last line when anchor exceeds file length
- **Web: Panel switching optimization** — Improved animation performance and state management for panel transitions
- **Web: Viewed status tracking** — Fixed viewed status tracking for files in All Files mode
- **Review: CSS color variable fix** — Replaced undefined `--color-primary` with `--color-highlight`

### Documentation

- **CLAUDE.md: Web frontend build requirement** — Added documentation for web frontend build process

## [0.4.12] - 2026-02-11

### Added

- **Web: Version update notification** — Web and GUI now show a compact, auto-dismissing notification banner when a new version is available
  - New API endpoint `/api/v1/update-check` reuses TUI's update detection logic
  - 24-hour cache to avoid frequent GitHub API requests
  - Displays in top-center with version info and quick actions
  - Auto-dismisses after 10 seconds, persists dismissal per browser session
  - "View Release" button links to GitHub releases page
  - "Copy Command" button copies install script to clipboard
- **Review: Code search with Ctrl+F** — Full-text code search across diff view with match highlighting
  - Ctrl/Cmd+F opens floating search bar
  - Real-time match counting (e.g., "3/15")
  - Navigate between matches with Enter/Shift+Enter or arrow buttons
  - Works in both syntax-highlighted and plain text code
  - Case-sensitive search toggle
  - Current match highlighted with orange outline
  - Auto-scroll to matches with smooth animation
- **Blitz: Quick task navigation shortcuts** — Hold Command/Ctrl to see numbered badges (1-9,0) on first 10 tasks, press Command+number to instantly select that task
- **Blitz: Drag-to-reorder tasks** — Drag task cards to reorder them in the list
  - Visual feedback during drag (opacity change, border indicator)
  - Custom sort order persists in session state
  - Smooth animations and cursor changes

### Fixed

- **Worktree paths registered as separate projects** — Worktree directories are now properly excluded from project registration, preventing nested project clutter in the projects list
- **Review: Comment collapse button not working** — File-level comment collapse/expand functionality now works correctly with proper state management
- **Review: Outdated comments auto-collapsing** — Changed auto-collapse logic to only affect resolved comments, not outdated ones

## [0.4.11] - 2026-02-09

### Fixed

- **Unified diff multi-line comment button not appearing** — cross-side text selections in unified view now correctly show the comment button (side check restricted to split mode only)
- **Comment author showing "You" instead of git user name** — comment creation and replies now use `git user.name` from worktree config as default author, passed through frontend → API → backend
- **Comment placed at wrong line when anchor text has multiple matches** — `find_anchor()` now collects all matches and picks the one closest to the original line number, preventing relocation to earlier occurrences of common patterns like `if err != nil {`

## [0.4.10] - 2026-02-09

### Fixed

- **MCP review tools missing structured comment IDs** — `grove_read_review`, `grove_add_comment`, and `grove_reply_review` now return structured JSON responses with explicit `comment_id` fields, enabling AI agents to reliably extract IDs and reply to comments
- **Zellij sessions missing environment variables** — Zellij sessions now inject `GROVE_*` env vars via KDL layout `export` prefix in all pane commands
- **Review: Comment Detail Modal not refreshing after reply** — expanded comment now derives from latest comments array by ID, so replies appear immediately
- **Review: Esc key in Comment Detail Modal exiting Review mode** — Esc now uses layered capture-phase handling: closes reply form first, then modal, without propagating to parent

### Added

- **Project name tag** — task headers now display the project name as an inline tag badge next to the task name (TaskInfoPanel, TaskView header, and compact toolbar)

### Changed

- **Blitz mode: removed task float-to-top** — selecting a task no longer reorders the list; tasks stay in their natural sort order
- **Blitz mode: single-click enters terminal** — clicking a task now directly opens the terminal view (previously required double-click)
- **Blitz mode: periodic card sweep effect** — selected task card shows a subtle left-to-right highlight sweep that repeats every few seconds
- **Review: Conversation Sidebar filtered in Changes mode** — comments are now filtered to only show those belonging to files visible in the current diff
- **Review: Conversation Sidebar click behavior** — project comments expand on click; file comments navigate to file; inline comments scroll to the exact line
- **Review: Comment Detail Modal Reply button** — now uses theme highlight color instead of muted gray

## [0.4.8] - 2026-02-08

### Fixed

- **Icon loading race condition** — fixed race condition in app icon extraction caused by shared temp file names
  - Now uses unique temp files (target path + nanoseconds) to prevent conflicts
  - Improved cache naming: uses bundle_id instead of hash for better readability
  - Reduced browser cache from 24h to 5min, added ETag for validation
- **Git commit button** — fixed button that was only showing toast, now properly opens commit dialog
- **Git tab 404 errors** — fixed by checking archived tasks in addition to active tasks
- **Settings accordion behavior** — now properly closes other tabs when opening a new one

### Added

- **VSCode-style file icons** — file tree now uses vscode-icons-js library for proper file type icons
  - Replaced generic colored icons with specific file type icons

### Changed

- **TaskInfoPanel close button** — replaced confusing ArrowLeft icon with X icon for better UX
  - Clearer visual distinction between "close panel" and "collapse panel" actions

## [0.4.7] - 2026-02-08

### Changed

- **MCP `grove_reply_review`** — now only appends reply text, no longer changes comment status; added `author` field support
- **MCP `grove_add_comment`** — switched from `location` string to structured parameters (`file_path`, `start_line`, `end_line`, `content`, `author`)
- **MCP `grove_complete_task`** — description now emphasizes ONLY call when user explicitly requests; never automatically

### Added

- **`update_comment_status()` storage API** — dedicated function for changing comment open/resolved status, separated from reply logic
- **`PUT .../review/comments/{commentId}/status` REST endpoint** — Web UI now uses this dedicated endpoint for Resolve/Reopen actions
- **`updateCommentStatus()` frontend API** — new client function calling the status endpoint

## [0.4.5] - 2026-02-06

### Added

- **Blitz mode** — cross-project Active Tasks aggregation view
  - Aggregates active tasks from all registered projects into a single list
  - Card-style task items with project name badges and code change stats
  - Notification-aware sorting (critical > warn > notice), then by updatedAt
  - Selected task floats to top with smooth layout animation
  - Aurora background effect with slow rotating conic gradient
  - Staggered entrance animation with amber shimmer loading effect
  - Full keyboard shortcut support (j/k navigation, all task actions)
  - Reuses TaskInfoPanel, TaskView, and all dialog components from Zen mode
- **LogoBrand component** — artistic mode indicator replacing plain logo text
  - Zen: Leaf icon with emerald-to-violet gradient, vertical fade transition
  - Blitz: Zap icon with amber accent, horizontal slide, lightning badge on logo
  - Click to toggle between Zen and Blitz modes
- **Mode transition effects** — component-level slide animations between Zen and Blitz

### Fixed

- **Duplicate projects in list** — `load_projects()` now deduplicates by path, keeping the newest entry
- **Infinite API loop on Manage Projects** — prevented re-render cycle caused by `isLoading` state toggling on refresh

## [0.4.4] - 2026-02-06

### Added

- **Hook Inbox** — notification center accessible via Bell icon in web sidebar
  - Popover displays all hook notifications across projects with level icons, timestamps, and messages
  - Click a notification to navigate to the corresponding project + task and auto-dismiss
  - Dismiss button (×) on each notification for manual clearing
  - Red badge on Bell icon shows unread count (9+ cap)
  - 5-second polling via React context (`NotificationProvider`)
- **Hook message support** — `grove hooks <level> --message "text"` attaches a message to notifications
  - TUI hook config wizard updated with new "Message" input step (4-step flow)
  - Web settings hook config updated with message input field
- **Task notification indicators** — colored dots (red/yellow/blue) next to task names in web task list
  - Clicking a task with a notification auto-dismisses it
- **Hooks REST API** — `GET /api/v1/hooks` lists all notifications, `DELETE /api/v1/projects/{id}/hooks/{taskId}` dismisses one
- **Enhanced hooks storage** — `HookEntry` model with `level`, `timestamp`, and optional `message`
  - Backward-compatible deserialization: old format (`task = "notice"`) parsed alongside new table format

## [0.4.3] - 2026-02-05

### Added

- **Monaco Editor panel** — new "Editor" button in Task view opens an embedded code editor
  - File tree sidebar (250px) built from `git ls-files`, with expandable directories
  - Monaco Editor with syntax highlighting and auto language detection (30+ languages)
  - `Cmd/Ctrl+S` to save files directly to the worktree
  - File read/write API with path traversal protection (`GET/PUT /api/v1/.../file?path=...`)
- **Editor button in Info panel** — click "Editor" from task details to enter terminal mode with editor open

### Changed

- **Toolbar action reorder** — Git actions (Commit, Rebase, Sync, Merge) now appear first, panel actions (Review, Editor) follow, in both Info panel and Terminal toolbar
- **Editor/Review mutual exclusion** — opening one panel automatically closes the other; terminal collapses for both

## [0.4.2] - 2026-02-05

### Added

- **Zellij multiplexer support** — use Zellij as an alternative to tmux for terminal sessions
  - Global multiplexer config in `config.toml` (`multiplexer = "tmux"` or `"zellij"`)
  - Per-task multiplexer tracking — each task records which multiplexer created it
  - Session dispatcher (`src/session/mod.rs`) routes all operations to tmux or zellij
  - Zellij session lifecycle: create (via `-s -n` layout), attach, kill, exists check
  - KDL layout generation for all presets (single, agent, agent-shell, 3-pane, custom)
  - ANSI-stripping for `zellij list-sessions` output parsing
  - Cleanup of EXITED sessions via `delete-session` before re-creation
  - Monitor mode: Leave shows toast with `Ctrl+o → d` hint (no programmatic detach API)
  - Monitor mode: Exit properly kills zellij session via dispatcher
- **TUI multiplexer selector** — new Config Panel step for choosing tmux/Zellij
  - Shows install status for each option, prevents selecting uninstalled multiplexer
- **Web multiplexer selector** — integrated into Environment settings
  - Dependency list split into base deps and multiplexer section with divider
  - Click tmux/zellij row to switch, "Active" badge on current selection
- **Environment check updated** — requires at least one of tmux or zellij installed

## [0.4.1] - 2026-02-05

### Added

- **Grove GUI (macOS)** — native desktop application using Tauri 2 WebView
  - `grove gui` launches a native desktop window sharing the same frontend as `grove web`
  - Built as optional Cargo feature (`--features gui`), enabled by default in macOS releases
  - Auto port fallback: if default port is in use, automatically tries the next available port
- **Theme-aware project icons** — project icon colors now adapt to the active theme
  - Ported per-theme accent palettes (10 colors) from TUI to web interface
- **Dynamic version display** — Welcome page now shows version from `Cargo.toml` via `/api/v1/version` endpoint
- **Markdown rendering** — Notes tab now uses `react-markdown` + `remark-gfm` for full GFM support
  - Headings (h1-h6), tables, code blocks, blockquotes, task lists, and more
- **Auto port fallback** — `grove web` and `grove gui` automatically try next port if default is in use (up to 10 attempts)
- **Merge with Notes injection** — task notes are automatically injected into merge commit messages (squash & merge-commit), works across TUI, Web, and MCP
- **File Search Bar** — fuzzy file search in Task Terminal view (`Ctrl+F` to focus)
  - Searches all git-tracked files in the task worktree
  - `Tab` to multi-select files, `Enter` to copy paths to clipboard, `Esc` to close
  - Fuzzy matching with path-segment-aware scoring and match highlighting

### Fixed

- **Git operation buttons blocking UI** — removed full-screen overlay during Pull/Push/Fetch/Commit; buttons now disable individually
- **Notes textarea not expanding** — fixed CSS flex layout issue where edit mode textarea didn't fill available space
- **Projects page navigation lag** — double-clicking a project now navigates instantly (loads details in background)
- **Toast notification position** — moved from top-right (blocking New Task button) to top-center
- **Toolbar dropdown menu clipped** — removed `overflow-hidden` from header container so "..." actions menu renders correctly

### Changed

- **CI/CD: macOS releases now include GUI support** — GitHub Release binaries for macOS (arm64/x86_64) are built with `--features gui`, providing TUI + Web + GUI in a single binary
- **Increased minimum GUI window size** — from 1100x700 to 1280x720 to prevent content clipping
- **Removed Welcome page icon glow effect** — cleaner logo appearance

## [0.4.0] - 2026-02-05

### Added

- **Grove Web** — full-featured web interface for managing Grove projects and tasks
  - Built with React + TypeScript + Vite, embedded directly in the binary
  - Dashboard view with repository overview, branch list, commit history
  - Projects page for managing multiple git repositories
  - Tasks page with full task lifecycle management (create, archive, recover, delete)
  - Integrated web terminal via WebSocket (xterm.js)
  - Git operations UI: branches, checkout, pull, push, fetch, stash
  - Code review integration with difit status and comments display
  - Task stats visualization with activity timeline
  - Dark/light theme support with multiple color schemes
- **`grove web` CLI** — start the web server (`grove web` or `grove web --port 3001`)
  - Auto-builds frontend on first run if needed
  - Embeds static assets via `rust_embed` for single-binary deployment
- **Web API** — comprehensive REST API (Axum-based)
  - `/api/projects` — list, add, delete projects
  - `/api/projects/{id}/tasks` — full CRUD + archive/recover operations
  - `/api/projects/{id}/tasks/{id}/sync`, `/commit`, `/merge`, `/reset`, `/rebase-to`
  - `/api/projects/{id}/git/*` — branches, commits, checkout, pull, push, fetch, stash
  - `/api/projects/{id}/tasks/{id}/difit` — code review server integration
  - `/api/projects/{id}/tasks/{id}/stats` — task activity statistics
  - `/api/terminal` — WebSocket terminal for interactive shell access
  - `/api/config` — global configuration management
- **`grove fp` CLI** — interactive file picker using fzf
  - Tab to multi-select, Enter to copy path, Ctrl-O to open file
  - Requires fzf to be installed
- **FilePicker pane role** — available in Custom Layout builder for agent workflows
- **Rebase to target branch** — new action in Tasks page to rebase worktree onto target
- **Task count in Branch Drawer** — Dashboard shows number of tasks per branch

### Fixed

- **File watcher path mismatch** — fixed issue where file activity tracking could miss edits due to path normalization differences

## [0.3.1] - 2026-02-03

### Added

- **MCP Server** — Model Context Protocol server for AI agent integration (`grove mcp`)
  - `grove_status` — check if running inside a Grove task, get task context
  - `grove_read_notes` — read user-written task notes
  - `grove_read_review` — read code review comments with IDs and status
  - `grove_reply_review` — batch reply to review comments with resolved/not_resolved status
  - `grove_complete_task` — complete task in one operation (commit → rebase → merge)
- **Review Comments System** — enhanced code review workflow
  - Comments parsed from difit's `diff_comments.md` output
  - AI replies stored separately in `replies.json` (preserves original comments)
  - Status tracking: open, resolved, not_resolved
  - Location-based reply matching for comment persistence across re-reviews
- **difit Session Monitor PID** — tracks which Grove process is monitoring each difit session
  - Prevents duplicate monitoring threads on TUI refresh
  - Enables reliable session recovery after Grove restart

### Changed

- **Simplified difit monitoring** — refactored to share code between Project/Monitor modes
  - Extracted `spawn_difit_thread` for code reuse
  - `DifitSession` now has `is_difit_alive()`, `is_being_monitored()`, `needs_reattach()` helpers
- **Streamlined config panel** — removed redundant code paths
- **Streamlined preview panel** — simplified rendering logic

### Removed

- **`grove agent` CLI** — replaced by MCP server tools
  - `grove agent status/summary/todo/notes` removed
  - AI agents should use MCP tools instead
- **`grove init` worktree setup** — GROVE.md injection removed
  - AI integration now handled via MCP environment variables
- **AI data storage** — `ai_data.rs` (summary/TODO) removed, replaced by MCP workflow
- **Legacy diff_comments.rs** — merged into `comments.rs` with enhanced functionality

## [0.3.0] - 2026-02-03

### Added

- **Stats Tab** — 5th sub-tab in preview panel for task activity monitoring
  - File edit heatmap showing top 10 edited files with color gradient
  - Activity timeline with 1-minute granularity, color-coded by intensity
  - Summary section with total edits, files touched, last activity time
- **File Watcher** — background file system monitoring for worktree directories
  - Tracks only git-tracked files (via `git ls-files`) to filter noise
  - Captures direct edits, atomic writes (rename pattern), and AI tool modifications
  - Debounce logic (2 seconds) to deduplicate rapid events
  - Batch processing (100ms batches) for performance optimization
- **Activity Persistence** — edit history stored to disk
  - JSONL format at `~/.grove/projects/<hash>/activity/<task_id>/edits.jsonl`
  - Auto-flush every 30 seconds or every 10 events
  - Memory-limited to 1000 events (older events preserved on disk)
- **Monitor Stats Support** — Stats tab available in Monitor mode
  - Read-only mode loads history from disk without active file watching
  - Refreshable with `r` key to see latest activity

### Changed

- **Diff tab renamed to Review** — better reflects its code review purpose

## [0.2.3] - 2026-02-01

### Fixed

- **Kill tmux session on monitor exit** — tmux session is now properly terminated when exiting the monitor view
- **difit session persistence** — difit review sessions are persisted across monitor restarts

## [0.2.2] - 2026-01-30

### Added

- **Diff Tab** — 4th sub-tab in preview panel for code review comments
  - Displays parsed review comments from difit sessions
  - Scrollable content with file location highlighting
- **Background difit execution** — `d` key launches difit in background thread
  - TUI stays responsive during review (no suspend/resume)
  - Diff tab shows spinner banner ("Reviewing in difit...") while active
  - Auto-saves comments and switches to Diff tab on completion
  - Prevents duplicate launches with toast notification
- **Review action in Monitor sidebar** — GROVE ACTIONS → Edit group
- **Review action in Action Palette** — available via Space in Project mode
- **Action group colors** — Monitor sidebar actions color-coded by group
  - Git: green, Edit: blue, Task: yellow, Session: red
- **Action Palette grouping** — actions separated by group with empty lines
  - Group-specific highlight colors when selected
- **Dynamic Action Palette height** — adapts to action count and screen size
- **Scrollable Action Palette** — selection-following scroll on small screens
- **Scrollable Monitor sidebar** — virtual-row scroll for GROVE ACTIONS

### Fixed

- **Custom layout pane assignment bug** — nested splits assigned commands to wrong panes. `list_pane_ids().last()` assumed creation order, but tmux returns layout order. Fixed by diffing pane sets before/after split
- **difit output always empty** — `Stdio::null()` on stdin caused difit to exit immediately; removed stdin null to let difit run normally
- **Stale diff comments after re-review** — always overwrite saved comments file, even when review produces no comments

## [0.2.1] - 2026-01-30

### Added

- **Custom Layout Builder** — recursive wizard for building arbitrary tmux pane layouts
  - Binary tree model: Split (H/V) as internal nodes, Pane (Agent/Grove/Shell/Custom) as leaves
  - Up to 8 panes per layout, split options auto-disable at capacity
  - Esc to backtrack through the build path, auto-advance on leaf assignment
  - Custom command input for arbitrary pane commands
  - Persisted as JSON tree in `config.toml` under `[layout.custom]`

### Fixed

- **Selection index out-of-bounds after task clean** — after cleaning a task, all actions (archive, clean, sync, merge, etc.) would stop working until restart. Fixed by clamping the list selection index in `ensure_selection()`

## [0.2.0] - 2026-01-28

### Added

- **AI Agent Integration** — `grove agent` CLI subcommand for AI-managed task workflows
  - `grove agent status` — check if running inside a Grove-managed task
  - `grove agent summary` — read/write cumulative task summaries
  - `grove agent todo` — read/write TODO lists with done tracking
  - `grove agent notes` — read user-provided task notes
- **Grove Init for Worktrees** — automatic AI integration setup on task creation
  - Generates `GROVE.md` workflow guide in each worktree
  - Injects mandatory integration block into `CLAUDE.md` / `AGENTS.md`
  - Excludes `GROVE.md` from git tracking via `.git/info/exclude`
- **AI Data & Notes Storage** — persistent storage for agent summaries, TODOs, and notes
  - Stored under `~/.grove/projects/<hash>/ai/<task_id>/`
  - Notes stored under `~/.grove/projects/<hash>/notes/<task_id>.md`
- **Preview Panel** — side panel showing task details (Git info, AI summary, notes)
  - Scrollable content with `j/k` keys
  - Sub-tabs: Git, AI Summary, Notes
  - External notes editor support (`$EDITOR`)
  - Auto-refresh on periodic data reload
  - Now opens by default
- **Workspace Card Grid** — redesigned workspace project list
  - Card-style grid layout with gradient color blocks
  - Theme-aware accent color palette (10 colors per theme)
  - Smart path compression for long paths
  - Grid navigation with arrow keys, scrolling support
- **Terminal Tab Title** — sets terminal tab name based on context
  - Workspace mode: "Grove"
  - Project mode: "{project_name} (grove)"
  - Restores default on exit
- **Theme Color Palettes** — per-theme accent palettes for workspace cards
  - Each of the 8 themes defines a unique 10-color gradient palette
  - Card backgrounds palette added to ThemeColors

### Changed

- Stronger CLAUDE.md/AGENTS.md injection — mandatory first-step instruction replaces conditional check
- Preview panel opens by default when entering Project view
- Git helpers: added `recent_log`, `diff_stat`, `uncommitted_count`, `stash_count`
- Fixed merged status detection: use `commits_behind` instead of `commits_ahead`
- Improved AI tab message for legacy tasks without integration
- Footer shortcuts updated for panel navigation
- Theme-aware toast rendering (uses ThemeColors instead of hardcoded colors)
- Extracted shared `truncate()` helper to `components/mod.rs`

## [0.1.6] - 2025-01-27

### Changed

- Simplify hook notification cleanup: clear on tmux detach instead of checking client attachment
- Branch names now limited to 3 words with a 6-digit hash suffix to prevent collisions
- Reduce event poll interval from 100ms to 16ms for lower input latency

### Removed

- `has_client_attached` tmux check (replaced by detach-based cleanup)

## [0.1.5] - 2025-01-18

### Fixed

- New tasks incorrectly showing as "Merged" status when branch and target point to the same commit

## [0.1.3] - 2025-01-16

### Added

- Version display in help panel with update status indicator
- Update checking via GitHub API (24-hour cache)
- Installation method detection (Cargo/Homebrew/GitHub Release)
- Reset action for Current/Other tabs (rebuild branch & worktree from target)

### Changed

- Removed Merge action from Other tab (requires checkout to target first)
- Linux builds now use musl for better compatibility on older systems

### Fixed

- GLIBC compatibility issue on Debian/older Linux distributions

## [0.1.2] - 2025-01-16

### Added

- Startup environment check for git and tmux 3.0+
- Auto-refresh every 5 seconds + manual refresh with `r` key
- Diff colors in worktree list and workspace detail (+green/-red)
- Support for `terminal-notifier` for better notification experience

### Changed

- Simplified branch name generation: default `grove/` prefix, user-defined prefix with `/`
- Improved notification message format: `[project] task name`
- Hook CLI now requires all environment variables before triggering
- Wider task name column in workspace detail view

### Fixed

- Use FNV-1a hash algorithm for deterministic project keys
- Hooks storage now uses project_key consistently
- Removed unused `is_clean()` and `display()` methods

## [0.1.1] - 2025-01-15

### Fixed

- Tab filtering and UI improvements
- Correct rust-toolchain in release.yml
- Correct install.sh URL branch name (main -> master)
- Resolve clippy warnings
- Apply rustfmt formatting

## [0.1.0] - 2025-01-14

### Added

- Initial release
- TUI for managing Git worktrees + tmux sessions
- Workspace view (multi-project) and Project view (single repo)
- Task creation, archiving, and deletion
- tmux session management (create, attach, kill)
- 8 color themes
- Hook notification system (notice, warn, critical)
