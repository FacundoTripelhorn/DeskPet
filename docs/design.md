# Design

How DeskPet works now, and why. The module order and the invariants are in
`AGENTS.md` (Architecture); this document expands them. The interface itself
(surfaces, tokens, components, Dinosaurio's states) is in `docs/interface.md`.

## Context

DeskPet is a personal, local-first desktop companion for one developer. It
controls real coding-agent sessions through a small pixel-art cat,
Dinosaurio, instead of a dashboard. It must feel like a desktop pet: the
first surface is a transparent, frameless, draggable cat, and clicking him
opens a small chat.

- **Goal:** manage coding agents from one companion, through official local
  CLIs and the subscriptions they already use, without paid APIs for
  orchestration.
- **Provider:** the Cursor Agent CLI over ACP (`agent acp`) is the only one.
  Codex, Claude Code and Grok are later candidates; a provider is added only
  after it is verified, and abstractions grow from what the real adapter
  needs, not before. Using Cursor to develop DeskPet is a separate thing from
  integrating it as a provider.
- **Target:** a Windows desktop. Linux runs the tests and CI; it does not
  prove the window, focus or a logged-in CLI.
- **Out of scope:** cloud execution, DeskPet accounts or sync, a database,
  a remote backend, team features, voice, roaming pets, and concurrent writes
  to one repository.
- **Costs:** every Cursor call uses the person's own Cursor account. DeskPet
  never calls a model to animate the pet or pick a state.

## Components

| Component | Path | Responsibility |
|---|---|---|
| Electron main | `src/main/index.ts`, `tray.ts`, `window-policy.ts` | Windows, CSP and `webPreferences`, IPC wiring, tray, single instance, quit |
| IPC routes | `src/app/ipc.mjs`, `ipc-actions.mjs`, `validate.mjs` | The fixed route table: which window may call what, the action names, payload validation |
| Controller | `src/app/controller.mjs`, `controller-snapshot.mjs`, `controller-context.mjs`, `controller-continue.mjs`, `continue-restore.mjs`, `controller-start.mjs`, `controller-history.mjs`, `controller-reads.mjs`, `controller-actions.mjs`, `controller-approvals.mjs`, `controller-status.mjs`, `controller-runtimes.mjs`, `controller-surfaces.mjs`, `controller-shutdown.mjs`, `controller-first-run.mjs`, `controller-options.mjs`, `manager-views.mjs`, `resume-availability.mjs` | Presentation: which conversation is shown, panel and bubble state, History browsing, status checks, the snapshot sent to the pages |
| Session manager | `src/app/session-manager.mjs`, `process-tracker.mjs`, `start-refusal.mjs`, `recovery-gate.mjs`, `status-probe.mjs` | Creates and disposes every Cursor adapter; enforces the session limit and workspace locks; registry of every process it started |
| Workspace locks | `src/app/workspace-locks.mjs` | Canonical identity of a project folder and conflict checks |
| Conversation runtime | `src/app/conversation-runtime.mjs`, `runtime-events.mjs`, `runtime-messages.mjs`, `runtime-approvals.mjs`, `runtime-prompts.mjs`, `runtime-reads.mjs`, `runtime-records.mjs`, `runtime-hooks.mjs`, `runtime-diagnostics.mjs` | One live conversation: its adapter, turn queue, messages, streaming reply, tools, approvals, unread replies |
| Turn queue | `src/session/turn-queue.mjs` | Sends one instruction at a time; holds the rest |
| Conversation store | `src/app/conversation-store.mjs`, `conversation-load.mjs`, `conversation-writes.mjs`, `conversation-edits.mjs`, `conversation-record.mjs`, `conversation-status.mjs`, `conversation-summary.mjs`, `conversation-transcript.mjs`, `conversation-files.mjs`, `conversation-peek.mjs` | Saved conversations on disk, the History index, migration and recovery, atomic writes |
| Process ownership | `src/app/process-ownership.mjs`, `process-ledger.mjs`, `process-sweep.mjs`, `process-spawn.mjs`, `ledger-evidence.mjs` | The process ledger and the startup sweep |
| Cursor adapter | `src/providers/cursor/adapter.mjs`, `adapter-sessions.mjs`, `adapter-protocol.mjs`, `adapter-permissions.mjs`, `adapter-events.mjs`, `events.mjs` | ACP sessions, prompts, cancel, load, list; turns ACP into normalized events |
| ACP connection | `src/providers/cursor/connection.mjs`, `acp-request.mjs`, `acp-child.mjs`, `acp-stop.mjs`, `acp-errors.mjs` | JSON-RPC over the child's stdio, timeouts, process end |
| Permissions | `src/providers/cursor/permissions.mjs`, `approvals.mjs` | The rejection policy and one-time approvals |
| Agent guard | `src/providers/cursor/agent-guard.mjs`, `guard-options.mjs`, `guard-runner.mjs`, `guard-protocol.mjs`, `guarded-process.mjs`, `guard-handle.mjs`, `process-identity.mjs`, `process-facts.mjs`, `process-query.mjs` | A small process between DeskPet and each `agent acp` that ends it if DeskPet dies |
| Desktop | `src/desktop/` | Window geometry, the position file, show, hide and summon, global shortcuts, renderer URL trust, IPC channel names the preloads and main share |
| Pages | `src/renderer/`, `src/preload/` | The pet window with the Quick Bubble, and the panel; each with a sandboxed preload |

### Sessions

- **One process per conversation.** Each live conversation has its own
  runtime (`conversation-runtime.mjs`), adapter and `agent acp` process. An
  adapter has exactly one owner for its whole life, a runtime or the
  manager's status probe, and is never reused or handed over.
- **Session limit.** Two live sessions at once (`MAX_LIVE_SESSIONS`,
  `session-limits.mjs`). It is not a setting and not an environment
  variable; only a unit test of `SessionManager` passes another. A live slot
  counts setup, restoring, ready, working and ending, idle included. The
  manager reserves the slot, the workspace lock and the provider session id
  synchronously before its first `await`, so two starts racing for the last
  slot cannot both get it. A start or Continue over the limit is refused
  before anything runs, with "2 of 2 Cursor sessions are running." and what
  makes room; the text stays unsent. Nothing is evicted or cancelled to make
  room.
- **Starting.** Opening the panel or the bubble, focusing or browsing starts
  nothing. The first message of a conversation checks the CLI and login,
  calls `session/new`, then sends the original text once through the turn
  queue. Every caller during setup shares one pending start, so concurrent
  first messages cannot open two sessions. If setup fails, the message goes
  back to the composer and no session is recorded. The failed start's
  process is stopped and its slot and lock freed; a retry starts a fresh
  one. It stays in Active now as "Couldn't start" (`failed-starts.mjs`),
  holding nothing, so its unsent text can be opened and sent again in its
  folder. It stays there through retries that fail as well, until one gets a
  session or the person dismisses it with its unsent text. Dismiss is offered
  only for the conversation the panel shows, and main accepts it only then
  (`dismiss-failed-start`); it ends or cancels nothing. A conversation whose
  start took a slot keeps the folder of that attempt (`start-attempts.mjs`)
  until its session exists: it is shown and retried there whatever focus
  did meanwhile, and New conversation never reuses it as the empty draft. A
  start refused before it takes a slot (at capacity, or a locked folder)
  leaves the draft as it was, still the one New conversation leads to.
- **Continue in Cursor** restores a saved conversation in a fresh process
  with `session/load`, only when Cursor advertises it, and only after the
  startup sweep confirms no earlier process can still hold that session. It
  runs beside the others, even during a reply: it takes its own slot and the
  lock of its recorded folder, and is refused before anything starts when
  either is taken. A conversation that is already live is focused instead.
  One restore runs at a time; navigating away abandons it, and an abandoned
  or failed restore stops its own process before a retry can start. After
  `session/load` succeeds, the record is read again (after any rename or
  read still being saved) and the runtime is promoted. Focus moves to it
  only if the person is still on that conversation; otherwise it appears in
  Active now. Until it is promoted, selecting it shows the saved
  conversation with the restore's progress. A restore never falls back to
  `session/new`.
- **Status probe.** "Check again" with nothing live runs a transient probe
  owned by the manager: it only runs `initialize` and `authenticate`, holds
  no slot and no lock, and is stopped as soon as its handshake settles.
  Concurrent checks share it, so at most `MAX_LIVE_SESSIONS + 1` `agent acp`
  processes exist, the extra one only ever the probe. With a session live or
  starting, the check reads that login and starts nothing. Every handshake
  takes a sequence number, and a result older than the last one applied is
  dropped, so a slow probe cannot overwrite a newer login state.
- **Cleanup is confirmed by an observed exit.** The manager frees a slot and
  its lock only once it saw the child exit, so a new writer never starts in
  a folder while the old process may still run a command. A process that
  could not be confirmed stopped stays tracked and keeps its slot and its
  lock; the next start retries the stop first, and is refused until it is
  resolved. Quit disposes every process in the registry in parallel.

### Identity

| Id | Created by | Crosses IPC | Used for |
|---|---|---|---|
| `conversationId` | DeskPet, when a draft is created | Yes, the only conversation handle a page has | Every action on a conversation, History, unread; the file name |
| `deskpetSessionId` | DeskPet, for each runtime | Only as an echo: the focused runtime's id is in the snapshot, and `end-session` must send it back unchanged | Binding End session to the exact runtime its confirmation described; a later Continue gets a new one |
| `providerSessionId` | Cursor, `session/new` | No | `session/prompt`, `session/cancel`, `session/load`; live in at most one runtime |
| Adapter generation | The adapter, on exit or dispose | No | Dropping late events and answers after a process ended |
| Approval `requestId` | The adapter | Yes | Answering, looked up only in the runtime that holds it |
| `messageId` | DeskPet | Yes | Queued removal, unread, rendering |

A conversation id maps to at most one runtime, and so does a provider
session id.

### Session lifecycle

| Lifecycle | Slot and lock | Process | Active now shows |
|---|---|---|---|
| reserved, connecting, starting | Held | Starting | Starting |
| restoring | Held | Yes | Restoring |
| ready | Held | Yes | Ready, Completed (its reply unread) or Failed (its last turn failed; the session stays open) |
| working | Held | Yes | Working, or Needs you while an approval waits |
| ending | Held | Exiting | Ending |
| ended, released | Freed | Gone | Not shown |
| disconnected | Freed at once (the exit was observed) | Gone | Disconnected, until opened |

The status word is derived from the runtime (`live-status.mjs`), never
stored, so the header, Active now and the pet use one function. A
Disconnected row holds nothing and is removed by opening it. A Couldn't
start row holds nothing either; opening it keeps it, because its unsent text
waits there.

### Workspace locks

- **One writer per project.** At most one live session per workspace scope,
  idle or working: an idle Cursor session can still be told to write. A
  conflicting start or Continue is refused before anything starts and names
  the other conversation: "**{title}** already has a Cursor session in
  **{folder}**. End it, or ask in General." A Continue says what lets it
  continue in its own folder instead.
- **Scope.** A project folder's scope is its nearest Git work tree (the
  closest ancestor with a `.git` entry, found without running `git`), or the
  folder itself. Two scopes conflict when they are the same or one contains
  the other, checked segment by segment, never as a string prefix. A
  separate `git worktree` is its own scope; a submodule conflicts with its
  parent.
- **Identity.** Each scope has a path key (`realpath.native`, resolved,
  case-folded on Windows) and, when the file system reports one, a file key
  (volume and file id), which catches a mapped drive and its UNC name.
  Either matching refuses. Any failure refuses the start with "DeskPet
  couldn't check whether another session uses this folder." The lock is
  checked when the slot is reserved; a folder renamed while a session runs
  is not re-checked.
- **The ACP `cwd` stays the recorded path**, the folder the person picked,
  because Cursor may key saved sessions by it; the canonical form is only for
  the lock.
- **General chat.** Without a project, the working folder is
  `<userData>/general-chat`, created on first use. It is the ACP `cwd`, not
  a sandbox, and one scope like any other: at most one live General session
  at a time, beside project sessions.
- Locks only refuse; they grant nothing. Every tool request still goes
  through Approvals.

### Focus and the snapshot

- **Focus.** The panel and the Quick Bubble show one focused conversation.
  Switching it (History's Active now, New conversation, a context change, a
  saved conversation) is presentation only: it never calls an adapter or a
  queue, never cancels, and other conversations keep running.
- **New conversation** focuses the empty draft, or a new one with a new
  DeskPet id, in the context of the conversation that was on screen. It
  works during a reply, a queue or a setup, asks nothing and ends nothing. A
  new session never reuses an old provider session id.
- **A context change** (the project picker, General chat) focuses a draft in
  the other context. A live conversation keeps its folder; only a
  conversation without a session can change its own context.
- **End session** acts only on the focused conversation and its exact
  runtime instance. From History's Active now it is focus-first: it opens
  that conversation, then its confirmation, so the person sees what will
  end. The confirmation names the conversation, its folder and whether a
  reply will be stopped, and closes itself when the focused conversation,
  its runtime or its running state changes. `end-session` carries the
  conversation id, the runtime id and `stopRunning`, which is required when
  the runtime is starting, restoring or working when main handles the call:
  a confirmation made while it was idle never stops a turn that started
  later. A running turn is cancelled (its approvals answered `cancelled`),
  given up to 5 s to settle, then the process is disposed; the record is
  saved `ended`, or `interrupted` if the turn did not settle. Stop, in the
  composer, only stops the focused conversation's turn. Hide, switch, Stop
  and End session are four separate actions.
- **The snapshot** carries the focused conversation in full, with the same
  fields as a single conversation, plus `capacity` (`used`, `limit`),
  `capacityRefused` (the shown draft was refused at the limit and every slot
  is still taken) and one summary row per live, disconnected or Couldn't
  start conversation (`live`, `live-rows.mjs`: title, context label, status,
  focused, unread and queued counts). Another conversation's transcript,
  prompts, commands or runtime id are never in it. `needsYou` and the tray
  count requests across all conversations; `approvals` lists only the
  focused one's cards.
- **Publishing.** Every event of the focused conversation publishes. A
  background conversation publishes only when something a page shows
  changes (its row, History, unread, the pet or the tray). Its streamed text
  and tool updates are not in the snapshot; they publish at most once a
  second, for the row's time and counts.
- **Drafts.** The panel keeps unsent text per conversation in its own memory
  (`drafts.mjs`) and restores it on switch; it is never sent to main or
  saved. The Quick Bubble keeps its own.
- **Dinosaurio** shows the highest-priority state across conversations
  (needs you, problem, working, done, idle); the header always describes
  the focused conversation.

### Event routing

Each adapter's events go to the runtime it was created for, through a
closure bound to that runtime. The runtime drops an event when its source is
not its current adapter or its session id is not the runtime's. There is no
global handler and no lookup by "most recent". A failure in one runtime
changes no state of another. While a runtime is restoring, history replay
and load-time noise are dropped; it is shown only once promoted.

### Approvals

Cursor sends `session/request_permission` with `allow-once`,
`allow-always` and `reject-once` options. DeskPet holds a request for the
person only when it is an `execute` tool call with a structured command that
was seen earlier in that tool call and never changed, for the open session
and a running turn, and with both one-time options; at most `MAX_PENDING` (4)
at once per conversation. Everything else is rejected at once. A held request
belongs to its runtime and is looked up only there.

- **Allow once** is accepted only when all of these hold now, and the latest
  of their start times is at least `APPROVAL_ARM_MS` (1 s) ago: the request
  is waiting; the panel is open and shows its conversation as focused, not a
  saved view (`panelShownAt`); the panel window is visible and focused
  (`panelFocusedAt`); and the panel's latest presentation report for that
  conversation lists the card (`presentedAt`). The tool call must still hold
  exactly the command that was shown. Any mismatch denies. **Deny** needs
  only the first two, and is never delayed.
- **The presentation report** (`deskpet:approval-presented`, one-way) lists
  the cards that are rendered, in the visible part of the list and not
  covered by History, Settings or a saved view. The panel sends it whenever
  that set changes, the empty set included. Main keeps it only for the shown
  conversation and only for ids waiting there, and stamps the receipt time
  itself; any change of the shown conversation clears every stamp. The
  renderer never sends a time, so the report can only delay Allow once, and
  without one Allow once is refused.
- An answer is accepted only from the panel's own window, for the
  conversation it shows, once: the entry is removed before anything is sent.
- Expiry (`PERMISSION_TIMEOUT_MS`, 10 minutes) and hiding Dinosaurio answer
  `reject-once`, in every conversation; Stop, the end of the turn, End
  session, closing and quitting answer `cancelled`. `allow-always` and
  `reject-always` are never selected.
- The command is shown in full, with hidden characters as `⟨U+XXXX⟩`, and is
  never saved.

### IPC ownership

Every action on a conversation names its DeskPet id, and main checks, in
order:

1. **Sender:** the call came from the window that owns the route, showing its
   own trusted page (Renderer trust).
2. **Shape:** an exact object; ids are UUIDs; text passes validation.
3. **Shown:** the id is the conversation that window shows right now. The
   panel must be open and, for send, cancel, queued removal, answers and End
   session, not on a saved view; the Quick Bubble must be open. A late call
   after a switch is refused (a send comes back unsent).
4. **Exists:** the draft or a live runtime. An unknown id gets the same
   message as a mismatch, so a page cannot probe which ids are live.
5. **Belongs to it:** an approval, a queued message, the runtime id of
   `end-session` or a Couldn't start entry is looked up only in that
   conversation.
6. **Still as confirmed:** `stopRunning` for a running `end-session`, the
   arming rule for Allow once.

Only then does main act, on that runtime only. A page can act only on the
conversation it already shows; provider session ids never come from a page.

### Conversation storage

DeskPet keeps its own copy of each conversation so it survives a restart and
can be read again in History. It is not Cursor's session store.

- **Where:** `<userData>/conversations/` (`%APPDATA%\deskpet` on Windows):
  `index.json`, one `<uuid>.json` per conversation, and damaged files moved
  aside as `.corrupt` (never deleted). Only the main process touches it; a
  page names a conversation by UUID and never sees a path.
- **Format (version 1):** `version`, `id` (also the file name), `title`,
  `titleSource` (`auto` or `user`), `provider`, `providerSessionId`,
  `context` (`kind` `general` or `project`, `cwd`, `label`), `createdAt`,
  `updatedAt` (ms since the epoch), `status` (`active`, `ended`,
  `interrupted`), `messages` (`id`, `role`, `createdAt`, `content`,
  `status`), and optional `unreadMessageIds`. The index is a cache of the
  files, may carry `unreadCount`, holds no paths, and is rebuilt from the
  files when damaged. Tool calls, permission requests, auth state and raw
  ACP are never stored.
- **Limits:** no automatic deletion and no conversation-count cap; Remove in
  History deletes only that file, after confirmation. 100,000 characters per
  message (`MAX_STORED_CONTENT`), 80-character titles, 32 MB per file and per
  index. A write over the limit is refused and the previous file kept; a
  bigger file already on disk is left out of History, not deleted. The live
  panel keeps the latest 80 messages in memory; the file keeps the full
  transcript, merged by message id.
- **Writes:** to `<file>.<random>.tmp`, then renamed, retried on Windows'
  transient `EPERM`, `EACCES` and `EBUSY`; one queue, so writes never
  overlap. Each live conversation writes its own file. A streaming reply is
  written about once a second; a sent message, a finished reply, a
  disconnect, a rename, a read reply, End session and quit write at once. A failed write, a rename's or a read reply's
  included, keeps the newest copy of the conversation in memory for the next
  write and shows a notice; the name or read state that failed is not
  retried. Until a copy's file is in place (a first write has no
  file yet), opening the conversation reads that copy, and a missing file
  drops a conversation from History only when no write for it is waiting or
  in progress.
- **Recovery:** a file with a newer `version` is left untouched. A
  conversation still `active` at startup was open during a crash: its
  streaming reply becomes `interrupted`, queued messages become `unsent`, and
  nothing is sent again.
- **Restart:** nothing is live at startup, however many conversations were.
  `live` comes only from runtimes of this run, never from a saved `status`,
  and Continue in Cursor is the only way back to a live session, one
  conversation at a time.
- **Privacy:** transcripts are redacted before writing (bearer tokens,
  `api_key=` pairs, emails, private keys, common token shapes), but pattern
  matching cannot catch everything. DeskPet logs no prompts or transcripts and
  has no telemetry.
- **Format changes** bump `CONVERSATION_VERSION` in `conversation-record.mjs`
  and add one `migrateConversation` step (`conversation-transcript.mjs`) per
  version, applied on read. New optional fields that older readers can ignore
  stay in version 1.

### Agent processes

Cursor's `agent acp` does not exit when its stdin closes, so a crash or an
End Task on DeskPet would leave it running. Each `agent acp` therefore runs
under a guard: DeskPet's own executable as Node (`ELECTRON_RUN_AS_NODE`),
running `dist/agent-guard.cjs`, which relays bytes and never parses ACP.

```
DeskPet main ── stdio + IPC ──▶ guard ── stdio ──▶ agent acp
     │
     └─ ledger: <userData>/cursor-processes.json
```

- **Two-phase start.** DeskPet starts the guard, records it (PID, record
  time, random token) on disk, then authorizes it. The guard starts the
  agent and reports its PID; DeskPet records that, and only then does the
  guard relay DeskPet's input. So an agent missing from the ledger has never
  received a request and cannot hold a session.
- **The guard ends its agent** when IPC disconnects, when stdin reaches EOF
  and 5 s pass, when DeskPet's PID is gone (1 s poll), or on a kill request,
  and reports the exit before leaving.
- **DeskPet never kills a guard while its agent may be alive**, and reports
  an exit only once the agent's exit is confirmed. If the guard dies, DeskPet
  ends the agent itself by its recorded PID after verifying it.
- **The ledger** holds PIDs, record times and tokens only (no paths, prompts
  or ids), is written atomically before a process is used, and loses a
  record only on a confirmed exit. A process that cannot be recorded is
  stopped.
- **Startup sweep.** Before anything can start, check status or restore,
  records from an earlier run are verified (creation time no later than the
  record plus 2 s, guard token, parent PID, an `acp` command line) and ended
  one PID at a time. Anything unverifiable terminates nothing and keeps
  Continue in Cursor refused. A corrupt ledger is kept as evidence and keeps
  Continue refused until the machine restarts (a different boot id), or
  until the owner checks the processes by PID, then renames the evidence
  file to `cursor-processes.json.resolved-corrupt-…`.
- **On Windows** identity comes from one `Get-CimInstance Win32_Process`
  query (fixed script, integer filter, absolute `powershell.exe`, 8 s
  timeout); on Linux from `/proc/<pid>/stat`.
- **Gaps:** if the guard and DeskPet die together, the agent lives until the
  next launch; processes the agent started are not tracked. A Windows Job
  Object with kill-on-close would close both and needs a native dependency.
  `DESKPET_AGENT_GUARD=off` starts `agent acp` directly, for diagnosis.

### Renderer trust

The pages run with context isolation, no Node integration and a sandboxed
preload. Main trusts a page only if its URL is one of the two exact
entrypoints: the built `dist/renderer/pet.html` or `panel.html`, compared as
filesystem paths (case-insensitive on Windows), or in development
`http://127.0.0.1:5173/pet.html` and `/panel.html`. Query strings, other
hosts and malformed URLs are refused, and a window may navigate only to its
own page. Each IPC route belongs to one window; `get-snapshot` is the only
shared one. The pages never receive a path, a session id or raw ACP.

## Data flow

Sending a message from the panel:

1. The panel sends `send-prompt` with the conversation id and text; main
   checks the sender, the payload and that this is the shown conversation.
2. The controller passes it to that conversation's runtime. Without a session
   yet, the manager reserves a slot and a lock and the runtime starts one
   (Sessions, Starting).
3. The turn queue sends it with `session/prompt` when no turn is running;
   otherwise it waits as `queued`.
4. Cursor streams `session/update` notifications. The adapter turns them into
   normalized events (`run_started`, `assistant_delta`, `tool_started`,
   `permission_requested`, `run_completed`, `run_cancelled`, `run_failed`,
   `provider_disconnected`).
5. The runtime updates the conversation (redacting across chunk boundaries)
   and its state; the store saves it; the controller publishes a snapshot to
   both pages.
6. Dinosaurio's pose and the tray follow the snapshot's state: idle, working,
   waiting, completed or error, from real events only.

## External systems

| System | Used for | Through | Failure behaviour |
|---|---|---|---|
| Cursor Agent CLI (`agent acp`) | Sessions, prompts, streaming, approvals, cancel, `session/load`, `session/list` | `src/providers/cursor/` | Missing CLI, no login or a failed handshake: a fixed message per case, the draft kept, a retry sends once. An unexpected exit fails the turn as disconnected and starts no replacement |
| Files under `userData` | Conversations (`conversations/`), the process ledger (`cursor-processes.json`), the pet position and hidden state (`pet-position.json`, written once a drag settles), the first-run flag (`first-run.json`), the preferences (`settings.json`), and the General chat working directory (`general-chat/`) | `src/app/`, `src/desktop/` | Unreadable or damaged files are moved aside or ignored and kept, never deleted; the app starts with defaults |
| Windows process queries | Verifying recorded PIDs | `src/providers/cursor/process-query.mjs`, `process-identity.mjs` | Blocked or failing queries terminate nothing and keep Continue refused |
| Tray and global shortcuts | Finding Dinosaurio again, the Quick Bubble, History | `src/main/tray.ts`, `src/desktop/shortcut.mjs` | A failed or taken shortcut is logged; the tray still works. Without both, he starts shown |

### What each agent CLI's ACP does

Labels: **confirmed** by running it on Windows, **documented** only,
**not verified**, **not supported**. Two CLIs ship today: the legacy Cursor
Agent CLI (`agent acp`) and Grok Build 2.x (`grok agent --no-leader stdio`,
with `agent acp` as an alias after a channel switch). DeskPet currently
starts only the legacy launcher path.

| Capability | Legacy Cursor CLI | Grok Build 2.x | What DeskPet does |
|---|---|---|---|
| Install and launch on Windows | Confirmed: `%LOCALAPPDATA%\cursor-agent\versions\<date>-<hash>\node.exe index.js acp`. Untrusted folders need `--trust` on that argv (`node index.js --trust acp`); without it `session/new` fails with workspace-trust. Never use `--force` / `--yolo` (they auto-approve tools) | Confirmed: channel switch rewrites `agent.cmd` / `cursor-agent.cmd` / `grok.cmd` to `%USERPROFILE%\.grok\bin\agent-host.exe`; DeskPet's launcher still resolves the frozen `versions\` build while those wrappers point at Grok. `--trust` and `--permission-mode default` are accepted before `acp` | Starts the resolved `node.exe` pair only; a fresh Grok install with no `versions\` is reported missing. Profiles must pass `--trust` for folders DeskPet opens that the person has not trusted in the TUI |
| `initialize` | Confirmed: protocol 1; `loadSession`; `sessionCapabilities.list`; prompt `image`; MCP `http`/`sse`; auth `cursor_login` | Confirmed (signed out): protocol 1; `loadSession`; `sessionCapabilities` `close`/`list`/`resume`; prompt `embeddedContext`/`image`; MCP `http`/`sse`; agent `_meta` includes `x.ai/capabilities`, `x.ai/hooks`, `x.ai/session/turns/list`; auth offered only `grok.com` until signed in | Login stays with the CLI; DeskPet stores no token. A second `authenticate` on a live process is not verified, so a re-check starts a new handshake only when no session is open |
| `authenticate` | Confirmed with `cursor_login` when signed in | Confirmed: signed out offers `grok.com` only; after `grok login`, `cached_token` and `grok.com` are offered, `defaultAuthMethodId` is `cached_token`, and `authenticate` with `cached_token` succeeds. No API-key method was offered | Selects one method the profile accepts; never an API key |
| Process shape and leftovers | Confirmed: one `node.exe` plus `conhost.exe`; command line ends in `acp`; dispose leaves nothing | Confirmed with `--no-leader`: one `agent-host.exe` plus `conhost.exe`; `agent acp` ends in `acp`, `grok agent … stdio` ends in `stdio`; each process reports its own `agentInstanceId` (not shared); dispose leaves nothing. Working set about 46 MB vs about 220 MB for the legacy CLI | Identity check expects a command line ending in `acp`; only verified PIDs are ended |
| `session/new`, streaming updates | Confirmed; with `--trust`, probe temp folders work | Confirmed | |
| Permission requests for shell commands | Confirmed; `allow-once` ran the command once and `reject-once` did not | Confirmed: ACP asks for a mutating shell command (`execute` with `rawInput.command`); options are `allow_once` / `allow_always` / `reject_once` / `reject_always` (ids `allow-once`, `always-allow`, `reject-once`, `reject-always`); `reject-once` stops the command. Built-in read-only shell such as `echo` completes with no permission request even under `--permission-mode default` | Approvals (above). Never select `allow_always` / `always-allow`. An approval tripwire must cancel the turn when a hazardous tool completes without an answered permission — including Grok's read-only shell auto-runs |
| `session/cancel` | Confirmed; updates may still arrive until the prompt returns `cancelled` | Not verified | Stop. Reusing the process after a cancel is not verified |
| `session/load` | Confirmed | Confirmed for a Grok session id loaded again after dispose. Loading a legacy Cursor session id into Grok returned an RPC error — treat as not supported; History needs an explicit "new session from this history" path when restore fails | Continue in the active CLI when advertised and the profile can restore that id |
| `session/list` | Advertised and auth-gated; a populated list is not verified | Advertised; not verified | `listSessions` only when advertised and logged in; soft timeout; never merged into History |
| `session/resume`, `session/close` | Not supported | `session/close` confirmed; `session/resume` advertised but the probe's params were rejected (`malformed`) — shape not settled | Prefer `session/close` for End session when the profile advertises it |
| Mid-turn steering | Not verified | Confirmed: `_x.ai/interject` accepted on a live session | Offer steering only when the profile confirms it |
| `session/set_mode` | Not verified | Confirmed: `session/set_mode` with `plan` and `default` succeeded | Plan mode can be offered when the profile confirms it |
| MCP, images | Advertised, not verified | Advertised (`embeddedContext`, `image`); not verified | Not used |
| Interactive extensions | Documented: `cursor/ask_question`, `cursor/create_plan` | Confirmed mid-turn: agent sends `_x.ai/ask_user_question` and `_x.ai/exit_plan_mode`; the probe refused them and the turn still completed | Refuse so the turn does not hang; optional later: show question/plan cards |
| Exit on stdin EOF | Does not exit | Not verified | The guard and `dispose()` end it |
| Several ACP processes at once | Confirmed by execution on Windows: two sessions in different projects stream at the same time, each in its own process; stopping or ending one leaves the other running; quitting ends both | Confirmed: two concurrent no-tool prompts in different folders both returned `end_turn` | The app allows two; the check to repeat after related changes is in `docs/agent/verification-matrix.md` |

The legacy CLI is `%LOCALAPPDATA%\cursor-agent\agent.cmd` on Windows and
`~/.local/bin/agent` on macOS and Linux; the macOS and Linux path was not
re-tested. After `cursor-agent update --channel grok`, those Windows wrappers
invoke Grok Build; `cursor-agent update --channel cursor` switches back.
`scripts/probe-agent-cli.mjs`, `scripts/probe-session-list.mjs` and
`scripts/probe-concurrent-sessions.mjs` re-check these against a real CLI and
use real account usage when a live stage is approved.

## Trade-offs that still hold

- **Two sessions at a time.** Two concurrent sessions, one writer per
  project, is enough to supervise work in parallel while keeping processes
  and Cursor usage bounded.
- **One process per conversation, not several sessions in one.** ACP allows
  several sessions per connection, but that is not verified for Cursor, a
  process's `cwd` is fixed when it starts, and one crash would end every
  session in it.
- **Idle sessions count, and nothing is evicted.** An idle session still has
  a process and Cursor context the person may want, so it holds its slot
  until the person ends it. Making room is always the person's choice.
- **New conversation never ends anything.** A navigation that ended the idle
  session would mix switching and ending; End session is its own action.
- **End session is focus-first.** Ending a conversation that is not on
  screen would need a second authorization path; opening it first costs no
  extra click and shows the person what will end. For the same reason, a
  background reply is stopped only after opening its conversation.
- **A transient status probe.** Handing the probe's process to the next
  session would need a handover protocol and its races, to save one process
  start after a rare action.
- **One General chat folder.** A folder per General conversation would allow
  several General sessions, but it creates folders with no clear cleanup,
  and Cursor's behaviour in a never-seen folder is not verified. So one
  General session at a time.
- **The ACP `cwd` is not canonicalized.** Cursor may key saved sessions by
  the recorded path, so a canonical one could make `session/load` miss them.
- **A pure-Node guard, not a Job Object.** It needs no native dependency and
  meets "never end an unverified process, never restore over a live one". A
  Job Object would also cover the agent's children and a guard dying with
  DeskPet; it needs the owner's approval for an FFI dependency.
- **One writer per Git work tree.** Sibling folders of one repository share
  an index and working tree, so they conflict; a separate `git worktree` is
  its own scope. Over-matching (for example case-sensitive folders on
  Windows) is accepted, because refusing is safe.
- **Files, not SQLite.** One JSON file per conversation is enough for one
  person, is readable by hand, and can be recovered file by file.
- **Fixed pet window size.** The window is about 428 × 705 DIP of transparent,
  click-through space, so it never resizes when a bubble opens. Resizing made
  Windows show a stale frame and Dinosaurio jumped.
- **Always-on-top level `pop-up-menu` on Windows.** Electron's lower levels
  re-insert the window behind the taskbar on activation, which drops it out
  of the topmost band. Other platforms use `floating`. A lost topmost style
  is logged and reasserted once on focus, blur or show; nothing polls.
  `DESKPET_TOPMOST_LEVEL` and `DESKPET_DEBUG_ZORDER=1` exist to check it.
- **Fixed error messages.** Free-form error text from Cursor, the launcher or
  the OS can name files or accounts and is never shown or logged.
- **No automatic shell approval.** DeskPet cannot prove which executable the
  agent will resolve, so a title, a bare `git` or a path is not
  authorization.
