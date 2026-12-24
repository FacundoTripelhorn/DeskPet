# DeskPet — Interface (Hearth Balloon)

**Status: living design reference.** Hearth Balloon is the agreed visual direction for the panel, the Quick Bubble, the desktop bubbles, and how they connect to Dinosaurio. It can be refined during implementation; significant deviations are reviewed in their PR. Future functionality must not be presented as implemented. It does not change the provider boundary, the IPC security rules or the approval rules, which are in `AGENTS.md` (Architecture) and `docs/design.md`.

- **Reference prototype:** `docs/design/prototype.html`. Open it in a browser. It is mock data with no Cursor connection. Use its **Mode** control for day and night, **Agents** for one agent (today) or several (section 13), and **Simulate** for first run, a permission request while the panel is closed, another agent needing you, a disconnect, and two Cursor sessions at once (**Two at once**, 6.15).
- **Screens:** `docs/design/screens/`, every state in `day-*` and, except 19, `night-*`. Screens 01–19 show one agent, as today; 20–26 show several (section 13); 27 shows two live Cursor conversations in Active now (6.15).
- **Character art:** the approved Dinosaurio art is in `docs/design/dinosaurio/` (section 7), and the app ships it (`scripts/build-dinosaurio.mjs`, `docs/DINOSAURIO.md`).

When this document and the prototype disagree, this document wins. When this document and `docs/design.md` disagree on behaviour, `docs/design.md` wins and this document needs fixing.

---

## 1. What the design is

- **Dinosaurio is the way in.** Clicking him opens a small Quick Bubble above him. Short answers finish there. Long answers, code, history and settings open the panel.
- **The panel belongs to him.** A soft tail on the panel points at his head, and his portrait in the header changes with the session.
- **Replies read as prose.** Your messages are tinted bubbles. His replies are plain text with real code blocks. Tool steps sit inside the reply that caused them and fold to one line when the turn ends.
- **He asks before running commands.** A permission request is a card inside the reply, with **Allow once** and **Deny**. It also reaches you on the desktop when the panel is closed.
- **Warm by day, deep navy by night.** Day is Hearth's linen palette. Night uses the navy palette. Both follow Windows dark mode by default.
- **Quiet on the desktop.** One bubble at a time, no badges, no counters, no motion that is not driven by a real session event. The one exception is a small count badge on the pet's head while finished replies are unread (6.14).
- **Two conversations at once.** Up to two Cursor sessions can be live, each in its own folder. The panel shows one at a time, and History's **Active now** lists both (6.15).
- **Ready for more agents.** Cursor is the only agent today. When a second one exists, each conversation belongs to one agent, and the same panel switches between their sessions (section 13). With one agent, none of that shows.

## 2. Surfaces and windows

| Surface | Window | Size (DIP) | Notes |
|---|---|---|---|
| Dinosaurio | pet window (existing) | frame 208×109 | Unchanged drag, passthrough and recovery. |
| Quick Bubble | pet window | 340 wide, height to content, max 260 | Lives above the cat; flips below him when there is no room above. Replaces today's 220 px speech preview area. |
| Desktop bubbles | pet window | 340 wide, height to content, max 120 | Reply ready, needs you, problem, hello. One at a time. |
| Panel | panel window (existing) | 380×560 | Height clamps to the work area as `panelBounds` does today, minimum 420. |
| Docked panel | panel window | 420 × work-area height | Pinned to the screen edge nearest the cat. The cat sits on its inner bottom corner. |

### Placement

- The panel opens to the right of the cat, or to his left when it does not fit, as `panelBounds` decides today. Its top aligns with the cat's head minus 64 px, clamped to the work area.
- The tail (14×24) sits on the panel's edge facing the cat, at the height of the cat's head, clamped 24 px from the panel's top and 60 px from its bottom. When the panel flips sides, the tail flips. There is no tail when docked.
- The Quick Bubble and desktop bubbles centre on the cat's body. Their pointer (a 16 px rotated square) points at the cat's head. Near a screen edge the bubble shifts sideways and the pointer stays over the cat, exactly as the speech bubble does today.
- The cat never moves when a bubble or the panel opens (the window is laid out around the cat).

### Keyboard focus in the pet window

The Quick Bubble needs typing. The pet window takes focus **only** after an explicit gesture: a click on Dinosaurio (which opens the bubble and focuses its composer), a later click in the bubble, or the global Quick Bubble shortcut or the tray's **Quick Chat**. Never on its own: a bubble that is open for any other reason, and any notification, preview, startup or snapshot change, does not take the keyboard. A shortcut pressed while the pet page is still loading is held until it has loaded, then delivered only if the bubble is still open; the page commits the request synchronously so the composer is focused in the same task. Passthrough turns off over the bubble's rectangle while it is open and back on when it closes. Esc and a click elsewhere close it, and neither stops running work.

## 3. Colour tokens

Use these names in the renderer stylesheets (`src/renderer/styles/`, imported in order by `styles.css`). Every colour in the panel and bubbles comes from a token; no component uses a literal colour.

| Token | Day | Night | Use |
|---|---|---|---|
| `--dp-bg` | `#F5EEE3` | `#111723` | Panel and bubble background |
| `--dp-header` | `#ECE2D1` | `#182032` | Panel header, tail fill |
| `--dp-line` | `#DDCFB8` | `#263043` | Borders and dividers |
| `--dp-surface` | `#FFFBF5` | `#182032` | Composer, cards, Quick Bubble |
| `--dp-surface-2` | `#FBF6EE` | `#151C2C` | Portrait tile, history list, suggestions |
| `--dp-chip` | `#F1E8DA` | `#1F2940` | Context chip, inline code, hover |
| `--dp-text` | `#3A2E22` | `#E6ECF5` | Body text |
| `--dp-text-subtle` | `#6E5E48` | `#9AA6BA` | Status line, hints, placeholders, step trail |
| `--dp-text-disabled` | `#A5947A` | `#67738A` | Disabled icons only. Never for readable text. |
| `--dp-fur` | `#E39B3A` | `#F2AE4E` | Send button, paw icons, working dot |
| `--dp-on-fur` | `#2B1A04` | `#21160A` | Icon on the send button |
| `--dp-user` | `#F3D29C` | `#3A2D1B` | Your message bubble |
| `--dp-on-user` | `#3B2608` | `#FCE3BD` | Text in your message bubble |
| `--dp-state` | `#3D66B5` | `#7FA2F2` | "Needs you" dot, Allow once, focus ring, links |
| `--dp-ok` | `#6E8B5A` | `#6CC08A` | Ready dot, project dot, passed setup checks |
| `--dp-danger` | `#B3442C` | `#F0866A` | Errors, denied steps, risky permission |
| `--dp-warn-bg` | `#F8E7DD` | `#3A1E1A` | Inline notes, disconnected banner (night) |
| `--dp-warn-line` | `#EBC8B6` | `#5C2E25` | Their border |
| `--dp-warn-text` | `#6B3524` | `#F6C2B4` | Their text; disconnected banner (day) background |
| `--dp-code-bg` | `#FBF7F0` | `#0D1320` | Code blocks, command preview |
| `--dp-code-line` | `#E3D6C1` | `#263043` | Their border |
| `--dp-syn-keyword` | `#9B3F86` | `#D6A2F0` | Syntax: keywords |
| `--dp-syn-string` | `#4F7A3A` | `#8FD3A4` | Syntax: strings, added lines |
| `--dp-syn-function` | `#2F5FA8` | `#93B8FF` | Syntax: function names |
| `--dp-syn-number` | `#B0601A` | `#F5B56A` | Syntax: numbers, running steps |
| `--dp-syn-comment` | `#8E8272` | `#67738A` | Syntax: comments (italic) |
| `--dp-shadow` | `0 18px 44px rgba(52,34,10,.28)` | `0 22px 50px rgba(0,0,0,.55)` | Panel and bubbles, plus a 1 px `--dp-line` ring |

### Theme switching

- Default is **System**: the renderer follows `prefers-color-scheme`, which Electron drives from Windows.
- Settings offers **System**, **Day** and **Night**. The main process sets `nativeTheme.themeSource` to `system`, `light` or `dark` (`src/main/theme.ts`, the only place that sets it), before the windows open and on each change. Both windows follow `prefers-color-scheme`, with no reload. With System, a Windows change applies live; choosing System again follows Windows again.
- Night is not an inversion: the hierarchy is the same, only the palette changes.

### Contrast (checked, WCAG 2.1)

| Pair | Day | Night |
|---|---|---|
| `--dp-text` on `--dp-bg` | 11.4 | 15.1 |
| `--dp-text-subtle` on `--dp-header` | 4.9 | 6.6 |
| `--dp-text-subtle` on `--dp-bg` | 5.4 | 7.3 |
| `--dp-on-user` on `--dp-user` | 9.9 | 10.7 |
| `--dp-on-fur` on `--dp-fur` | 7.2 | 9.2 |
| `--dp-bg` on `--dp-state` (Allow once) | 4.8 | 7.1 |
| `--dp-danger` on `--dp-surface` | 5.4 | 6.4 |
| `--dp-warn-text` on `--dp-warn-bg` | 8.1 | 9.6 |
| `--dp-text` on `--dp-surface` (History rows, status words) | 12.8 | 13.7 |
| `--dp-text` on `--dp-chip` (chips, badges, capacity chip) | 10.9 | 12.2 |
| `--dp-text` on `--dp-surface-2` (strips, Quick Bubble banners) | 12.3 | 14.3 |
| `--dp-text-subtle` on `--dp-surface` (quiet buttons) | 6.1 | 6.6 |
| `--dp-state` on `--dp-surface` (desktop "Open to answer") | 5.4 | 6.5 |
| `--dp-state` on `--dp-surface-2` (Quick Bubble **Review**, at-capacity icon) | 5.2 | 6.8 |
| `--dp-danger` on `--dp-surface-2` (attention strip and Couldn't start icons) | 5.2 | 6.7 |

`--dp-text-disabled` is below 4.5 by design and is never used for text someone needs to read. Status dots are never the only signal: by day `--dp-fur` is 2.3 and `--dp-ok` 3.7 on `--dp-surface`, so every dot sits beside its word.

## 4. Type

- **UI and body:** Figtree 400, 500, 600, 700. Fallback `"Segoe UI Variable", "Segoe UI", system-ui, sans-serif`.
- **Code, commands, file names:** JetBrains Mono 400, 500. Fallback `Consolas, ui-monospace, monospace`.
- Both are SIL OFL 1.1. Bundle the `.woff2` files with the renderer and load them with `@font-face`. Do not load fonts from the network: the renderer's CSP and the local-first rule both forbid it.

| Role | Size / line height | Weight |
|---|---|---|
| Empty state and setup title | 21 / 1.2 | 700 |
| Name in header | 15 / 1.2 | 700 |
| Body, messages, composer | 13.5 / 1.5 | 400 |
| Secondary text, notes, permission explanation | 12.5 / 1.45 | 400 |
| Status line, step trail | 12 / 1.4 | 400 |
| Code | 11.5 / 1.55 | 400 |
| Hints under the composer | 11 / 1.4 | 400 |
| Group labels in lists (uppercase, +0.07em) | 10.5 | 700 |

## 5. Spacing, shape, elevation

- Base unit 4 px. Panel content padding 14 px; message gap 12 px; header padding 9 px 10 px; composer margin 6 px 10 px 4 px, padding 9 px 10 px 8 px.
- Radius: panel 16, Quick Bubble 16, cards and code blocks 10–12, composer 14, buttons 8, chips 999, portrait tile 12. Your message: 14 14 4 14 (the small corner points at you).
- Elevation: only the panel and bubbles have shadows (`--dp-shadow` plus a 1 px `--dp-line` ring). Nothing inside the panel has a shadow.
- Icons: 16 px stroke icons, 1.5–1.8 stroke, round caps, drawn inline as SVG components. Set used: send, stop, history, close, pin (dock), chevron, copy, spinner, warning, plug, paperclip (later), plus, search, folder, paw, expand, terminal, blocked.

## 6. Components

The prototype's markup is a working reference for every component below.

### 6.1 Panel header

Portrait tile, name, status line, then icon actions. In this stage, **History** (Ctrl+K while the panel is focused; Ctrl+Alt+Shift+H globally) and **Close** (Esc) use 30×30 controls with `title` and `aria-label`. The Dock icon waits for the docked panel (stage 9).

**Conversation actions** (⋯, before History): a menu button (`aria-haspopup="menu"`) shown only while several sessions are allowed and the conversation on screen holds a Cursor session that Active now offers to end (6.15). Its menu drops below the header, aligned with Close: 6.6's card (`--dp-surface`, 1 px `--dp-line`, `--dp-shadow`) with one `menuitem`, **End session…** (`--dp-text`, 600) over "Asks first. Local History is kept." (`--dp-text-subtle`). Click, Enter, Space, ↓ or ↑ open it on its item; Esc closes it and returns focus to the button; Tab or a click elsewhere closes it. **Stop** is never here: it stays in the composer (6.4).

The status line is a 7 px dot plus text. It updates once a second while a timer is shown.

| Situation (from the snapshot) | Dot | Text | Portrait |
|---|---|---|---|
| `setup` = `connecting` / `starting` | state | Connecting to Cursor… / Starting conversation… | neutral |
| idle, no messages yet | ok | Listening · {context} | neutral |
| idle, has messages | ok | Ready · {context} | neutral |
| `working` | fur, with a 3 px halo | Working · {context} · {seconds}s | curious |
| awaiting approval (new, see 6.5) | state, with halo | Needs you · {context} · {m:ss} | surprised |
| `completed` | ok | Done · {context} | happy |
| `cancelled` | ok | Stopped · {context} | neutral |
| `stalled` | danger | No reply for a while · {context} | sleepy |
| `error` | danger | Something went wrong | grumpy |
| `disconnected` | danger | Disconnected | grumpy |
| CLI or auth problem (6.9) | ok | Listening · {context} | neutral |

`{context}` is `snapshot.context.label`: "General" for General chat, or the project folder name. Never a full path.

With several agents, the portrait carries the conversation's agent mark on its corner (13.2). The status line does not repeat the agent name, so it stays on one line. Texts that name Cursor here ("Connecting to Cursor…") use the conversation's agent name.

### 6.2 Tail

A 14×24 curved wedge filled with `--dp-header`, drawn outside the panel's edge (see section 2). It is decoration only: `aria-hidden`.

### 6.3 Message list

- **Your message:** right-aligned, max 84% wide, `--dp-user` background, padding 8 px 11 px.
- **His reply:** full width, no bubble. Supports paragraphs, lists, inline code, and fenced code blocks. Links show as plain text for now; opening them needs a main-process IPC call that does not exist yet.
- **Code block:** `--dp-code-bg`, 1 px `--dp-code-line`, radius 10. A bar on top shows the language and file name if given, and a **Copy** button that says **Copied** for 1.4 s. Code does not wrap; it scrolls sideways inside the block.
- **Step trail:** each tool step is one line: a paw icon when done, a spinner when running, a blocked icon when denied or blocked. File names and commands are in mono. When the turn ends, the trail folds to one line, such as "Read 2 files, edited 1, ran 1 command · 7s". Clicking it expands the steps, and **Hide steps** folds them again. Steps belong to the reply that caused them, so the controller has to attach tool events to the current assistant message. Today they sit in a separate Activity list.
- **Streaming:** text appears in place, with a 7 px block caret at the end. Before the first text arrives the reply shows "Thinking". Only the reply that is streaming re-renders; the rest of the list stays still, so clicks on Copy or a fold are never lost mid-stream.
- **Queued message:** right-aligned, dashed `--dp-fur` outline at 60%, `--dp-surface-2` fill, with "Sends after this reply · Remove". Removing needs a new queue call; today `TurnQueue` only holds.
- **Stopped:** a line under the reply: "Stopped. Nothing after this point was applied."
- **Scrolling:** follows the reply only when you are within 48 px of the bottom. The layout check must run before paint (`useLayoutEffect`) so scrolling up during a reply holds your place.

### 6.4 Composer

**Stage-2 Windows usability feedback:** the 380×560 panel must prioritize the scrollable conversation. Its composer is a compact single-line entry that grows only while typing (up to ~112 DIP), with Send/Stop beside the text field and context/new-chat actions in a small secondary row. Technical session diagnostics, activity history and the preferences (6.16) live behind the header's Settings & diagnostics action, not in a permanently tall composer. The existing Ctrl+Enter send behavior remains until stage 4; no unfinished preference is presented as functional. Persistent unread replies are built as described in 6.14.


- **Text area:** grows from 38 to 120 px, then scrolls. **Enter sends; Shift+Enter adds a line.** This replaces today's Ctrl+Enter.
- **Placeholders:** "Message Dinosaurio" (idle), "Add another message…" (working), "Reconnect to keep going" (disconnected).
- **Context chip:** a dot and the context label, with a chevron, at the bottom left. It opens the context menu (6.6).
- **Agent chip:** only with several agents set up, before the context chip: the agent mark and name, with a chevron. It opens the agent menu (13.3).
- **Send button:** 32 px circle on the right.

| State | Button | Label |
|---|---|---|
| Empty text, idle | send icon on `--dp-chip`, disabled | Send |
| Has text, idle | send icon on `--dp-fur` | Send |
| Working, empty text | stop icon on `--dp-text` | Stop |
| Working, has text | send icon on `--dp-fur` | Queue message, or Send now when the agent takes messages mid-reply (13.6) |

- **Hint line** under the composer, left and right: "Enter to send · Shift+Enter new line" and "Ctrl K history". While working: "Esc stops Dinosaurio". While a permission is waiting: "Esc stops and denies".
- No attachment button until attachments exist. Do not ship a disabled placeholder icon.
- The draft survives closing the panel and switching conversations. An unsent message goes back into the composer (existing `restoreDraft`).

**Stage-4 implementation:** the composer sends on Enter while Shift+Enter adds a newline (Ctrl+Enter still works for compatibility; IME composition must not send). The compact context chip opens a functional menu above the composer for General or a native project folder picker. When a Cursor session already exists, switching opens a fresh conversation in the chosen context without asking; the old one keeps its session and keeps running (6.15), and cancelling the native picker changes nothing. Neither a running reply nor queued prompts block it; only another navigation still finishing holds the picker back. Recent-folder selection is deferred until a trustworthy main-process-managed picker exists; never send a filesystem path through renderer IPC. Queued messages show an actual **Remove** control; removal is validated by message UUID, only succeeds while the instruction remains pending, and must survive History transcript merges and restart. Unread replies are in 6.14.

### 6.5 Permission card

Shown inside the reply when Cursor asks to run a command or make another change that needs approval.

- **Header:** a terminal icon (or a warning icon when risky), the question ("Run a command?", "Install a package?", "Change a file outside the project?"), and the context label on the right.
- **Command:** the exact command or target in mono on `--dp-code-bg`, wrapped, never truncated.
- **Explanation:** one sentence on what it can touch, built from the request kind and the conversation's folder, for example "Runs the test script from package.json in ~\code\deskpet. It can read and change files in that folder." It must not claim the folder confines the agent.
- **Actions:** **Allow once** (`--dp-state` filled) and **Deny** (outlined). There is never an "always allow".
- **Risky requests** (install, network, delete, or a write outside the conversation's folder) use the danger colour for the border and icon, and **Allow once** becomes outlined in danger instead of filled.
- **Hint:** "Typing below won't answer this." Neither button takes focus by itself, and Enter in the composer never answers the card. Tab reaches both buttons.
- **After a decision** the card disappears and the step trail records it: "Ran npm test · 42 passed" or "Didn't run npm test · you said no". Stop while a card is waiting denies it and records "· stopped".
- **While waiting:** the status line shows "Needs you" with a timer, the portrait and tray icon switch to the surprised face, and the pet meows silently once, then listens (7.2). If the panel is closed, the card also appears as a desktop bubble (6.11).

**Built, as approved: card A in the panel, banner Q1 in the Quick Bubble, D1 + D2 on the desktop.** Where the build differs from the list above, the build is what ships:

| | Built |
|---|---|
| What is asked | Only a command (`kind: execute`) whose exact structured input (`rawInput.command`) arrived in Cursor's `tool_call` and never changed. File changes, MCP tools, web access, anything else, and a command DeskPet could not see exactly, keep the automatic rejection, recorded as a step that says why ("Didn't run … · DeskPet only asks about commands"). |
| Card | One look for every command (approved A): terminal icon, "Run a command?", the context label, the command exactly as sent (wrapped, never shortened; a very long one scrolls inside the card), every other field Cursor sent ("Also sent: timeout 30000"), and: "Cursor asked to run this in **{folder}**. A command can read and change files there **and anywhere else your account can reach**; the folder doesn't limit it." No risky variant: DeskPet cannot tell what a command does, so it does not pretend to rank them. |
| Hidden characters | Controls, bidi overrides and isolates, zero-width and other invisible characters, and non-ASCII spaces are shown as `⟨U+XXXX⟩` on `--dp-warn-bg`, in the card and in every step title. Nothing is dropped. |
| Allow once | Counts only after the card has existed, and the panel has been focused, for 1 s (`APPROVAL_ARM_MS`). Until then it is `aria-disabled`, stays in the tab order, and a click does nothing. The main process enforces the same rule from the real window's focus events. Deny never waits. A held key's auto-repeat never presses either button; after the first press both wait for the result. |
| Expiry | DeskPet denies a request nobody answered after **10 minutes** (approved). ACP has no timeout; Cursor would wait forever. |
| After a decision | The card disappears; the step trail records "Allowed once · npm test" (✓, "You allowed it") or "Didn't run npm test · you said no / stopped / no answer in 10 min / Cursor disconnected / Dinosaurio was put away / the request changed after it was shown / the reply ended first / DeskPet closed". Cursor's own tool status is not trusted for this (a rejected tool can report "completed"). Saved transcripts keep only the generic "Command" step and its status. |
| While waiting | Status line "Needs you" with the `--dp-state` dot (no timer). The pet uses its existing `waiting` clip. The silence is not reported as a stall. |
| Quick Bubble (Q1) | First row: "**Needs you** · Run `npm test`? · **Review**". Review opens the panel; the bubble cannot answer. |
| Desktop (D1 + D2) | With the panel and the Quick Bubble closed and desktop previews on: a bubble "**Needs you** · Run `npm test`? / Open to answer ›" that opens the panel. Whatever the previews setting: the head badge reads "!" in `--dp-state` while a command waits, and his accessible name says so. Neither answers anything. |
| Tray | Tooltip "DeskPet: needs you", and a **Review Request** item that opens the panel. The tray icon itself does not change. |
| Saved conversation on screen | A "**Needs you** · Cursor is waiting for an answer in your current chat · **Review**" strip; cards only ever show in the live conversation. |
| Put away | Hiding Dinosaurio denies every waiting request, and a request that arrives while he is hidden is denied at once. |


### 6.6 Context menu

Opens above the chip. Rows: **General** ("No project. Good for quick questions."), a divider, recent project folders (name plus path, "used 2 h ago"), then **Open a folder…**. A footer line: "Dinosaurio works inside the folder you pick. Cursor can still read some files outside it."

Choosing a different context:

- Before the first message: changes the context (existing `pickDirectory` / `useGeneralChat`).
- After the conversation has a session: starts a new conversation in that context, because a session's context is fixed. The previous conversation keeps its session and keeps running (6.15), and stays in local history. Like **New conversation**, it works during a reply, a queued message or session setup, and asks nothing.

### 6.7 History (Ctrl+K in the panel; Ctrl+Alt+Shift+H globally)

A palette over the panel's message area, below the header: a search field, filter chips (All, then one per project, then General), a **New conversation** row, then conversations grouped by day (Today, Yesterday, Earlier). Each row shows the portrait he ended that conversation with, the title (first message, trimmed to 44 characters), and "{context} · {n} messages". Up and Down move, Enter opens, Esc closes. The History button in the header shows as pressed while it is open. While a live conversation other than the one on screen exists, an **Active now** group sits at the top (6.15). With several agents, history also lists every conversation's agent (13.4).

What the app builds: the search matches every word against the title and the context's name, ignoring case and accents. It reads only History's index, never a transcript, so it stays quick as History grows. A chip whose conversations are gone falls back to All. The **New conversation** row names the context the draft starts in and stays whatever the search; when nothing else matches, the list says "No conversations match." The keyboard stays in the search field: Up and Down move a highlight (the field's `aria-activedescendant`) that stops at both ends, and a new search or chip puts it back on the first row. The **Esc** key cap at the field's end is a button that closes History too. Rows keep **Mark as read**, **Rename** and **Remove** under their text. Every row shows the row face (7.3): a live conversation's follows its state, a saved one is neutral, since History does not keep how a conversation ended. A footer names the keys: "↑↓ move · ↵ open · Esc close".

Local DeskPet history is persisted. Opening an old conversation shows those locally stored messages. That is not by itself provider session restoration: **Continue in Cursor** calls `session/load` only when the agent advertises `loadSession` and the saved conversation has a provider session id and usable folder. Otherwise the conversation stays read-only with a clear note. Never say a conversation is saved or resumable in Cursor unless that capability exists. Provider `session/list` is not a second History.

### 6.8 Disconnected banner

A full-width strip under the header: plug icon, "Cursor stopped unexpectedly. DeskPet kept this conversation locally. Reconnect starts a new Cursor session.", and a **Reconnect** button. Day: `--dp-warn-text` background with `--dp-bg` text. Night: `--dp-warn-bg` background, `--dp-warn-text` text, `--dp-warn-line` bottom border. Name the layer that actually exists: the conversation stays readable in memory, DeskPet keeps a local transcript, and a dead ACP process is not Continuity — **Continue in Cursor** / reconnect starts a new provider session rather than pretending the old one is still live. Never say the conversation is saved or resumable in a way that implies Cursor will continue it without a successful `session/load`.

### 6.9 First run

Instant chat. There is no mandatory setup wizard. The user opens Dinosaurio and types immediately. The composer and hint line stay visible.

CLI and login problems are contextual notes, never a gate:

- **Cursor CLI missing:** a note under the header: "Cursor CLI was not found on this computer. Install the Cursor CLI, then try again." plus **Open Cursor's install guide** (opens `https://cursor.com/docs/cli/installation` through the main process) and **Check again** (`refreshStatus`).
- **Not signed in:** a note: "Not signed in to Cursor. In a terminal run `agent login`, then try again." with **Copy** and **Check again**.
- Both notes can add: "Your Cursor login stays with Cursor. DeskPet never reads or stores it."
- Sending while CLI or auth fails keeps the draft in the composer, shows the error, and starts no session (existing `restoreDraft`).
- When both checks pass, no first-run UI: empty conversation and composer as usual.

*Implementation.* The notes are built as specified, with these exact choices. A note appears only after a first message or **Check again** found the problem, never on a plain panel open, and gives way to a starting conversation. Its title and body are: "Cursor CLI not found" / "Dinosaurio talks to Cursor through its command-line tool, agent. Install it, then check again."; "Sign in to Cursor" / "Run agent login in a terminal, then check again."; and "Couldn't connect to Cursor" / "Cursor didn't answer, or stopped before it was ready." (a failed handshake is a connection problem, not a sign-in problem). It uses `--dp-warn-*` tokens with a 1px border, link-sized buttons and no icon, and header statuses **Cursor not found**, **Authentication required**, **Connection failed** use the danger dot. Error text from Cursor, the launcher or the OS never reaches the renderer: each failure shows a fixed DeskPet message, and known ACP stop reasons (`max_tokens`, `max_turn_requests`, `refusal`) get a plain explanation. The optional help is one card in the empty chat with a **Got it** button; it says reads can run without asking and that command and file-change requests are declined for now. It never says Dinosaurio asks first. *(Since interactive approval was built, it says "When it asks to run a command, you can allow it once or deny it in the panel. Requests to change files are declined." It still promises nothing about requests Cursor does not send.)* A failed first send puts the text back, keeps anything typed meanwhile after it, and refocuses the box.

On the desktop, first launch may show the hello bubble: "Hi, I'm Dinosaurio. Click me to talk." Clicking it opens the Quick Bubble.

### 6.10 Quick Bubble

What clicking Dinosaurio opens.

- **Empty:** one line, "Ask Dinosaurio…", the context chip, and a 28 px send button. Focused on open.
- **Asked:** your question in subtle text, the current step (spinner or paw, plain text), the reply as it streams (clipped to about 7 lines), then **Open in panel** on the left and a hint on the right ("Esc stops" while streaming, "Type to reply" after). The input stays below for a follow-up.
- **Grows into the panel:** when the reply has a code block or is longer than about 260 characters, the link reads **Continue in panel**. Clicking it, or clicking Dinosaurio again, hides the bubble and opens the panel on the same conversation. Code shows as "[code]" in the bubble.
- **Permission:** the card's compact form (command, Allow once, Deny) appears inside the bubble with "Waiting for you".
- The context chip in the bubble opens the panel with the context menu open.
- Esc closes the bubble. **It never stops a running reply.** Clicking the desktop outside Dinosaurio and the Quick Bubble closes it the same way, and so does the pet window losing focus. Stopping is a separate, explicit **Stop** button. *(Amended when the Quick Bubble was built: the first revision said Esc stops a streaming reply. Dismissing must never cancel work, so the hint while streaming reads "Esc hides · Stop cancels".)*

This needs new pet-window bridge calls (send, cancel, answer permission, open panel). They go through the same validation as the panel's IPC, and the pet window's preload exposes only those calls.

#### Built: Quick Bubble

- **Same conversation.** The bubble reads the controller's snapshot and sends through the same `sendPrompt`, queue and cancel as the panel. There is no second session or message list. Opening the bubble starts nothing: no `agent acp`, no session, no message. The first send creates the session exactly as the panel's first send does.
- **Open state.** `quickBubbleOpen` is controller UI state like `panelOpen`. The bubble and panel are never open together: opening the panel closes the bubble, and the bubble cannot open over the panel or while Dinosaurio is put away. Opening it clears the reply preview and holds the preview back, because the bubble already shows the reply.
- **What it shows.** The latest message you sent and everything after it (a streaming or finished reply, queued follow-ups, "Not sent"), as plain text: code becomes "[code]", nothing is rendered as markup. A real activity line (spinner plus the controller's own `activity`, or "Thinking…") while working. Real errors, and the compact Cursor-not-found / sign-in notice with **Open in panel**. A failure the notice already explains shows once, as the notice. No timers, no invented progress.
- **Composer.** Enter sends (or queues while working), Shift+Enter is a new line, IME composition never submits. The send button reads Send or Queue as in the panel. The draft is kept when the bubble closes and reopens, and a send that never reached Cursor puts the text back without dropping anything typed since. A second Enter in the same tick cannot send twice.
- **Panel link.** **Open in panel** (**Continue in panel** when the reply is over about 260 characters, has code or a table, or has more than four steps) and a second click on Dinosaurio open the panel on the same conversation.
- **Where it goes.** Width 340 DIP, height up to 260 DIP. The pointer centres horizontally on `CAT_BODY`. Above and below it clears the whole frame, including the jump and tall props, even when the clip changes. It centers on his body and slides sideways to stay 4 DIP inside the work area, and the pointer slides with it. It sits above him and flips below when the full-height bubble does not fit above; the choice uses the maximum height, so a growing reply never makes it jump. Everything is in DIP using each display's work area, so monitor origin, taskbar edge and DPI scale are handled by Electron's own numbers. The window is sized for the tallest bubble and never resizes while a reply streams, so the cat does not move and streaming does not cause window churn. *(The window no longer resizes when a bubble opens or closes either; see "Pet window geometry" below.)*
- **Click-through.** The stage stays click-through. Only the bubble's element and the cat's opaque pixels turn passthrough off, and it turns back on when the bubble closes.
- **Dismissal.** Esc (not during IME composition), a press outside the bubble and cat, and the window losing focus (a click on another app, since the rest of the window is click-through) all just hide the bubble. A blur in the first 150 ms (the focus handoff) is not dropped: it is re-checked when the grace ends, and the bubble hides only if the window is still unfocused then.

#### Pet window geometry

Opening the bubble used to grow the transparent pet window (about 224×125 to 428×400 DIP) and move its origin about 102 DIP left and 275 up. Windows briefly presented the previous frame at the new origin, so Dinosaurio flashed up and to the left for a frame or two, and on closing he vanished for a frame. A renderer fix cannot help, because the stale frame is shown before the renderer runs. The window now has **one fixed layout** for every bubble state:

- It always reserves room for the tallest Quick Bubble above him **and** below him (with its shadow), which also covers the reply preview: 709 DIP tall, his frame 291 DIP from the top (`PET_CAT_TOP`), centered horizontally. Width covers both bubbles' sideways shift, 412 DIP away from screen edges.
- Opening or closing the Quick Bubble or the reply preview, and switching to or from the panel, only changes what the page draws. No `setBounds`, no move, no resize. A summon that finds the window already in place makes no native call either.
- The page pins the cat with constants (`top: PET_CAT_TOP`, centered) and places both bubbles from his frame, so he is right from the first frame whatever order the layout and snapshot arrive in.
- The window still moves with him when he is dragged or a display changes, and its width changes only near a work-area edge, during a drag.
- The extra area is transparent and click-through exactly like the rest of the window. It can hang past a screen edge or over a neighbouring monitor, as the open bubble's window already did.

Verification: unit tests prove the bounds are identical in every bubble state at 245 spots on five monitor layouts (origins, side taskbar, 125% and 200%), and that no bubble transition, shortcut open or click open calls `setBounds`. A frame-by-frame recording (`scripts/check-pet-frames.mjs`) of the old build under a virtual X display found single-frame jumps of exactly −275 DIP and missing-cat frames; the new build had none at either placement.

Not built with the Quick Bubble, on purpose: the permission card, notifications and "Needs you", docking, final character art, concurrent sessions. The context chip is a label, not a button: the design's "opens the panel with the context menu open" needs panel-side intent plumbing and is left out rather than faked. Moving a bubble draft into the panel's composer and the pose change to "look" while the bubble is open (7.2) are also deferred.

#### Built: global shortcut

- **Ctrl+Alt+Shift+B** (`DESKPET_QUICK_BUBBLE_SHORTCUT`, or `off`) toggles the Quick Bubble from any app. It is a separate action from the summon toggle (Ctrl+Alt+Shift+D) and the History shortcut (Ctrl+Alt+Shift+H), registered after them and never over the same chord. The tray's **Quick Chat** item does the opening half only and carries the shortcut hint; the tray tooltip names the active shortcuts.
- **Opening** summons Dinosaurio without activating him (hidden, minimized, covered or off screen all come back; a visible cat is never hidden), opens the bubble on the current conversation, then asks for focus: main focuses the pet window and sends the pet page a data-free focus request, which the page treats exactly like the click's request. The composer focuses as soon as it exists. Opening is UI only, as with a click.
- **Closing** (a second press) is the same as Esc: the bubble hides, focus is released only if the pet window has it (so no unrelated app is activated), and the turn, the queue and the bubble draft are untouched.
- **From the panel** it switches to the bubble on the same conversation: the bubble opens and takes focus before the panel hides. If the panel's composer holds unsent text, the panel stays instead, closes its overlays, puts the caret at the end of the text, and shows "Your unsent message is still here. Send or clear it to switch to the Quick Bubble." The panel tells main only *whether* it holds text, never the text. Hiding the panel would not delete the draft (the hidden window keeps it), but the person would lose sight of it. Drafts are not moved between the panel and the bubble; each keeps its own.
- **Presses** are handled one at a time. One press may wait behind the one running; more are dropped, and presses under 200 ms apart (a held chord) count once.

**Click sequence.** Clicking Dinosaurio again steps through: bubble, then panel, then closed. The first click opens the bubble, the second opens the panel on the same conversation, and the third closes the panel (the section 8 toggle). Closing the panel only hides it; it never stops a running reply. It uses a pet-window-only route that is the panel's own close with a fixed `{ open: false }` payload.

### 6.11 Desktop bubbles

One at a time, highest priority first:

| Bubble | When | Content | Click |
|---|---|---|---|
| Needs you | A command waits for approval, the panel and the Quick Bubble are closed, and desktop previews are on | "**Needs you** · Run `{command}`?" for the focused conversation's request, or "**Needs you** · in another conversation" with no command (6.15); then "Open to answer ›". No buttons | Opens the panel on the waiting request (6.5). It answers nothing |
| Problem | The focused conversation's turn ended disconnected or failed, the panel and the Quick Bubble are closed, desktop previews are on, and neither has shown that problem yet | Warning icon, "Cursor stopped." (failed: "The reply did not finish."), "DeskPet kept this conversation locally. Open it to see what happened.", "Open ›" | Opens the panel's chat on that conversation (a saved conversation shown there gives way). It starts nothing: the panel's next message is what starts a new Cursor session |
| Hello | First launch: the welcome help is still on, nothing has been said and History is empty, until the panel or the Quick Bubble has opened once; desktop previews on | "Hi, I'm Dinosaurio. Click me to talk." | Opens the Quick Bubble, as a click on him does |
| Reply ready | A reply finished while the panel is closed (existing preview) | The first line of the reply (code removed), "Click to read" | Opens the panel |

No desktop bubble answers a request or starts Cursor. The page picks the one to show from the snapshot (`src/renderer/desktop-bubble.mjs`); what it remembers (a problem the panel already showed, hello's turn) lives in the pet page only. A problem counts as shown once the Quick Bubble or the panel's chat showed its conversation: a panel showing another, saved conversation does not count, but the pet page cannot see History or Settings, so an open panel on that conversation counts even under them. That memory resets when DeskPet restarts. Every desktop bubble wears the Quick Bubble's shell: 340 wide, its pointer on his body and the same placement above or below him (`speechBubbleLayout`), at most 120 tall. Hello, Needs you and the reply carry the bubble face (7.3): neutral, surprised and happy; the problem bubble uses the warning colours instead. The Needs you bubble has no Esc or close of its own: it goes when the panel or the Quick Bubble opens, desktop previews are turned off, or no request waits. Desktop previews keep their existing off switch.

A Reply ready preview is a notification: it expires on its own, and clicking it opens the panel. Neither its expiry nor turning previews off says anything about whether the reply was read; that is the unread state in 6.14.

### 6.12 Docked panel

The Dock button pins the panel to the screen edge nearest the cat, full work-area height, 420 wide, no radius on the screen side and no tail. The cat moves to sit on the panel's inner bottom corner and returns to his remembered spot on undock. Dragging the cat while docked does nothing. The tray menu has **Dock panel to screen edge** and **Undock panel**.

*Implementation.* Dock is the header's pin button (pressed while docked) and the tray item. Docking opens the panel if it was closed and shows Dinosaurio if he was hidden; it never happens by itself and is not restored on the next start. The panel takes the edge nearest his body; on a work area too narrow for both, the panel gives up width so he stays inside it. He stands on the work area's bottom, 4 px outside the panel's inner edge, so neither window covers the other. His docked spot is never saved: undocking, closing the panel, hiding him, resetting his position, a display change and quitting all leave or put him back on the spot he had before (`src/desktop/pet-dock.mjs`). Closing the docked panel only puts him back for now: the panel opens docked again until the person undocks it (Dock button, or the tray, which offers **Undock panel** while it is closed too) or quits DeskPet. That choice is held in memory only. The docked panel has no tail, no padding, and no border or radius on the screen side.

### 6.13 Tray

While a reply is unread, the menu starts with **Read New Reply** and **Mark All Replies as Read** (6.14). Menu: **Hide Dinosaurio** / **Show Dinosaurio**, **New conversation**, **Dock panel to screen edge** / **Undock panel**, a divider, **Settings…** (opens the panel on Settings, 6.16), a divider, **Quit DeskPet**. The panel no longer has a Quit button. The tray icon uses the surprised face while a permission waits.

### 6.14 Unread replies

A finished reply the person has not seen stays **unread** until they really see it or say it is read. This is separate from the Reply ready preview, which expires on its own.

**What becomes unread.** Only an assistant reply that reaches `complete` with something to read (text or steps). A streaming reply never counts, so partial text cannot be marked read or unread. A cancelled, failed or interrupted reply is not an unread response: the person stopped it, or the panel and Dinosaurio already show the error. Each conversation keeps its own unread replies, so several queued turns can leave several unread replies. Repeated events or snapshots add nothing twice.

**What reads it.** Exactly one of:

- The **panel** shows the conversation, the panel window is visible, not minimized and focused, History or Settings is not covering the conversation, and the reply's **end** is inside the message list. Following the bottom puts a new reply's end there; scrolling up to older messages does not read a reply below.
- The **Quick Bubble** is open on a focused pet window, the reply is short and plain enough that the bubble shows it whole (no **Continue in panel**, and no tool steps, which the bubble does not draw), and its end is inside the bubble's thread.
- The person chooses **Mark as read** (panel line or a History row), **Mark all as read** (panel line), or **Mark All Replies as Read** (tray).

The page measures what is on screen and reports reply ids; the main process accepts the report only while it sees that window visible and focused itself, and the controller only for the conversation that surface shows right now. So none of these read anything: the panel open behind another app, a panel or bubble opened in the background, the reply finishing while another app has focus, a Reply ready preview showing or expiring, desktop previews being off, choosing a different conversation in History, opening a conversation (from History, the panel line, the bubble or the tray) before its reply is on screen, or a late report after switching.

**Where it shows.**

| Surface | Shows | Route |
|---|---|---|
| Desktop | A notification badge with the number of unread replies across every conversation, "9+" above nine, on the pet's head (approved design E). No conversation names. 18 DIP tall, `--dp-danger` fill, `--dp-surface` text and 2 px ring; forced colors use `Highlight`/`HighlightText`. **Pet-agnostic:** its place comes from each drawn frame's own pixels: at the height of the top-right corner of the figure's upper part, 6 DIP clear of the outline on the rows the badge covers (`src/pet/badge-anchor.mjs`; approved separation), computed at runtime from whatever sprites are loaded and cached per frame. New art or another pet needs no constant, table or build step; tests check the rule on synthetic shapes and on every frame of the installed pet. It moves only when the pet's frame changes, and holds still with reduced motion. It is drawn over the window, never into the sprite, and takes no clicks, so dragging, the hit test and click-through are unchanged. It appears 450 ms after a reply becomes unread (a reply read at once in the focused panel never flashes it), with no fade. It steps aside while the Quick Bubble is open, which sits where it would be and already shows the waiting reply. The pet's accessible name adds "{n} replies are waiting to be read." | Click him: the Quick Bubble shows the active conversation's reply, or a banner for other conversations |
| Quick Bubble | A banner as the bubble's first row, before the reply: "**New reply** · {title}" or "**New replies** · {n} other conversations", with **Open** | Opens the panel on the newest of them |
| Panel | Under the header, for conversations other than the one on screen: "New reply in "{title}"" with **Open** and **Mark as read**, or "New replies in {n} conversations" with **Show** (History) and **Mark all as read**. It sits in a polite live region. For the conversation on screen, **New reply below** when an unread reply ends under the visible list; it scrolls there. | |
| History | A dot and the word **New reply** on the row, and **Mark as read** in its actions | **Open** shows it |
| Tray | Tooltip starts "new reply to read"; menu adds **Read New Reply** and **Mark All Replies as Read** while anything is unread | Works while Dinosaurio is hidden |

Only the desktop badge shows a count; it never names a conversation. Forced colors draw the dots in `Highlight` with a `CanvasText` outline.

**Kept locally.** Unread reply ids are stored with each conversation in DeskPet's local history (`docs/design.md`, "Conversation storage") and survive restarts, History navigation and closing the panel. Reading them never starts Cursor and never implies the Cursor session continues.

**Not here.** An unread reply above the visible part of the list (several unread replies in one long conversation) has no "above" pointer; History's **Mark as read** covers it.

### 6.15 Two conversations at once (Cursor)

Up to two Cursor sessions can be live at once (`MAX_LIVE_SESSIONS`). The panel and the Quick Bubble show one of them, the focused one. Showing another conversation is presentation only: it never stops, answers, queues or ends anything. Each conversation keeps its own unsent text, in the panel and in the Quick Bubble. **New conversation** and a context change only move focus to a draft, so they work during a reply from History, the context menu and the composer's own **New chat**, with no confirmation. Screen 27 shows Active now with both sessions live. It draws them inside 6.7's History palette, as the app does, with the same group, rows and chip.

**Active now.** A group at the top of History, above the saved list. It appears once a live conversation is not the one on screen; with only the shown one live, History is unchanged and the live conversation keeps its ordinary row. While the group shows, the list below it is headed **Other conversations** and leaves out every conversation listed in Active now ("No other conversations." when that is all of them). A conversation in Active now therefore offers no Rename or Mark as read until it is no longer live and its ordinary row returns.

- **Heading:** "Active now" as a group label, then the capacity chip "{used}/{limit} running" (`--dp-text` on `--dp-chip`, 1 px `--dp-line` border, `--dp-state` border when full). Its accessible name is "{used} of {limit} Cursor sessions running"; when full, its tooltip adds "End one to start another conversation."
- **Row:** History's row card (`--dp-surface`, `--dp-line` border). The title, with the unread dot when a reply is unread. Under it: the status dot and word (`--dp-text`, 600), the project chip ("Project: {folder}", or the General chat label), "{n} queued" while messages wait, **New reply** while that conversation has an unread reply (whatever its status), and **On screen** on the conversation the panel shows, whose card also takes the `--dp-state` selected border.
- **Open:** clicking a row shows that conversation and closes History.
- **End session…** (`button.small.quiet`, `--dp-text-subtle`) on rows that hold a Cursor session: Working, Needs you, Completed, Ready, Failed. There is no Stop in History; a reply is stopped in its own composer.

| Status | Dot | Meaning |
|---|---|---|
| Starting / Restoring | `--dp-state` | The session is being created, or **Continue in Cursor** is loading it |
| Working | `--dp-fur` | A reply is running (a stall included) |
| Needs you | `--dp-state` | Cursor is waiting for an approval in that conversation: a command waits for **Allow once** or **Deny** (6.5). It wins over Working |
| Completed | `--dp-ok` | The turn finished and a reply is unread (**New reply**). Nothing waits; it only needs reading |
| Ready | `--dp-ok` | Idle, nothing unread, and the last turn did not fail |
| Failed | `--dp-danger` | Idle after a failed turn; the session is still open |
| Couldn't start | `--dp-danger` | Its first start failed (below) |
| Disconnected | `--dp-danger` | Its `agent acp` exited |
| Ending | `--dp-text-subtle` | End session is stopping it |

The statuses are `live-status.mjs`'s; their words and tones are `active-now.mjs`'s, and the tones are the header's (6.1), with no halo. An unknown status reads "Active" with the ready dot.

**Needs you** and **New reply** are different things. Needs you means Cursor is blocked on an approval that waits for an answer on that conversation's card (6.5); only it raises the Needs you strip, banner and desktop bubble below and the "!" head badge. New reply means a finished reply has not been read; opening the conversation is enough, and it uses 6.14's unread banners and count badge, never Needs you.

**End session.** From the header's **Conversation actions** menu (6.1) for the conversation on screen, or focus-first from an Active now row: **End session…** on a row shows that conversation, then the confirmation opens under the composer once the panel shows it with its live session. Both open the same confirmation, which names the conversation from main's snapshot:

| Shown conversation | Text | Buttons |
|---|---|---|
| Idle | "End the Cursor session for {title} · {folder}? Local History is kept." | **End session** (outlined, `--dp-danger` on `--dp-surface`), **Keep** |
| A reply running, a request waiting, or still starting | "{title} · {folder} is working. Stop the reply and end this Cursor session? Local History is kept." | **Stop and end**, **Keep** |

Keyboard focus goes to **Keep**, never to the ending button. The confirmation is bound to that conversation, its runtime instance (`activeSessionId`) and whether it was running; it closes itself, sending nothing, when any of them changes. **Keep** and Esc close it and end nothing; Esc also returns focus to the composer. Main accepts the end only for the conversation the panel shows, with the same runtime instance, and only stops a reply the person confirmed stopping; anything else is refused with one generic message.

**Needs you in another conversation.** A command waiting in a live conversation that is not on screen is named, never shown: its command stays in its own conversation, and none of these can answer it.

| Surface | Shows | Action |
|---|---|---|
| Panel | A strip under the header: terminal icon (`--dp-state`), "**Needs you** · Cursor is waiting for an answer in {folder}", and **Review** (accessible name "Review “{title}”"). `--dp-text` on `--dp-surface-2`, in a polite live region. While a saved conversation is on screen and the focused one waits, it reads "… in your current chat". | Shows that conversation, where its card is |
| Quick Bubble | First row, when the focused conversation has no request of its own: "**Needs you** · in another conversation" and **Review** (`--dp-state`). When it has one, its own banner (6.5) adds "(+{n} more)", counting its other requests and those elsewhere. | Opens the panel on the waiting request |
| Desktop | With the panel and the Quick Bubble closed and desktop previews on (6.5): "**Needs you** · in another conversation" / "Open to answer ›". The "!" head badge covers every conversation. | Opens the panel on the waiting request |

**Couldn't start.** A start that fails before its session exists releases its process, its slot and its folder. The conversation, the draft included, stays in Active now as **Couldn't start** until a retry gets a session: it holds nothing (the capacity chip does not count it), has no End session, and opening it shows it in the folder it was started in, so the unsent text can be sent again. While it is on screen, a note under the header (below) says so and offers **Dismiss**, which removes it from Active now with its unsent text, without retrying. Until then the text stays recoverable: opening the row brings it back to the composer.

**Refused starts.** A start over the limit, or in a folder another live conversation holds, is refused before anything runs, and the text stays in the composer. At the limit the panel shows the at-capacity note (below) instead of an error line; elsewhere the refusal reads "2 of 2 Cursor sessions are running. End one in History (Active now) to start another." For a held folder it names the conversation that holds it. Nothing is ended or stopped to make room.

**Continue in Cursor while another conversation runs.** **Continue in Cursor** on a saved conversation stays enabled while the focused conversation replies, waits or starts; only the restore already in flight disables it. The restore runs beside the others and never stops, cancels or replaces one. Over the limit, or into a folder another live conversation holds, it is refused before anything runs; the saved conversation stays read-only and the refusal stays as its note: "2 of 2 Cursor sessions are running. End one in History (Active now) to continue this conversation.", or "“{title}” already has a Cursor session in {folder}. End it in History (Active now) to continue this conversation." **Try again** restores it once there is room.

**Notes under the header.** Each is one line in 6.14's strip (`--dp-text` on `--dp-surface-2`, an icon, the text, then `button.small` actions), and each is a different fact, so none repeats another. From top to bottom:

| Line | When | Text | Actions |
|---|---|---|---|
| At capacity | The conversation on screen is a draft whose start was just refused because every session is running, and they all still are | History icon (`--dp-state`), "{used} of {limit} Cursor sessions are running. End one in History to start this conversation." The numbers are the snapshot's. It wraps rather than truncates | **Show** (accessible name "Show Active now in History") opens History, where Active now lists them |
| Couldn't start | The conversation on screen is a Couldn't start one | Warning icon (`--dp-danger`), "**Couldn't start** · Send again to retry, or dismiss it and its unsent text." | **Dismiss** (`button.small.quiet`, accessible name "Dismiss “{title}” and its unsent text") |
| Needs you | A request waits in another conversation (above) | as above | **Review** |
| Attention | Other conversations are Failed, Disconnected or Couldn't start | Warning icon (`--dp-danger`). One: "**{status}** · {title} · {folder}". Several: "**{n} conversations** need attention" | One: **Open** (accessible name "Open “{title}”") shows it. Several: **Show** opens History |
| Unread | Replies unread elsewhere (6.14) | as 6.14 | as 6.14 |

The two lines about the conversation on screen come first; the three about other conversations follow, most urgent first. A conversation that needs an answer is only in the Needs you line, and a completed reply only in the unread line; the attention line counts only problems. The at-capacity and attention lines each sit in a polite live region (`role="status"`, `aria-live="polite"`), always mounted, so a new one is announced once.

- **The at-capacity note goes away** when a session slot frees (it does not come back if they fill again), when the person sends again from that draft (the new attempt decides), or while another conversation, or a saved one, is on screen. Returning to the draft while every slot is still taken shows it again. The error line under the composer does not repeat the refusal beside it.
- **The attention line** names a conversation only by its title and folder: its transcript, prompt and commands stay in it. The focused conversation counts only while a saved conversation covers it. A problem the open panel has already shown, on the conversation itself and not under History or Settings, is not announced again when the person moves on, until that conversation's status changes.
- **None of these ends, stops or cancels anything.** Open and Show only show a conversation or History. **Dismiss** acts only on the Couldn't start conversation on screen, which holds no session, process or folder; main refuses it for any other conversation, while a retry is starting it, and once it has a session. Nothing else is touched.

**Not built yet:** agent marks and names (section 13).


### 6.16 Settings preferences

Settings & diagnostics opens over the conversation from the header or the tray's **Settings…**, and **Back to chat** (or Esc) returns to it with the draft untouched. Its first groups are the person's preferences; every control there works, applies at once in both windows, and is saved.

| Preference | Choices | Default |
|---|---|---|
| Theme | System, Day, Night (radio buttons) | System |
| Show temporary reply previews | On or off | On |
| Each preview stays for | 5, 8 or 15 seconds; disabled while previews are off | 8 seconds |
| Let Dinosaurio take short walks | On or off (7.2, walking) | On |

- Saved in `settings.json` under `userData` by the main process only, versioned, validated as a whole, written to a temporary file and renamed into place. It holds no credential, path or message.
- A saved file DeskPet cannot read (damaged, from a newer version) is kept as it is and never overwritten. The defaults apply, and a notice says changes last until DeskPet closes. A change that cannot be written also applies for this run and says so.
- A preview going away, or previews being off, never marks a reply read (6.14).

**Keyboard shortcuts.** One row for each global shortcut (Show or hide Dinosaurio, Open History, Quick Bubble) with the chord that is really active and a state line: Active, Active (default), Off, Not active (another app or DeskPet shortcut uses it), or set by an environment variable. Its buttons are **Change**, **Turn off** and **Reset**; panel-only keys such as Ctrl+K are not listed.

- **Change** records the next key press. Every global shortcut is held off while recording, so the chord reaches the panel and never runs; Esc or leaving the recorder cancels, and they come back on their own after 30 seconds, which also closes the recorder. The page sends the physical key and modifiers only; main builds and checks the chord.
- A chord needs Ctrl or Alt (Cmd or Option on macOS) with a letter, digit or F1–F24; the Windows key is not offered. Everyday chords (Ctrl+A, C, S, V, X, Y, Z and Alt+F4 on Windows) and a chord another DeskPet shortcut uses are refused before anything registers.
- The new chord registers before the old one is let go. If Windows or another app owns it, the change is refused with a notice and the old chord keeps working. Nothing is registered twice or left behind.
- Precedence is environment variable, then saved setting, then default. A shortcut set by `DESKPET_*_SHORTCUT` shows as not editable. Saved chords use the neutral `CommandOrControl` modifier and the reserved list is per platform, so macOS needs its list, not a new format.
- The tray stays the way back if the summon shortcut is off or fails, and its hints and tooltip follow each change.

## 7. Dinosaurio in the interface

### 7.1 Approved art

The source files live in `docs/design/dinosaurio/`. Every frame and face in the manifest is approved. The app ships the approved entries its catalog plays: 283 of the frames, the six shared faces and ten row portraits. The other frames stay as sources.

- `frames/`: 354 approved frames at 2× (416×218). The original 56 body poses include idle 1–6, meow 1 (idle 1 with his mouth open), blink 1 (look 1 with his eyes closed), look 1–4, work 1–4 at the laptop, error 1–4 (worried, looking up, confused, crouched), walk, run, groom, stretch, lie down, sleep, play with the yarn, eat and drink, and jump, 4 each. There are 25 original scene drawings and 79 additional drawings for the movement and scenes below.
- `portraits/`: six close-up faces, neutral, curious, happy, grumpy, surprised and sleepy, at every size in 7.3, 1× and @2x. Each live status (starting, restoring, working, needs you, completed, ready, failed, start failed, disconnected, ending) has its own row portrait at both densities; the working one shows his head above the laptop.
- `manifest.json`: for every frame and face, where it comes from (`prototype`, `summary` or `edited`), whether its irises were recoloured, and its approval (`proposed` until the owner approves it, then `approved`).

Where the pixels come from:

- **Prototype (15 frames and six shared faces):** the third-revision sheet, cut for the prototype: idle 1–6, look 1, 2 and 4, work 1–4, error 1 and 3.
- **Summary (39 frames):** `docs/design/dinosaurio-frames.png`, a 256-colour picture of the same sheet on a cream background, is the only copy left. Each frame is cut from it and the cream is un-mixed from the edge pixels. The 256 colours turned the original iris colours brown, so the irises of the 24 frames with open eyes are recoloured with the prototype frames' original iris palette, matched by brightness. Pupils, highlights and outlines keep their pixels. Their whiskers are thinner than the prototype's, broken where the cream swallowed the lightest pixels.
- **Edited (meow 1, blink 1):** meow 1 is idle 1 with the open mouth of the surprised face, scaled into his muzzle and blended at its edges. Blink 1 is look 1 with each eye covered by the fur just above and below it and a lid line drawn across. Nothing else of either pose changes.
- **Original scenes (edited):** 25 frames put a drawn prop with an approved pose, so a state says what is happening: a cushion (rest 1–2), a signal filling up (connect 1–3), a speech bubble with "!" (needs 1–2) or a check mark with twinkles (done 1–3), an hourglass he plays with out of boredom (stalled 1–4), a cable pulled out of a power strip, sparking (unplugged 1–2), a warning sign that bobs (warning 1–2), and a cardboard box he dives into and peeks out of with a folder in his mouth (box 1–7). The props are flat pixel drawings in the art's own colours: cardboard browns, the collar's blues, and paper cream for bubbles (never white). The cat's pixels in a scene are the pose's own, with four exceptions: rest 2 is rest 1 with his eyes closed the way blink 1 is made, box 6 and 7 hide his body below the box's rim, box 6 draws his muzzle over the folder's edge so he holds it in his teeth, and stalled 2–4 are play 1–3 with the yarn removed.
- **Additional approved drawings (edited).** Walk 5 and 6 complete the opposite step. Sprint 1–12 include two airborne poses. Search 1–37 and cable 1–20 replace the original box and unplugged clips in the app. Archive 1–8 show the filing cabinet when a saved chat opens. The original sources remain in the art directory.
- **Scenes and activities (edited).** Drawn from the approved poses for the states in 7.2: nap 1–16, wash 1–8, yarn 1–16 with yarn-in 0–6 and yarn-out 0–3, meal 1–8, knead 1–4, yawn 1–4, bed 1–16, head 1–12 and aside 1 for the seated gestures, connecting 1–8, laptop 2–16, waiting 1–11, completed 1–12, hourglass 1–16, alert 1–11, hello 1–4, think 1–4, inspect 1–4, key 1–4, stop 1–4 and rug 1–12. Some numbers in a set are skipped.
- **Contour and fur detail.** The greeting is the contrast reference for the 2× drawings. The walk, run and seated gestures use a darker inner edge. Each sequence keeps a consistent treatment of the tabby markings. The original alpha channel, eye regions and ground contact stay intact. The 1× drawings come from these same sources.
- **Every frame:** fur pixels the original un-mixing left at alpha 240–254 are opaque, so he is not slightly see-through. The standing baseline is row 104 at 1× (208 at 2×). During a bound the paws leave the ground. Props can extend below his paws. The art tests record those heights per drawing. The 15 prototype frames keep the design's horizontal placement; the recovered sitting poses put their front paws where the prototype's do (x 96 at 1×, 192 at 2×); wide poses (walking, running, stretching, lying, sleeping, playing, eating, the laptop, jumping) centre on the frame. Specks away from the body are removed.

The renderer sets the iris palette to yellow on the desktop, portraits and tray. The underlying artwork retains its source colours. The permission clip uses the waiting and sitting drawings so only the live badge supplies the exclamation mark.

Identity: an adult golden/orange tabby, yellow eyes, a blue collar with the teal tag, feline proportions and no white fur (no fur pixel lighter than 230 on every channel; whiskers and eye highlights are light grey). Frames stay 208×109 at 1×, so the window, the hit test and click-through do not change.

**Rendering rule (decided):** the 1× frame is the 2× frame's 2×2 area average on premultiplied alpha. The app draws the 1× frame when `devicePixelRatio` is below 1.5 and the 2× frame otherwise, at the frame's size, with smoothing on. At 100 % and 200 % that shows the frame's exact pixels; at 125 %, 150 % and 175 % it scales smoothly. Nearest-neighbour at those scales doubles some pixels and not others, which makes whiskers and eyes jagged, and drawing only at whole scales would leave the cat smaller than his window.

### 7.2 States

| Agent state | Desktop pose | Header portrait | Tray |
|---|---|---|---|
| idle, panel or bubble open | look 1 (sitting, attentive) with small head turns and blink 1; every 8 to 20 seconds a small gesture: a glance aside (aside 1, look 4), a tilt (idle 3), eyes closed and content (idle 2) or a look up (idle 5), each reached through head turns, never the same twice running | neutral | neutral |
| idle, nothing open | nap 1–3, lying down at rest; after 45 to 120 seconds of rest, one rest behaviour: groom (wash), play with yarn (yarn), eat (meal), knead, yawn, stretch (bed), or a nap (nap 1–12, 6 to 12 breaths of sleep, then nap 13–16 to wake with an occasional stretch), never the same twice running | neutral | neutral |
| idle, out for a walk | walk 1, 2, 3, 5, 6, 4 or sprint 1–12, mirrored for travel to the left | neutral | neutral |
| reading saved History while otherwise attentive | archive 1–8 once, then he watches the panel | neutral | neutral |
| connecting (a session starting) | connecting 1 to 8: his head goes from one side to the other while the signal fills | curious | neutral |
| folder change | he jumps into the box once, searches for a folder and surfaces with it, repeating the search while the picker is open | curious | neutral |
| working | he opens the laptop once, then types (laptop 2 to 16); after a successful turn he closes it before celebrating | curious | neutral |
| awaiting approval | a silent meow (waiting 1 to 11) once, then look 1 with head turns and blink 1. Only the live badge shows "!" | surprised | surprised |
| completed | completed 1 to 12 once (a check bubble and sparkles), then the open history, attentive or resting pose | happy | neutral |
| stalled | hourglass 1 to 16: bored of waiting, he lies by an hourglass and bats it, then keeps playing with it | sleepy | neutral |
| disconnected | he breaks the cable while its plug stays in the power strip, then reacts to the broken ends | grumpy | neutral |
| error | alert 1 to 11, beside a warning sign that bobs | grumpy | neutral |

- Every state moves, even if only a little: a blink, a bob or a twinkle. No state is a still image.
- He meows (without sound) once when something needs you, not in a loop (section 9).
- The default idle never plays the rear view (idle 6) or turns him round: he rests lying down. Idle pacing is drawn at random within these ranges each time (`IdlePacing` in `src/pet/catalog.mjs`), so nothing repeats on a beat, and any state change interrupts it at once.
- Connecting, folder change, disconnected and error play only on the real event, never as fake progress, and they are short so they do not look like working.
- **Walking.** Every 3 to 8 minutes, while he is only resting (no agent state, nothing open beside him, not docked or hidden), he walks 80 to 240 DIP left or right at his own height, at about 32 DIP per second. On trips of at least 160 DIP he has a 20% chance of running at about 121 DIP per second (`WalkPacing` in `src/desktop/pet-walk.mjs`). His body stays inside the work area and he turns toward the side with room. Any agent event, a click, a bubble, the panel, a drag or hiding him ends the walk at once, where he stands. Where he stops is remembered as a drag is. He does not walk when **Let Dinosaurio take short walks** is off (6.16) or when Windows' animations are off.
- **One-shot scenes on real events** (`src/renderer/desktop-cue.mjs`): a wave for a new, empty chat (hello), thinking before he types (think), a Cursor check (inspect), a sign-in notice (key), a missing Cursor CLI notice (rug), and a confirmed cancel (stop). Requests, errors and disconnects interrupt them.
- Kept as sources and not played: box, connect, done, eat, error, groom, idle 1, 4 and 6, jump, lie, look 2 and 3, meow, needs, play, rest, run, sleep, stalled, stretch, unplugged, warning and work.
- No LLM calls drive any of this. Every pose and face follows a normalized session event.

### 7.3 Portraits

The six shared faces and the working row portrait in `portraits/` are displayed at their intended sizes. In Active now, only the working row shows his head behind the laptop. They share one crop box, so his head does not jump when the face changes. Blink and wink are on the design's sheet but are not used and not in the approved art.

| Use | Size (1×) | Also |
|---|---|---|
| Header portrait, fills the tile | 58×52 | @2x |
| History rows | 30×27 | @2x |
| Desktop and Quick Bubble faces | 26×23 | @2x |
| Tray icon | 24×22, from a tighter head crop | @2x; 16, 20 and 32 are made from the @2x tray face at build time (Lanczos on premultiplied alpha, centred on a square) and given to `nativeImage` as representations |

## 8. Interaction

### Clicking Dinosaurio

| Current state | Click does |
|---|---|
| A permission waits | Opens the panel on the card |
| Hello bubble | Opens the Quick Bubble |
| Any other bubble is showing | Hides it and opens the panel |
| Panel open | Closes the panel |
| Otherwise | Opens the Quick Bubble |

Dragging still wins after 5 px (existing). Keyboard: Dinosaurio's hit area is focusable with Enter or Space as click.

### Keys

| Key | Where | Does |
|---|---|---|
| Enter | composer, Quick Bubble | Send (or queue while working) |
| Shift+Enter | composer | New line |
| Esc | in order | Closes the tray menu, then an open overlay, then stops a running reply (denying a waiting permission), then closes the panel |
| Esc | Quick Bubble | Hides it. Never stops a running reply; **Stop** does |
| Ctrl+Alt+Shift+B | global (if not already reserved by another app) | Opens the Quick Bubble focused, summoning Dinosaurio if needed; pressed again, hides it like Esc. From the panel, switches to the bubble unless the panel holds unsent text. Change, turn off or reset in Settings (6.16), or with `DESKPET_QUICK_BUBBLE_SHORTCUT` |
| Esc | Needs you bubble | Hides it only |
| Ctrl+K | focused conversation panel | Opens the existing History view; never intercepts Ctrl+K in other applications |
| Ctrl+Alt+Shift+H | global (if not already reserved by another app) | Shows Dinosaurio and opens the panel directly in History, even when hidden; change, turn off or reset in Settings (6.16), or with `DESKPET_HISTORY_SHORTCUT` |
| Ctrl+Alt+Shift+D | global (if not already reserved by another app) | Shows Dinosaurio if he is hidden, minimized or off screen, and hides him if he is shown (a covered Dinosaurio counts as shown); change, turn off or reset in Settings (6.16), or with `DESKPET_SUMMON_SHORTCUT` |
| ↑ ↓ Enter | history | Move and open |
| Tab | panel | Header buttons → messages (Copy, folds, permission buttons) → context chip → text area → send |

## 9. Motion

| Moment | Motion | Reduced motion |
|---|---|---|
| Panel opens | 140 ms fade and 6 px rise | Appears |
| Panel closes | 100 ms fade | Disappears |
| Bubble appears | 120 ms fade | Appears |
| Streaming caret | 1 s step blink | Static block |
| Running step | 1 s spinner rotation | Static icon |
| Status timer | text updates once a second | Same |
| Dinosaurio | Animated clips | Each clip holds its chosen still drawing (the found folder, the broken cable, the retrieved card, the open laptop and the other scenes' outcomes), or its first frame. Walking and running are off. |
| Something needs you | Dinosaurio meows silently once (about 3 s), then listens | Shows the listening pose |
| Unread reply | The badge appears after 450 ms, no fade; it moves only with the pet's own frames | Same: the pet holds one frame, so the badge holds still |

No bouncing, pulsing badges or attention loops. The pet's frame changes are the only ambient motion.

## 10. Accessibility

- Text contrast is at least 4.5:1 everywhere (section 3).
- Focus ring: 2 px `--dp-state`, 2 px offset, on every interactive element.
- The status line is `aria-live="polite"`. Streaming text is announced once per completed paragraph, not per delta.
- State is always a word as well as a colour.
- The permission card is `role="group"` labelled by its question. Its buttons have plain labels.
- Hit targets are at least 28×28 (icon buttons 30, send 32).
- Windows high contrast (`forced-colors: active`): keep borders on the panel, cards, composer and buttons so shapes survive when colours are replaced.

## 11. Assets

- **Fonts:** Figtree (400, 500, 600, 700) and JetBrains Mono (400, 500) as `.woff2`, with their OFL licence files.
- **Icons:** the set in section 5, as inline SVG components.
- **Portraits:** the faces in `docs/design/dinosaurio/portraits/` (7.3), 1× and @2x.
- **Tray icon:** the neutral and surprised tray faces at 16, 20, 24 and 32 px (7.3), given to `nativeImage` as multiple representations so Windows picks a sharp one at every scale.
- **Dinosaurio frames:** `docs/design/dinosaurio/frames/` at 2×, with 1× made as in 7.1. `scripts/build-dinosaurio.mjs` copies the frames the catalog plays and the portraits into the app and writes their import tables (`docs/DINOSAURIO.md`).

## 12. Build stages

Each stage ships on its own and keeps the app working.

| # | Stage | Kind of change | Depends on |
|---|---|---|---|
| 1 | Tokens, bundled fonts, day/night via `prefers-color-scheme` | CSS and assets only | — |
| 2 | Panel shell: header with portrait and status line, tail, Dock/History/Close buttons, banner, Quit moved to the tray | Components; main sends the panel's side to the renderer for the tail (like `PetLayout`) | 1 |
| 3 | Replies: Markdown subset, code blocks with Copy, step trail per message that folds when done | Renderer; controller attaches tool events to the current assistant message | 2 |
| 4 | Composer: autosize, Enter to send, context chip and menu, queued message with Remove | Renderer; new queue-remove call in the controller and IPC | 2 |
| 5 | Optional first-run help and connection diagnostics: contextual CLI/auth notes, hello bubble, composer always usable | Renderer; external link via the main process | 2 |
| 6 | Quick Bubble and desktop bubbles in the pet window | New interaction logic; geometry constants; pet preload bridge calls; focus and passthrough handling | 3, 4 |
| 7 | Permission card, needs-you states, tray face | Provider and architecture: interactive approval in `CursorAdapter`, request ids, IPC answer, `awaiting_approval` phase | 3, 6 |
| 8 | History palette | Local history exists. Continue in Cursor (`session/load`) is built | 4 |
| 9 | Docked panel | Main window bounds and geometry | 2 |
| 10 | Production Dinosaurio art: frames, portraits, tray icon, clip changes | The approved art (7.1) in the app: assets, the build script and the catalog. Built, with idle pacing and short walks | — |
| 11 | Several agents: agent chip and menu, marks, history by agent, attention strip by agent, per-agent setup, folder rule. Active now and the Needs you strip for two Cursor sessions are built (6.15) | Provider and architecture: a second adapter, conversation list in the snapshot, switch-conversation IPC (13.9) | 8, a second adapter |

Stages 1–5 and 9 do not touch the provider boundary. Stage 7 is the only one that changes what DeskPet may do on the user's machine, and it keeps the approval rules: nothing is approved automatically, and there is no "always allow".

## 13. Several agents

Cursor is the only agent today, and adding another is not in the current milestone (`AGENTS.md`, Project rules). This section fixes how the interface grows when one is added, so stages 1–10 do not paint it into a corner. **With one agent set up, nothing in this section shows**, and screens 01–19 and 27 are what ships. Two Cursor conversations at once are built as 6.15 describes; where 6.15 and this section disagree, 6.15 is what ships.

### 13.1 Model

- **One Dinosaurio.** He is the companion for every agent. Agents are the tools he works through, so they get a name and a small mark, never a character, colour scheme or mascot of their own. His name stays in the header.
- **A conversation is one agent, one context and one session.** Both the agent and the context are fixed once the conversation has a session . Before the first message, either can change freely.
- **Several conversations can run at once,** each in its own session. The panel shows one of them at a time, the active one; switching changes which session you see and does not stop the others.
- **One writer per folder.** At most one conversation that can change files runs in a given project folder at a time, whatever its agent. General chat never blocks: each agent's General chat gets its own folder, `<userData>/general-chat/<agent-id>` (accepted 2026-10-17; Cursor keeps today's `<userData>/general-chat` until a second agent arrives, then moves to `general-chat/cursor`).
- **Everything comes from normalized events and capabilities.** The renderer never reads a provider's own event format. When a capability is unknown, it is treated as unsupported.

### 13.2 Agent marks

A two-letter monogram in a small tile: JetBrains Mono 700 at 9.5 px, `--dp-text` on `--dp-surface` with a 1 px `--dp-line` ring, radius 5, 16 px tall, at least 19 wide. The letters come from the adapter's metadata (Cursor `Cu`; examples `Cx` for Codex, `Cl` for Claude Code), not from a logo. No vendor logos or brand colours: the palette stays Hearth's, and nothing implies a partnership.

The mark is decoration (`aria-hidden`). Wherever it appears, the agent's name is also in text or in the control's accessible name, for example the portrait's label "Dinosaurio, using Codex".

Where it appears: the header portrait's bottom-right corner (overlapping by 6 px), the agent chip, the Quick Bubble's context chip (before the dot), history rows (on the thumbnail's corner, 17×13), history filter chips, the attention strip, and Needs you bubbles.

### 13.3 Agent chip and menu

The agent chip sits before the context chip in the composer (6.4). It opens a menu above the chips with one row per agent:

- **Row:** mark, name, and one line about what it does, built from its capabilities: "Asks before commands. Queues messages while it works." for Cursor today.
- **Not set up:** the row reads "{Name} **Set up…**" and "Not set up on this computer." Choosing it shows that agent's contextual CLI/auth notes (13.7) and leaves the composer usable.
- **Footer:** "Each conversation stays with one agent." before the first message; "Switching starts a new conversation with that agent." after it.

Choosing another agent before the first message changes the draft conversation's agent. After it, it starts a new conversation with that agent in the same context and keeps your unsent text. The previous conversation stays in local history. It behaves as **New conversation** does.

### 13.4 History with several agents

- **Filter chips:** All, then one per agent that is set up (mark and name), then projects and General. The row scrolls sideways when it overflows; no wrapping.
- **Active now:** built for Cursor as 6.15 describes; with several agents each row also names its agent. A group at the top, before Today, for conversations whose session is working or needs you. Each row's line starts with a state dot and word: "Needs you · Codex · dotfiles" or "Working · Cursor · deskpet". The thumbnail shows the matching portrait.
- **Other rows:** "{agent} · {context} · {n} messages", with the agent mark on the thumbnail.
- **New conversation** shows which agent and context it will use: "Cursor · General". With an agent filter on, it uses that agent.

Opening a conversation that needs you puts its permission card in front of you.

### 13.5 Attention across conversations

One cat, many sessions, so his state is a summary.

- **Pet, portrait and tray** show the highest-priority state across all conversations: needs you, then problem, then working, then done, then idle. The header portrait and status line always describe the active conversation.
- **Attention strip:** when another conversation needs you or has a problem, a one-line strip sits under the header: a state dot, its agent mark, "**Codex · dotfiles** needs you" (or "stopped"), and **Open** on the right. Clicking it switches to that conversation. When several do, it reads "**2 conversations** need you" and opens history on Active now. It is `aria-live="polite"`.
- **Desktop:** the Needs you bubble as 6.11 and 6.15 build it for Cursor. A request in another conversation is named, never shown: "**Needs you** · in another conversation", with no command, opens the panel on that conversation, where its card is. No desktop bubble answers a request. With several agents it would also carry the agent's mark and name (13.2); that is not built.
- **Drafts** belong to their conversation. Switching keeps each one's unsent text.

### 13.6 What each agent can do

The interface follows each session's reported capabilities and never fakes one.

| Capability | Supported | Not supported |
|---|---|---|
| Send mid-reply | While working, the send button reads **Send now**, the hint "Enter sends now · {Agent} takes it mid-reply", and the message shows "Sent mid-reply" under it | Queued message with "Sends after this reply" (6.3), as Cursor today |
| Continue an old conversation | History opens it and you can keep going | Read-only with "This conversation can't continue. Start a new one to keep going." (6.7) |
| Cancel | **Stop** and Esc stop the reply | No Stop button; Esc only closes |
| Interactive approval | Permission card (6.5) | Step "Didn't run {command} · DeskPet doesn't approve {Agent} commands yet" |
| Login check | Contextual sign-in note (13.7); composer stays usable | Note says how to sign in, and **Check again** tests by starting a session |

### 13.7 Setup for each agent

First run (6.9) checks only the agents present. Each failed check is a contextual note, the CLI or the sign-in, with its name in every line ("Not signed in to Codex", "Your Codex login stays with Codex. DeskPet never reads or stores it."). **Set up…** in the agent menu shows the same notes for one agent and does not hide the composer. An agent that fails its checks stays in the menu as not set up; it never blocks the others or the composer.

### 13.8 Folder rule in the interface

Sending in a project folder where another conversation is already working or waiting is refused before anything starts. The message stays in the composer, and a note appears under the header: "**Codex** is already working in **dotfiles**. Wait for it to finish, or ask in General." The note clears when you switch or send again. A read-only mode that could share a folder is not designed.

### 13.9 What the build needs

Still needed for a second agent:

- A second adapter that emits the same normalized events. Do not build a general provider layer before it exists.
- Main process: an adapter for the conversation's agent. The session manager's adapter factory takes only a folder and builds a Cursor adapter.
- Snapshot: `agents` (id, name, mark letters, set up or not, capabilities), and an agent id on each `live` row and History item.
- IPC: start a conversation with a given agent. Same validation rules as today's calls.
- Each agent's own General chat folder (13.1).

Already built for Cursor (6.15):

- Main process: up to `MAX_LIVE_SESSIONS` sessions at once, each with its own runtime, adapter and `agent acp` process, and the writer lock checked across all of them (`docs/design.md`, "Sessions" and "Workspace locks").
- Snapshot: `live`, a summary row for each live or Couldn't start conversation (conversation id, title, context, status, focused, unread, queued), and `capacity`. The focused conversation's full snapshot stays as it is.
- IPC: `select-conversation` shows a live conversation without stopping the others, and **New conversation** and a context change only move focus to a draft. An answer to a permission names its conversation, and main accepts it only for the conversation the panel shows (6.5).
- Local history already exists. Continue in Cursor (`session/load`) is how an old conversation regains provider context when advertised.

In the prototype, Codex and Claude Code are only example names and their capabilities are illustrative. It also runs one reply at a time; the app runs each session on its own.

## 14. Open items

- Whether the header portrait should blink now and then (that would be motion outside the pet, section 9).
- What Cursor does when a permission request is left unanswered for a long time. Not tested with the real agent; DeskPet denies after 10 minutes, and the card makes no promise about how long Cursor waits.
- Opening links from replies (needs a main-process call and an allow rule).
- Settings panel contents still to come: Dinosaurio size, and which agents are shown.
- With several agents: whether a read-only conversation may share a busy folder.
