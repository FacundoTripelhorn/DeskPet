# DeskPet

DeskPet is a **local-first desktop AI companion** for controlling real coding-agent sessions through a small, original pixel-art pet rather than a traditional dashboard.

The pet lives in a draggable transparent desktop window. A compact floating panel lets you point Dinosaurio at one local project, send a prompt to Cursor, and watch the real session.

**First provider integration:** Cursor Agent CLI via **ACP** (`agent acp`). Cursor is also the development environment, but these are separate roles.

**Current milestone:** a first desktop companion. Electron hosts the existing `src/providers/cursor/` adapter in the main process. React renders Dinosaurio and a compact panel. There is still no database, no second provider, and no interactive tool approval.

## Project context

- [Product scope and constraints](docs/PROJECT_BRIEF.md)
- [First character: Dinosaurio](docs/DINOSAURIO.md)
- [Architecture decisions](docs/DECISIONS.md)
- [Cursor ACP spike record](docs/TECHNICAL_SPIKE.md)

## Principles

- Personal project; avoid enterprise or SaaS complexity.
- Local execution first, with room for optional cloud runtimes later.
- Use official provider authentication; no credential harvesting or mandatory additional paid API.
- Treat provider capabilities as features to test, not assumptions.
- Derive pet animations from real session events; do not call an LLM to animate.
- Never approve arbitrary shell commands or writes without clear authorization.

## Run on Windows

DeskPet targets a Windows desktop. This repository's cloud checks run on Linux and do not prove the transparent window, drag behavior, or a logged-in Cursor CLI.

1. Install [Node.js 22 or newer](https://nodejs.org/).
2. Install the [Cursor CLI](https://cursor.com/docs/cli/installation) and log in with `agent login`. `agent status` should show a signed-in account. DeskPet does not read or store that credential.
3. In PowerShell, from this repository:

```powershell
npm install
npm test
npm run dev
```

`npm run dev` starts the Vite renderer and Electron. Dinosaurio appears as a small frameless window. Drag him by the cat. Click him to open the panel. Choose a project folder, create one Cursor session, and send a prompt. Cancel stops the running turn. Close hides the panel and leaves the session in memory. **Quit DeskPet** stops the Cursor process and exits.

To run a production build of the same local app:

```powershell
npm start
```

There is no installer in this milestone.

`npm test` runs the Cursor adapter tests and the desktop controller tests. It does not launch Electron or contact Cursor.

## What you should see

- Dinosaurio is temporary original pixel art of a blond/golden cat. It is not the final sprite. Reference photos come later.
- Idle, working, waiting for permission, completed, and error follow normalized session events. Nothing animates as if the agent were working unless a real event says so.
- The panel shows Cursor CLI availability, login status, streamed assistant text, and tool activity.
- A second prompt during a turn is queued. Mid-turn steering was not verified.
- Permission requests are rejected, with an explanation. Some agent reads can still run without a prompt, including outside the selected folder.

## Limitations

- One in-memory Cursor session. Closing the panel does not end it. Quitting does. Nothing is restored after restart.
- Shell commands, writes, and other tool permissions are rejected. Interactive approval is not implemented. `allow-always` is never selected.
- The selected folder is the session working directory. It is not a confinement boundary.
- Codex, Claude, and Grok are not connected. There is no database, cloud service, or auto-update.
- The Linux/macOS `agent` launch path from the spike was not re-tested here.

## Status

Cursor ACP was verified on Windows on 2026-10-14. See [the spike report](docs/TECHNICAL_SPIKE.md). The desktop shell reuses `CursorAdapter` and does not speak ACP itself. Steering is not available, so a second instruction waits in `TurnQueue`. Cancelling or failing the current turn does not start that waiting instruction. Shell permissions are rejected automatically. Interactive manual approval is still a later milestone.
