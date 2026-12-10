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
| Electron main | `src/main/index.ts`, `tray.ts` | Windows, CSP and `webPreferences`, IPC wiring, tray, single instance, quit |
| IPC routes | `src/app/ipc.mjs`, `validate.mjs` | The fixed route table: which window may call what, payload validation |
| Controller | `src/app/controller.mjs` | Presentation: which conversation is shown, panel and bubble state, History browsing, status checks, the snapshot sent to the pages |
| Session manager | `src/app/session-manager.mjs` | Creates and disposes every Cursor adapter; enforces the session limit and workspace locks; registry of every process it started |
| Workspace locks | `src/app/workspace-locks.mjs` | Canonical identity of a project folder and conflict checks |
| Conversation runtime | `src/app/conversation-runtime.mjs` | One live conversation: its adapter, turn queue, messages, streaming reply, tools, approvals, unread replies |
| Turn queue | `src/session/turn-queue.mjs` | Sends one instruction at a time; holds the rest |
| Conversation store | `src/app/conversation-store.mjs`, `conversation-record.mjs`, `conversation-files.mjs`, `conversation-peek.mjs` | Saved conversations on disk, the History index, migration and recovery, atomic writes |
| Process ownership | `src/app/process-ownership.mjs` | The process ledger and the startup sweep |
| Cursor adapter | `src/providers/cursor/adapter.mjs`, `events.mjs` | ACP sessions, prompts, cancel, load, list; turns ACP into normalized events |
| ACP connection | `src/providers/cursor/connection.mjs` | JSON-RPC over the child's stdio, timeouts, process end |
| Permissions | `src/providers/cursor/permissions.mjs`, `approvals.mjs` | The rejection policy and one-time approvals |
| Agent guard | `src/providers/cursor/agent-guard.mjs`, `guarded-process.mjs`, `process-identity.mjs` | A small process between DeskPet and each `agent acp` that ends it if DeskPet dies |
| Desktop | `src/desktop/` | Window geometry, the position file, show, hide and summon, global shortcuts, renderer URL trust, IPC channel names the preloads and main share |
| Pages | `src/renderer/`, `src/preload/` | The pet window with the Quick Bubble, and the panel; each with a sandboxed preload |

### Sessions

The design and plan for the concurrent-sessions work still in progress are in
`docs/CONCURRENT_SESSIONS_ARCHITECTURE.md`; this section describes what is
implemented.

- **One process per conversation.** Each live conversation has its own
  runtime, adapter and `agent acp` process. An adapter has exactly one owner
  for its whole life, a runtime or the manager's status probe, and is never
  reused or handed over.
- **Session limit.** The app runs with two live sessions
  (`SHIPPED_MAX_LIVE_SESSIONS`, `session-limits.mjs`); the constructor
  default of 1 is a single-session compatibility mode kept for its tests. A
  live slot counts setup, restoring, ready, working and ending, idle
  included. The manager reserves the slot, the workspace lock and the
  provider session id synchronously before its first `await`. A start over
  the limit is refused before anything runs; nothing is evicted.
- **Workspace locks.** The scope of a project folder is its nearest Git work
  tree, or the folder itself. Two scopes conflict when they are the same or
  one contains the other. Identity uses `realpath.native` (case-folded on
  Windows) and the volume and file id; any failure refuses the start. The
  ACP `cwd` stays the path the person picked, because Cursor may key saved
  sessions by it; the canonical form is only for the lock.
- **General chat.** Without a project, the working folder is
  `<userData>/general-chat`, created on first use. It is the ACP `cwd`, not
  a sandbox. It is one scope like any other.
- **Starting.** Opening the panel or the bubble starts nothing. The first
  message of a conversation checks the CLI and login, calls `session/new`,
  then sends the original text once through the turn queue. Every caller
  during setup shares one pending start, so concurrent first messages cannot
  open two sessions. If setup fails, the message goes back to the composer
  and no session is recorded. With more than one allowed session, the failed
  start's process is stopped and its slot and lock freed; a retry starts a
  fresh one. It stays in Active now as "Couldn't start" (`failed-starts.mjs`),
  holding nothing, so its unsent text can be opened and sent again in its
  folder. It stays there through retries that fail as well, until one gets a
  session or the person dismisses it with its unsent text. Dismiss is offered
  only for the conversation the panel shows, and main accepts it only then
  (`dismiss-failed-start`); it ends or cancels nothing. A conversation whose start took a slot keeps the folder of that
  attempt (`start-attempts.mjs`) until its session exists: it is shown and
  retried there whatever focus did meanwhile, and New conversation never
  reuses it as the empty draft. A start refused before it takes a slot (at
  capacity, or a locked folder) leaves the draft as it was, still the one New
  conversation leads to.
- **Focus.** The panel and the Quick Bubble show one focused conversation.
  Switching it (History's Active now, New conversation, a context change)
  is presentation only: nothing is cancelled, and other conversations keep
  running. The snapshot carries the focused conversation in full and a
  summary row (`live`, `live-rows.mjs`) for every live one, never another
  conversation's transcript or command. Ending a session acts only on the
  focused conversation and its exact runtime instance.
- **New conversation** saves the current one, opens an empty one with a new
  DeskPet id and stops the idle process. It is refused while a reply, a
  queued message or a start is pending. A new session never reuses an old
  provider session id.
- **Continue in Cursor** restores a saved conversation in a fresh process
  with `session/load`, only when Cursor advertises it, and only after the
  startup sweep confirms no earlier process can still hold that session.
  With several sessions allowed it runs beside the others, even during a
  reply: it takes its own slot and the lock of its recorded folder, and is
  refused before anything starts when either is taken. With one session it
  waits for the current reply.
- **Ownership is enforced at IPC.** Every action on a conversation names its
  DeskPet id and is accepted only for the conversation the sending window
  shows right now.
- **Cleanup is confirmed by an observed exit.** The manager frees a slot only
  once it saw the child exit. A process that could not be confirmed stopped
  stays tracked and keeps its slot; new sessions are refused with "still
  stopping" until it is resolved. Quit disposes every process in the
  registry.

### Approvals

Cursor sends `session/request_permission` with `allow-once`,
`allow-always` and `reject-once` options. DeskPet holds a request for the
person only when it is an `execute` tool call with a structured command that
was seen earlier in that tool call and never changed, for the open session
and a running turn, and with both one-time options; at most `MAX_PENDING` (4)
at once. Everything else is rejected at once.

- **Allow once** needs the panel visible and focused, the card and that focus
  both at least `APPROVAL_ARM_MS` (1 s) old, measured by the main process,
  and the tool call still holding exactly the command that was shown. Any
  mismatch denies. **Deny** is never delayed.
- An answer is accepted only from the panel's own window, for the
  conversation it shows, once: the entry is removed before anything is sent.
- Expiry (`PERMISSION_TIMEOUT_MS`, 10 minutes) and hiding Dinosaurio answer
  `reject-once`; Stop, the end of the turn, closing and quitting answer
  `cancelled`. `allow-always` and `reject-always` are never selected.
- The command is shown in full, with hidden characters as `⟨U+XXXX⟩`, and is
  never saved.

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
  overlap. A streaming reply is written about once a second; a sent message,
  a finished reply, a disconnect, a rename, a read reply, New conversation
  and quit write at once. A failed write, a rename's or a read reply's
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
- **Privacy:** transcripts are redacted before writing (bearer tokens,
  `api_key=` pairs, emails, private keys, common token shapes), but pattern
  matching cannot catch everything. DeskPet logs no prompts or transcripts and
  has no telemetry.
- **Format changes** bump `CONVERSATION_VERSION` in `conversation-record.mjs`
  and add one `migrateConversation` step per version, applied on read. New
  optional fields that older readers can ignore stay in version 1.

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
  timeout); on Linux from `/proc/<pid>/stat`; on macOS (not verified on a
  Mac yet) from one `/bin/ps` call (fixed argv, absolute path, 8 s timeout)
  whose start time has one-second resolution, and the boot id from
  `sysctl kern.bootsessionuuid`.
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
| Files under `userData` | Conversations, the process ledger, the pet position, the first-run flag | `src/app/`, `src/desktop/` | Unreadable or damaged files are moved aside or ignored and kept, never deleted; the app starts with defaults |
| Windows and macOS process queries | Verifying recorded PIDs | `src/providers/cursor/process-identity*.mjs` | Blocked or failing queries terminate nothing and keep Continue refused |
| Tray and global shortcuts | Finding Dinosaurio again, the Quick Bubble, History | `src/main/tray.ts`, `src/desktop/shortcut.mjs` | A failed or taken shortcut is logged; the tray still works. Without both, he starts shown |

### What Cursor's ACP does

Labels: **confirmed** by running it on Windows, **documented** only,
**not verified**, **not supported**.

| Capability | Status | What DeskPet does |
|---|---|---|
| `initialize`, auth reuse from `agent login` | Confirmed | Login stays with the CLI; DeskPet stores no token. A second `authenticate` on a live process is not verified, so a re-check starts a new handshake only when no session is open |
| `session/new`, streaming updates | Confirmed | |
| Permission requests for shell commands | Confirmed; `allow-once` ran the command once and `reject-once` did not | Approvals (above). Reads and searches never ask |
| `session/cancel` | Confirmed; updates may still arrive until the prompt returns `cancelled` | Stop. Reusing the process after a cancel is not verified |
| `session/load` | Confirmed | Continue in Cursor, when advertised |
| `session/list` | Advertised and auth-gated; a populated list is not verified | `listSessions` only when advertised and logged in; soft timeout; never merged into History |
| `session/resume`, `session/close` | Not supported | Not called |
| Mid-turn steering | Not verified | Messages queue |
| `session/set_mode` | Not verified | Not used |
| MCP, images | Advertised, not verified | Not used |
| Cursor extensions (`cursor/ask_question`, `cursor/create_plan`) | Documented | Answered `skipped` and `rejected` so the turn does not hang |
| Exit on stdin EOF | Does not exit | The guard and `dispose()` end it |
| Several `agent acp` processes at once | Confirmed by execution on Windows: two sessions in different projects stream at the same time, each in its own process; stopping or ending one leaves the other running; quitting ends both | The app allows two; the check to repeat after related changes is in `docs/agent/verification-matrix.md` |

The CLI is `%LOCALAPPDATA%\cursor-agent\agent.cmd` on Windows and
`~/.local/bin/agent` on macOS and Linux, searched after PATH because an app
started from the Finder gets a short PATH; the macOS and Linux path was not
re-tested. `scripts/probe-session-list.mjs` and
`scripts/probe-concurrent-sessions.mjs` re-check these against a real CLI and
use real Cursor usage.

## Trade-offs that still hold

- **Two sessions at a time.** Two concurrent sessions, one writer per
  project, is enough to supervise work in parallel while keeping processes
  and Cursor usage bounded.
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
