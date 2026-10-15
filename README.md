# DeskPet

DeskPet is a **local-first desktop AI companion** for controlling real coding-agent sessions through a small, original pixel-art pet rather than a traditional dashboard.

The pet lives in a draggable transparent desktop window. A compact floating panel allows users to chat with agents, monitor real activity, switch sessions, respond to approvals, interrupt work, and recover previous sessions.

**First provider integration:** Cursor Agent CLI via **ACP** (`agent acp`). Cursor is also the development environment, but these are separate roles.

**First milestone:** Cursor ACP is verified on this machine. The provider code is `src/providers/cursor/`. No UI, sprites, Electron, React, database, or second provider yet.

## Project context

- [Product scope and constraints](docs/PROJECT_BRIEF.md)
- [First character: Dinosaurio](docs/DINOSAURIO.md)
- [Architecture decisions](docs/DECISIONS.md)

## Principles

- Personal project; avoid enterprise or SaaS complexity.
- Local execution first, with room for optional cloud runtimes later.
- Use official provider authentication; no credential harvesting or mandatory additional paid API.
- Treat provider capabilities as features to test, not assumptions.
- Derive pet animations from real session events; do not call an LLM to animate.
- Never approve arbitrary shell commands or writes without clear authorization.

## Development workflow

1. Keep this initial documentation as a clean Git baseline.
2. Open the repository in Cursor.
3. Run the separate `CURSOR_ACP_SPIKE_PROMPT.md` in Cursor Agent.
4. Review `docs/TECHNICAL_SPIKE.md` and the resulting `spikes/cursor-acp/` implementation.
5. Use `src/providers/cursor/` for session control. Design the application shell only when that adapter is the integration path you want to build on.

## Status

Cursor ACP was verified on Windows on 2026-10-14. See [the spike report](docs/TECHNICAL_SPIKE.md). `CursorAdapter` speaks ACP and emits normalized events. Steering is not available, so a second instruction waits in `TurnQueue`. Cancelling or failing the current turn does not start that waiting instruction. Shell permissions are rejected automatically. A command name or path is not proof of a trusted Git executable, and `allow-always` is never selected. Interactive manual approval is a pending MVP capability; `CursorAdapter` does not implement it. File reads that never ask for permission are not treated as approvals.
