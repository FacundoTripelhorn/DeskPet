# DeskPet — Technical Decisions

These decisions capture current intent; anything marked *proposed* must be validated before being treated as a fact.

## D-001 — Local-first personal project

**Accepted.** Focus on a usable, reliable one-developer project. No hosted account, server, subscription billing, enterprise features or unnecessary infrastructure for MVP.

## D-002 — Cursor is provider #1

**Accepted.** The 2026-10-14 spike confirmed `agent acp` on this machine: sessions, streaming, shell permission requests, cancellation, and `session/load`. Mid-turn steering was not verified. `session/resume` is not advertised.

Use Cursor Agent CLI via the official ACP endpoint (`agent acp`) to investigate a direct DeskPet ↔ Cursor connection.

Using Cursor Agent to **develop** DeskPet is not the same thing as integrating it **as a provider**.

## D-003 — Validate before selecting the UI shell

**Accepted, and the spike is done.** `spikes/cursor-acp/` was built before the shell. The desktop companion is a later milestone and is allowed to use Electron and React.

## D-004 — Provider-independent session events

**Accepted as design boundary.** Translate raw provider messages to normalized events/states before they reach the future UI. Capability discovery must represent unsupported operations honestly.

## D-005 — Provider-owned authentication

**Accepted.** Use provider-approved login flows, never copy tokens into DeskPet or the repo. The first Cursor test should not require an extra API key.

## D-006 — Explicit, conservative permissions

**Accepted.** No blanket auto-approvals. Unknown shell and write requests are denied. The 2026-10-14 spike client could allow one inspected `git status --short`. That automatic allowance is historical. D-011 is the current rule.

## D-007 — Keep room for multiple providers and runtimes

**Accepted as boundary, not implementation scope.** Codex app-server is a second-provider candidate; Claude Code and Grok Build may follow. Remote agents/Grok Bot are future runtime options.

Do not build a universal abstraction before observing the first real adapter. That adapter is `src/providers/cursor/`.

## D-008 — Application stack

**Accepted for the desktop slice: Electron + TypeScript + React.** SQLite stays deferred. No database, monorepo, or cloud service in this step. The Cursor adapter remains the plain JavaScript module under `src/providers/cursor/`.

## D-009 — Session safety

**Accepted for MVP.** Avoid multiple simultaneous write-capable sessions in the same working directory. Future Git worktrees may enable isolation.

## D-010 — Pet identity

**Accepted.** Dinosaurio is the primary surface. The desktop pet uses 208×109 frames sampled from the approved sheet's 2× pixel grid: light golden-orange fur, softer orange shading, green eyes, a blue collar, and no white fur. Agent state stays idle, working, waiting, completed, or error. Sitting, walking, stretching, grooming, looking around, and sleeping are visual behaviors chosen from that state. Animation is driven by real normalized events, without additional model calls.

## D-011 — Cursor adapter bounds

**Accepted.** `CursorAdapter` is the only provider implementation. It emits normalized events and does not expose raw ACP to a future UI. `steering` stays false until a mid-turn send is tested, so `TurnQueue` holds the next instruction. A cancellation or a failed turn does not start instructions that were waiting. Resume calls `session/load` only when the agent advertises it. A tool update that never sent `session/request_permission` is not an approval. Automatic shell approval is off: DeskPet cannot prove which executable the agent will resolve, so a title, a bare `git` name, or a path is not authorization. `allow-always` is never selected. `--allow-git-status-once` is not accepted. Interactive manual approval is a pending MVP capability. `CursorAdapter` does not implement it, and `manualAllowOnce` is not a working interactive approval flow. `createSession` and `resumeSession` reserve the single write-capable slot synchronously before their first await. An unexpected `agent acp` exit rejects outstanding requests, reports `provider_disconnected`, and does not launch a replacement until the caller creates or resumes a session. One adapter instance keeps a single write-capable session. The desktop shell consumes these normalized events and does not see raw ACP. `getAuthStatus` returns the cached handshake. A second `authenticate` on a live process was not verified. `recheckAuth` repeats the handshake only when no session is open and no turn is running, by stopping that idle process on purpose and starting another in the same directory. An open or busy session keeps its process and its cached auth. `session/prompt` waits for the agent's JSON-RPC result. Its 180s budget is an idle timeout: real session events reset it, and silence reports a stall without killing `agent acp` or ending the session. Cancel remains the way to stop the turn.

## D-013 — Desktop presence and recovery

**Accepted; Windows behavior pending manual checks.** Recovery does not depend on always-on-top. A tray icon (cropped at runtime from `idle-1.png`), the global shortcut Ctrl+Alt+Shift+D (`DESKPET_SUMMON_SHORTCUT`, or `off`), and a second launch all call one main-process summon action. Summon shows, re-places, reasserts always-on-top, and raises the pet window. On an explicit summon it may activate the window. It never restarts the app, the adapter, or the ACP session, and it never minimizes other windows. A failed or conflicting shortcut is logged, and the tray keeps working.

Because `pop-up-menu` keeps him above ordinary windows, he can also be put away without quitting. The tray item **Hide Dinosaurio** (it reads **Show Dinosaurio** while he is hidden) hides the pet window and the panel. The shortcut toggles: hidden, minimized, off-screen, or missing means summon, and otherwise it hides him. Electron and Win32 offer no supported occlusion query for this, so a covered pet counts as shown. Hiding only changes windows and turns off new desktop previews. A reply that finishes while he is hidden is not previewed later. The adapter, the ACP session, a running turn, and the conversation are untouched. Only the summon paths show him again, so display changes and bubble resizes keep the hidden window's bounds current without showing it. The hidden flag is stored in the same position file and defaults to shown. If neither the tray nor the shortcut is available at startup, he is shown anyway.

`src/desktop/` holds the testable parts: geometry, a debounced position file under `userData`, and `PetPresence`. The cat's frame position is the anchor. The window is laid out around it, so the speech bubble never moves him. The bubble shifts sideways, or goes below him, to stay on screen. The idle opaque footprint (`CAT_BODY`) must stay inside the usable screen; transparent margins may hang past an edge. Display add, remove, and metrics events re-place him from the remembered spot. A missing monitor moves him to the same relative spot on the nearest remaining one, and he returns when it comes back.

Always-on-top level: on Windows, Electron 38 maps every level except `normal` to one `HWND_TOPMOST` band. `floating` through `status` also call `SetWindowPos` to insert the window right behind `Shell_TrayWnd` when always-on-top is set and on every activation, and Win32 drops a window out of the topmost band when it is inserted after a non-topmost window. On Windows DeskPet uses `pop-up-menu`, the first level without that step. It is not a higher band there. Other platforms keep `floating`. This is the leading hypothesis for the reported covering and has not been reproduced on Windows. `DESKPET_TOPMOST_LEVEL` and `DESKPET_DEBUG_ZORDER=1` exist to check it. A focus, blur, show, or passthrough event that finds the topmost style gone logs it and reasserts it once. Nothing polls, and nothing loops on z-order.

## D-012 — Desktop companion bounds

**Accepted for this slice.** `CursorAdapter` runs only in Electron's main process. The renderer has `contextIsolation`, no Node integration, and a sandboxed preload that exposes a fixed IPC surface. The page cannot spawn the CLI, choose an arbitrary shell command, or receive auth secrets. One write-capable session is open at a time; `sessions` is a list so switching can be added later, and this slice does not open a second one. Closing the panel hides that window and leaves the adapter running. Quitting disposes it. Tool permissions stay on the adapter's default reject path. The UI says when a permission was requested and rejected, and it does not claim the selected folder confines the agent. Dinosaurio is drawn from those pixel frames. Changing frames does not move or resize the pet window. Check Cursor re-reads login after an external `agent login` only while no session is open, and it does not change the project folder or restart a running turn. The panel stores the session as structured messages: a user message is the instruction forwarded to Cursor, including line breaks and the full validated prompt. Assistant text is appended from normalized deltas onto one streaming message and redacted across chunk boundaries, so a secret split between deltas is not shown in the conversation or the desktop preview. Closing the panel keeps those messages. A desktop preview, when enabled, is a short wrapped excerpt of a completed assistant message and is not shown while the panel is open. The excerpt does not replace the stored message. The conversation wraps long lines and scrolls, so a bubble is not clipped in a way that drops text. Window transparency, dragging, and a real Cursor login still have to be checked on Windows.

## D-014 — Instant chat: lazy session and General chat

**Accepted for Issue #7 phase 1.** The panel opens to a usable composer. Opening the panel does not start `agent acp`. The first message of a conversation starts its single Cursor session through the same `CursorAdapter`: resolve the context, check the CLI and login, `session/new`, then submit the original validated text once through `TurnQueue`. Session init stays separate from message submit. Every caller during setup shares one pending init, so concurrent first messages, a retry, or `createSession` cannot open a second session, and their messages go out in arrival order. A message waiting for setup is `pending` in the conversation. If setup fails it is removed, the error is marked unsent so the panel puts the draft back, no session is recorded, and the phase stays where it was; Dinosaurio does not show work that Cursor never started. A retry after a failed login re-runs the handshake instead of trusting the cached result. Without a project, the working directory is `<userData>/general-chat`, created on demand and used as its canonical absolute path. There is no fallback to a temp dir or the app folder. It is the ACP `cwd`, not a sandbox, and the permission policy is unchanged. A project conversation uses a folder the user picked in the main-process dialog. Once a conversation has, or is getting, a session, its context cannot change. **New conversation** is the explicit step: it is refused while setup, a turn, or a queued instruction is pending; otherwise it saves the current conversation to History, opens an empty one with a new DeskPet id, and disposes the idle adapter. The next message starts a fresh Cursor session in the chosen context and never reuses the previous provider session id. An empty draft is reused, so repeated clicks add no records. A disconnected conversation stays readable and is not silently replaced. `session/set_mode` is not used because it was not tested. `session/list` and `session/load` from the UI remain phase 3.

## D-015 — Local conversation history

**Accepted for Issue #7 phase 2.** Conversations are JSON files under `<userData>/conversations/`, versioned, written through a temp file and rename, and serialized. Streaming deltas are batched (about once a second); a completed, cancelled, or failed reply, a disconnect, a rename, New conversation, and quit flush immediately. The store never talks to Cursor. A local conversation (DeskPet id, title, provider `"cursor"`, optional `providerSessionId`, context, timestamps, redacted messages, `active` | `ended` | `interrupted`) is distinct from a live ACP session. The UI keeps three states: the displayed conversation, the active provider conversation, and the persisted records. Browsing History never disconnects the live session or interrupts a turn. An old conversation is read-only unless its original session is still live in memory; this slice never calls `session/load` and never pretends Cursor remembers it. Startup loads the index only. Titles come from the first user message and can be renamed; there is no model call. Removing a conversation deletes only DeskPet's copy, and only after the user confirms; startup and save never delete conversations to make room. The file on disk is the complete transcript in send order. The live panel may keep a recent window in memory so snapshots and streamed tokens stay small; saves merge that window into the stored file by message id and never replace history with a truncated snapshot. There is no silent message-count cap. A write that would exceed the per-file size limit is refused, the previous file is kept, and the panel shows the save-failure notice. Per-message text is still bounded. Writes never block rendering. A failed write keeps the in-memory conversation and shows a short notice. Pattern-based redaction is applied before disk; transcripts can still contain sensitive text. Format and migration: [docs/CONVERSATION_STORAGE.md](CONVERSATION_STORAGE.md).
