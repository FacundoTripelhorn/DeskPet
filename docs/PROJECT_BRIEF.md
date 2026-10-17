# DeskPet — Project Brief

## Vision

DeskPet is a **local-first desktop AI companion** that controls real coding-agent sessions through a small, original pixel-art creature living on the desktop.

It must feel like a desktop pet, not a normal application with a pet-themed dashboard. The first visible surface is a small, transparent, frameless, draggable pet. Clicking the pet opens a compact floating panel.

DeskPet is a **personal project for one developer**, not a SaaS, enterprise platform or venture-backed product. Optimize for reliability, usability, maintainability and minimal ongoing costs.

## Primary goal

Manage coding agents from one companion interface, using supported subscriptions and official local CLIs where practical, without adding paid model APIs merely for orchestration.

**Cursor Agent CLI via ACP is provider #1.** This is distinct from using the Cursor editor and Cursor Agent to develop DeskPet.

## Integration order

1. Cursor Agent CLI via `agent acp` — **verified spike, and the provider behind the first desktop companion**.
2. Codex CLI / app-server — second candidate, subject to separate feasibility tests.
3. Claude Code — later, subject to supported authentication and product-integration policies.
4. Grok Build via ACP — later local provider candidate.
5. Grok Bot / remote agents — possible future cloud runtime, **not part of the local-first MVP**.

Do not implement multiple adapters before Cursor works end-to-end. Generalize only from observed behavior.

## MVP user experience

On launch:
- Show one animated desktop pet, not a full app window.
- Allow the pet to be dragged.
- Open a small floating panel when the pet is clicked.

In the panel the user should be able to:
- choose a local repository and start a provider session;
- send instructions to a session;
- see incremental model text and meaningful tool/activity events;
- switch between and inspect multiple sessions;
- receive and respond to explicit permission requests;
- stop/interrupt a running turn where supported;
- send an instruction during a running turn **only if that provider supports steering**;
- otherwise queue the instruction and show that it is queued;
- resume previous sessions after application restart where supported;
- see clear disconnected, failed and recovery states.

Multiple **viewable** sessions are in scope; multiple **write-capable** sessions in the same working directory are not safe for MVP.

## Session model

Each DeskPet session should eventually store:
- internal DeskPet session ID;
- provider ID and runtime type;
- local project path;
- external provider session/thread ID, when available;
- normalized state and timestamps;
- message history and meaningful events;
- queued user instructions;
- recovery information and errors.

DeskPet persistence and provider session persistence are different. Never claim provider resume works unless it has actually been tested.

## Normalized events and pet states

The provider adapter translates protocol messages into a small internal event model. Example domain events:

- `run_started`
- `assistant_delta`
- `tool_started`
- `permission_requested`
- `run_completed`
- `run_cancelled`
- `run_failed`
- `provider_disconnected`

The session manager translates those events to UI state. Initial desired states:

- `idle`
- `thinking`
- `working`
- `streaming`
- `awaiting_approval`
- `awaiting_user`
- `queued`
- `completed`
- `interrupted`
- `error`
- `disconnected`

One pet represents **DeskPet as a whole**, not one pet per agent. Sessions needing attention should take visual priority.

**Do not spend LLM tokens to select pet animation states.**

## Provider boundary and capabilities

Provider-specific protocols and authentication must remain behind adapters. The UI must not parse raw ACP, Codex or Claude messages.

Potential capabilities to probe, not assume:

- streaming
- session creation
- resume / load
- cancellation
- mid-run steering
- approvals / permission requests
- tool/activity events

The `SessionManager` decides whether to send immediately, steer, or queue a message. It must not lie to users about unsupported operations.

Keep **provider** (Cursor/Codex/Claude/Grok) separate from **runtime** (local now, optional remote later).

## First technical milestone — Cursor ACP spike (done)

The 2026-10-14 Windows spike is recorded in `docs/TECHNICAL_SPIKE.md`. It verified, on that machine:

1. Cursor CLI can be detected and its version recorded.
2. Official Cursor-owned authentication works.
3. `agent acp` can be launched as a child process.
4. The documented ACP initialization and session negotiation work.
5. A session can be created.
6. The app can send a prompt and consume structured incremental updates.
7. Permission requests can be received and handled conservatively.
8. A running turn can be cancelled.
9. A previous session can be loaded after restarting the child process.
10. Process errors, exits and unsupported features are reported clearly.
11. The test does not modify the application repository unexpectedly.

**Spike deliverables:** `spikes/cursor-acp/README.md`, `spikes/cursor-acp/index.mjs`, `docs/TECHNICAL_SPIKE.md`, and `src/providers/cursor/`.

The report labels results **CONFIRMED BY DOCS**, **CONFIRMED BY EXECUTION**, **NOT VERIFIED**, or **NOT SUPPORTED**.

## Current milestone — first desktop companion

Electron + TypeScript + React, reusing `CursorAdapter` in the main process. The renderer talks only through a narrow IPC bridge.

In this slice the user can:

- see one transparent, frameless, always-on-top Dinosaurio and drag him;
- bring him back from the tray icon or a global shortcut when another window covers him or he is off screen, with his position remembered across restarts;
- click him to open or focus a compact panel, and close that panel without hiding the pet or dropping the in-memory session;
- quit from an obvious control;
- see Cursor CLI availability and auth status;
- type and send right away: the first message opens one Cursor session in General chat (an app-owned folder under `userData`), or in a project folder chosen beforehand;
- send a prompt, watch streamed text and tool activity, and cancel the running turn;
- see working, completed, cancelled, disconnected, and error states driven by normalized events;
- keep conversations locally after a restart, browse them in History, rename or remove DeskPet's copy, and start a new chat without reconnecting Cursor.

Still later: interactive permission approval, Cursor session restore (`session/load`), multiple write-capable sessions, SQLite, and other providers. Dinosaurio's desktop art is the 208×109 pixel-frame set sampled from the concept sheet.

## Security and costs

- Provider authentication stays with the official provider tool.
- No token scraping, credential collection, API key requirement or secret storage in this repo.
- No blanket tool approvals, dangerous shell invocation, or unreviewed writes.
- The project root and allowed working directory must be explicit.
- The desktop renderer does not execute child processes. Cursor ACP stays in the trusted main process behind narrow typed IPC.
- Avoid multi-agent write collisions in the same working directory; separate worktrees may come later.
- `.cursorignore` is defense in depth, **not a security boundary**.
- Check subscription entitlement/usage through supported provider flows; do not promise that every account has free or unlimited usage.

## Technical direction

The shell for this milestone is Electron + TypeScript + React. The Cursor process stays in the main process. React does not spawn the CLI or parse ACP.

Local SQLite is still deferred. Do not persist provider passwords or access tokens.

## Not in the first milestone or initial MVP

- cloud infrastructure or cloud execution;
- account creation, synchronization or payment systems for DeskPet;
- enterprise/team features, microservices or a remote backend;
- voice or complex autonomous pet behavior;
- dozens of animations, full-screen dashboards, roaming pets;
- integration of all agents at once;
- API-based intermediary agent routing;
- concurrent writes to the same repository.

## Definition of Done for the eventual MVP

A user can launch the pet, open its panel, start a local Cursor session, see real progress, receive approvals, interrupt work, switch sessions, close the app, reopen it and recover history or receive an accurate error/recovery explanation.

**Current task is the first desktop slice, not that full MVP.** One in-memory Cursor session and rejected tool permissions remain the session limits. Dinosaurio's frames follow normalized session events.
