# DeskPet

DeskPet is a **local-first desktop AI companion** for controlling real coding-agent sessions through a small, original pixel-art pet rather than a traditional dashboard.

The pet lives in a draggable transparent desktop window. A compact floating panel allows users to chat with agents, monitor real activity, switch sessions, respond to approvals, interrupt work, and recover previous sessions.

**First provider integration:** Cursor Agent CLI via **ACP** (`agent acp`). Cursor is also the development environment, but these are separate roles.

**First milestone:** prove external control of Cursor ACP in a small technical spike. No UI, sprites, Electron, React, database, or multi-provider framework until this spike is evaluated.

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
5. Design the application shell only after the integration has been tested.

## Status

Planning / first-provider feasibility validation. Cursor ACP support is **proposed, not yet verified on the target machine**.
