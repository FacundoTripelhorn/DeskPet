# Repository map

Where things live, by the kind of task. Read this before searching the code.
How the pieces work together is in `docs/design.md`.

## Layout

| Path | What lives there |
|---|---|
| `src/main/` | Electron entry point: windows, IPC wiring, tray, app lifecycle |
| `src/app/` | Main-process logic: controller, session manager, conversation runtimes, conversation store, IPC routes and validation |
| `src/providers/cursor/` | The Cursor provider: adapter, ACP connection, permissions and approvals, agent guard |
| `src/session/` | The turn queue (one instruction at a time per session) |
| `src/desktop/` | Pet window geometry, position file, presence (show, hide, summon), global shortcuts, renderer URL trust, project folder dialog |
| `src/pet/` | Dinosaurio's sprite catalog, player, frames (`src/pet/sprites/dinosaurio/`) and faces (`src/pet/portraits/`), built from `docs/design/dinosaurio/` by `scripts/build-dinosaurio.mjs` |
| `src/preload/` | The sandboxed preloads: the fixed IPC surface of each window |
| `src/renderer/` | React pages: pet window, Quick Bubble, panel; styles and `--dp-*` tokens |
| `scripts/` | Build and dev scripts, real-CLI probes, the frame-jump checker, the Dinosaurio art build |
| `tests/visual/` | Visual regression suite: Playwright specs, test-only Electron harness, fixtures, Windows baselines |
| `tests/e2e/` | End-to-end suite: Playwright specs against the real app, its fixture (temporary profile, folder dialog answer, process checks), and the stand-in for `agent acp` that runs as its own process |
| `tests/design/` | Tests of the design prototype (`docs/design/prototype.html`), driven in a headless system Chromium, and of the approved Dinosaurio art (`docs/design/dinosaurio/`) |
| `tests/support/` | Shared test helpers: a headless system Chromium over the DevTools protocol; the production IPC routes read from source, with the shared channel and action names resolved |
| `spikes/cursor-acp/` | The original Cursor ACP spike client |
| `docs/` | `design.md`, `interface.md` and its `design/` reference (with the approved Dinosaurio art in `design/dinosaurio/`), the sprite guide, the visual testing guide |
| `.github/workflows/` | `ci.yml` (shared checks in one Linux job) and `windows.yml` (Windows test, visual and end-to-end jobs) |

Unit tests sit next to the code they test as `*.test.mjs`. The design prototype is not code `npm test` reaches, so its tests are in `tests/design/`.

## Start here by task type

### Talking to Cursor (ACP)

| What | Where |
|---|---|
| Adapter: sessions, prompts, cancel, load, list, normalized events | `src/providers/cursor/adapter.mjs`, `adapter-sessions.mjs` (open, restore, list, prompt), `adapter-protocol.mjs` (handshake and the agent's own messages), `adapter-permissions.mjs` (permission requests), `adapter-events.mjs` (the event stream), `events.mjs` |
| JSON-RPC over stdio, timeouts, process end | `src/providers/cursor/connection.mjs`, `acp-request.mjs` (one waiting request and its timer), `acp-child.mjs` (listeners on the agent process), `acp-stop.mjs` (bounded stop waits), `acp-errors.mjs` (failure kinds and redaction) |
| Finding and launching `agent` | `src/providers/cursor/launch.mjs` |
| Permission policy and one-time approvals | `src/providers/cursor/permissions.mjs`, `approvals.mjs` |
| Agent guard and the process it wraps | `src/providers/cursor/agent-guard.mjs` (the guard process's entry), `guard-options.mjs` (its command line), `guard-runner.mjs` (its state machine), `guard-protocol.mjs` (the control messages both sides share), `guarded-process.mjs` (startup handshake), `guard-handle.mjs` (exit and kill), `process-identity.mjs` (is this PID still ours, and ending it), `process-facts.mjs` (what one process looks like), `process-query.mjs` (the Linux and Windows process queries) |
| Test doubles; helpers for the tests against real processes (the process-query warm-up and timings, the ownership tests' temporary ledger folder); a conversation store whose writes fail as a full disk does | `src/app/fake-cursor-agent.mjs`, `concurrent-fixture.mjs`, `process-ownership-fixture.mjs`, `write-failure-fixture.mjs`, `src/providers/cursor/test-fixtures/` (`real-process-query.mjs`) |

### Sessions and conversations

| What | Where |
|---|---|
| Controller: focus, panel and bubble state, snapshot; its fixed messages; the at-capacity flag; the surfaces an action names | `src/app/controller.mjs`, `controller-snapshot.mjs` (the snapshot, History rows, unread summary), `controller-context.mjs` (the folder shown, inherited and switched), `resume-availability.mjs` (whether Continue can run), `controller-continue.mjs` and `continue-restore.mjs` (Continue in Cursor), `controller-start.mjs` (starting a session and the first message), `controller-history.mjs` (loading History, showing, renaming and removing a saved conversation, the could-not-save notice), `controller-reads.mjs` (marking replies read and the History writes Continue and Quit wait for), `controller-actions.mjs` (send, Stop, End session and dismissing a failed start on the conversation shown), `controller-approvals.mjs` (Review, the cards on screen and the person's answer), `controller-status.mjs` (the CLI and login state, Check again, the failure log), `controller-runtimes.mjs` (creating and tracking runtimes, what focus can move to), `controller-surfaces.mjs` (panel, Quick Bubble, Dinosaurio and the reply preview), `controller-shutdown.mjs` (Quit), `controller-first-run.mjs` (the optional first-run help), `controller-options.mjs` (the controller's options and defaults), `manager-views.mjs` (a runtime as the session manager sees it), `controller-messages.mjs`, `capacity-refusal.mjs`, `surface.mjs` |
| Session limit, workspace locks, process registry, when a process counts as gone | `src/app/session-manager.mjs`, `start-refusal.mjs` (why a start is refused), `session-limits.mjs`, `workspace-locks.mjs`, `process-tracker.mjs` (the process registry), `process-gone.mjs`, `recovery-gate.mjs` (startup sweep and lifecycle queue), `status-probe.mjs` (Check again) |
| Live conversation rows and their status names (the renderer types a row's status from them, checked in `src/renderer/live-status.check.ts`), failed starts kept for a retry, the folder of each start attempt | `src/app/live-rows.mjs`, `live-status.mjs`, `failed-starts.mjs`, `start-attempts.mjs` |
| One live conversation: queue, messages, approvals | `src/app/conversation-runtime.mjs`, `runtime-messages.mjs` (the live message window and its steps), `runtime-approvals.mjs` (permission requests and decisions), `runtime-diagnostics.mjs` (fixed failure messages), `runtime-events.mjs` (following the adapter's events), `runtime-prompts.mjs` (sending and queueing), `runtime-reads.mjs` (unread replies and confirmed reads), `runtime-records.mjs` (the saved copy and session binding), `runtime-hooks.mjs` (what it reports to the controller), `src/session/turn-queue.mjs` |
| Saved conversations (format, migration, recovery, atomic writes, the read-only looks at a file while History loads) | `src/app/conversation-store.mjs`, `conversation-load.mjs` (reading History at startup and one file), `conversation-writes.mjs` (writing files and the index), `conversation-edits.mjs` (rename, mark as read, remove), `conversation-record.mjs` (format and validation), `conversation-status.mjs` (conversation, message and step states), `conversation-summary.mjs` (the index), `conversation-transcript.mjs` (migration, merge, revival), `conversation-files.mjs`, `conversation-peek.mjs` |
| Process ledger and startup sweep | `src/app/process-ownership.mjs`, `process-ledger.mjs` (format and atomic file), `process-sweep.mjs` (ending earlier runs' processes), `process-spawn.mjs` (starting and recording `agent acp`), `ledger-evidence.mjs` (corrupt-ledger evidence) |
| General chat folder, a session's start context, and the context kinds both sides share | `src/app/general-chat.mjs`, `context-kind.mjs` |
| Redaction and hidden characters | `src/app/text.mjs`, `hidden-characters.mjs` |

### IPC and security

| What | Where |
|---|---|
| Routes, sender checks, payload validation; the IPC action names (`IpcAction`) | `src/app/ipc.mjs`, `validate.mjs`; `ipc-actions.mjs` |
| Preloads and the bridge types the pages see | `src/preload/pet.ts`, `panel.ts`, `src/renderer/bridge.ts` |
| IPC channel names (`IpcChannel`) the preloads and main share, every one of them (pure, so a preload can bundle it) | `src/desktop/ipc-channels.mjs` |
| Which renderer URLs are trusted | `src/desktop/renderer-trust.mjs` |
| CSP, always-on-top level | `src/main/window-policy.ts` |
| `webPreferences` | `src/main/index.ts` |

### Desktop presence

| What | Where |
|---|---|
| Window and bubble geometry, placement on screens | `src/desktop/geometry.mjs` (sizes, rectangles, displays), `window-layout.mjs` (bubbles and panel around the cat), `dock-layout.mjs` (the docked panel and his seat beside it), `placement.mjs` (first-run and remembered spot); `src/main/panel-place.ts` puts the panel window there |
| Show, hide, summon, remembered position | `src/desktop/presence.mjs`, `pet-visibility.mjs` (hide, summon), `pet-placement.mjs` (where he is), `pet-dock.mjs` (docking moves him without saving that spot), `pet-window-layout.mjs`, `window-watch.mjs` (always-on-top and display events), `position-store.mjs` |
| Global shortcuts | `src/desktop/shortcut.mjs` (environment values, registration), `accelerator.mjs` (chords from key presses, checks, labels, reserved per platform), `shortcut-registry.mjs` (what is registered, changes with rollback, recording), `quick-bubble-shortcut.mjs`; Settings side: `src/app/controller-shortcuts.mjs`, `src/renderer/ShortcutSettings.tsx` |
| Project folder dialog and where it opens | `src/desktop/directory-picker.mjs` |
| Tray | `src/main/tray.ts` |

### Interface

| What | Where |
|---|---|
| Colour, type and spacing tokens | `src/renderer/tokens.css` |
| Component styles: `styles.css` imports one file per feature, in cascade order | `src/renderer/styles.css`, `src/renderer/styles/` |
| Panel, its header, Quick Bubble, History, settings, approval card | `src/renderer/panel-main.tsx`, `panel-view.mjs` (which view shows, and what Escape closes), `use-panel-commands.ts` (keys and commands from the tray, Quick Bubble and desktop), `use-approval-cards.ts` (revealing and reporting approval cards), `PanelHeader.tsx`, `QuickBubble.tsx`, `HistoryPanel.tsx` with `HistoryRow.tsx` and `history-palette.mjs` (search, chips, day groups), `PanelSettings.tsx`, `PermissionCard.tsx` |
| Pet page and Dinosaurio | `src/renderer/pet-main.tsx`, `DesktopBubble.tsx` with `desktop-bubble.mjs` (which desktop bubble shows), `use-pet-layout.ts`, `use-badge-anchor.ts`, `Dinosaurio.tsx`, `src/pet/` |
| Several live conversations: Active now, End session (History row and header menu), per-conversation drafts, the notes under the panel header ("Needs you" elsewhere, attention, at capacity, Couldn't start) | `src/renderer/ActiveNow.tsx`, `active-now.mjs`, `EndSession.tsx`, `SessionMenu.tsx`, `menu-keys.mjs`, `drafts.mjs`, `use-conversation-draft.ts`, `AttentionStrips.tsx`, `PanelStrips.tsx`, `attention.mjs` |
| Visual tests and baselines | `tests/visual/specs/`, `tests/visual/__screenshots__/win32/` |
