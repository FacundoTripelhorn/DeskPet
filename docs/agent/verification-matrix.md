# Verification matrix

Which checks to run for which kind of change. CI runs the full set on every
PR (`ci.yml` on Linux, `windows.yml` on Windows); this page says what to run
while working and what CI cannot prove.

## Default order

| Step | Command | When |
|---|---|---|
| Install | `npm ci` | After a clone or a `package-lock.json` change |
| Electron binary | `npx --no install-electron` | After `npm ci` in CI. Locally optional: the first run of Electron downloads it |
| Types | `just check` (ESLint and the type check; there is no formatter yet) | Every change |
| Tests | `just test` (`node --test`, no Cursor; the agent-guard test also runs Electron's binary as Node, and fails in CI without it) | Every change |
| Build | `just build` | Changes to `scripts/build.mjs`, `scripts/bundle.mjs`, `vite.config.ts`, `src/main/`, `src/preload/` |

The same unit tests also run on Windows in `windows.yml`. Tests that depend on
the platform (process identity, paths, the agent guard) run there for real.

`windows.yml` also runs the end-to-end suite (`just test-e2e`, `tests/e2e/`):
the real app, built, driven through its own windows, against a stand-in for
`agent acp` that runs as its own process (no Cursor CLI, login or network).
Locally it runs on Windows, or on Linux under `xvfb-run`. Run it for changes to
the session manager, the controller's focus and capacity, Active now, End
session, Continue in Cursor, the attention notes, the agent guard or the
process ledger.

## Narrow checks by task type

| Task type | Paths | Run |
|---|---|---|
| Cursor provider | `src/providers/cursor/` | `node --test "src/providers/cursor/**/*.test.mjs"` |
| Sessions, controller, storage | `src/app/`, `src/session/` | `node --test "src/app/**/*.test.mjs" "src/session/**/*.test.mjs"` |
| Desktop placement and shortcuts | `src/desktop/` | `node --test "src/desktop/**/*.test.mjs"` |
| Anything a page renders | `src/renderer/`, `src/pet/`, `src/preload/` | `just test`, then `just test-visual` on Windows |
| IPC, CSP or `webPreferences` | `src/app/ipc.mjs`, `src/main/index.ts` | `just test`: a test fails when the visual harness's copies drift from `src/main/index.ts` |
| Docs only | `docs/`, `AGENTS.md`, `README.md` | None; check links |

## What only the owner can verify

An agent says "not run" for these and lists the ones a change needs in the PR.

| Check | When it is needed | How |
|---|---|---|
| Visual regression | Anything a page renders | `just test-visual` on Windows; `docs/VISUAL_TESTING.md` |
| A real, logged-in Cursor CLI | Changes to the adapter, ACP use, approvals, auth or status checks | `npm run dev` on Windows with `agent login` done. Probes in `scripts/probe-*.mjs` consume Cursor usage: run them only with the owner's approval |
| Transparent window, click-through, dragging, focus, high DPI and several monitors | `src/desktop/`, `src/main/`, pet or bubble layout | The Quick Bubble and shortcut checklists in `README.md` ("Limitations") |
| Dinosaurio does not move when a bubble opens or closes | Pet window geometry | The recording and `scripts/check-pet-frames.mjs` steps in `README.md` ("Limitations") |
| Agent guard and orphan cleanup with a real Cursor CLI | `src/providers/cursor/agent-guard.mjs`, `guarded-process.mjs`, `src/app/process-ownership.mjs` | The end-to-end suite already proves quit, DeskPet ended by PID and the next start's sweep with a stand-in agent process. What is left needs Cursor's own `agent acp`: `docs/design.md`, "Agent processes": end DeskPet from Task Manager mid-turn and check the next start ends what survived, identifying processes by PID only |
| Two concurrent sessions with a real Cursor CLI | `src/app/session-manager.mjs`, the controller's focus and capacity, Active now, End session, per-conversation drafts, "Needs you" in another conversation, the notes under the panel header | The end-to-end suite proves every step below with a stand-in agent process; what only a real run shows is how Cursor itself and the account behave with two sessions (auth, real replies and tool requests, any account limit). `npm run dev` on Windows with `agent login` done, two project folders: start a long reply in each and switch A → B → A in History's Active now (each keeps its own messages, queue and draft; neither stops); Stop and **End session…** each act on one only; a third start at 2/2 is refused with no third `agent acp` and shows the at-capacity note, whose **Show** opens Active now; with one reply running, open a saved conversation in History and **Continue in Cursor**: the reply keeps streaming and Active now shows both; end the background conversation's `agent acp` in Task Manager and check the attention strip names it Disconnected with **Open** (and Failed after a failed turn), ending nothing; a request in the background conversation shows "Needs you · in another conversation" on the pet and in the Quick Bubble; quitting leaves no `agent acp` (`docs/design.md`, "Agent processes") |
| Always-on-top and recovery | `src/desktop/presence.mjs`, tray | Cover him with other windows; tray and shortcuts bring him back. `DESKPET_DEBUG_ZORDER=1` logs z-order changes |
