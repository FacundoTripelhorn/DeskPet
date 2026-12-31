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
session, Continue in Cursor, the attention notes, moving between the chat,
History, Settings and the context menu, the agent guard or the
process ledger.

## Narrow checks by task type

| Task type | Paths | Run |
|---|---|---|
| Cursor provider | `src/providers/cursor/` | `node --test "src/providers/cursor/**/*.test.mjs"` |
| Sessions, controller, storage | `src/app/`, `src/session/` | `node --test "src/app/**/*.test.mjs" "src/session/**/*.test.mjs"` |
| Desktop placement and shortcuts | `src/desktop/` | `node --test "src/desktop/**/*.test.mjs"` |
| Anything a page renders | `src/renderer/`, `src/pet/`, `src/preload/` | `just test`, then `just test-visual` on Windows |
| IPC, CSP or `webPreferences` | `src/app/ipc.mjs`, `src/main/index.ts`, `window-policy.ts` | `just test`: a test fails when the visual harness's copies drift from `src/main/index.ts` or `window-policy.ts` |
| Docs only | `docs/`, `AGENTS.md`, `README.md` | None; check links |

## What only the owner can verify

An agent says "not run" for these and lists the ones a change needs in the PR.

| Check | When it is needed | How |
|---|---|---|
| Visual regression | Anything a page renders | `just test-visual` on Windows; `docs/VISUAL_TESTING.md` |
| A real, logged-in agent CLI | Changes to the adapter, ACP use, approvals, auth or status checks | `npm run dev` on Windows with the CLI signed in (`agent login` or `grok login`). `scripts/probe-agent-cli.mjs` (layout is free; `--handshake` and `--live` need approval), `probe-session-list.mjs` and `probe-concurrent-sessions.mjs` consume account usage: run them only with the owner's approval |
| Transparent window, click-through, dragging, focus, high DPI and several monitors | `src/desktop/`, `src/main/`, pet or bubble layout | "Quick Bubble on a real desktop" and "Global Quick Bubble shortcut" below |
| Dinosaurio does not move when a bubble opens or closes | Pet window geometry | "Dinosaurio does not move: frame recording" below |
| Agent guard and orphan cleanup with a real Cursor CLI | `src/providers/cursor/agent-guard.mjs`, `guarded-process.mjs`, `src/app/process-ownership.mjs`, `process-sweep.mjs`, `process-spawn.mjs` | The end-to-end suite already proves quit, DeskPet ended by PID and the next start's sweep with a stand-in agent process. What is left needs Cursor's own `agent acp`: `docs/design.md`, "Agent processes": end DeskPet from Task Manager mid-turn and check the next start ends what survived, identifying processes by PID only |
| Two concurrent sessions with a real Cursor CLI | `src/app/session-manager.mjs`, the controller's focus and capacity, Active now, End session, per-conversation drafts, "Needs you" in another conversation, the notes under the panel header | The end-to-end suite proves every step below with a stand-in agent process; what only a real run shows is how Cursor itself and the account behave with two sessions (auth, real replies and tool requests, any account limit). `npm run dev` on Windows with `agent login` done, two project folders: start a long reply in each and switch A → B → A in History's Active now (each keeps its own messages, queue and draft; neither stops); Stop and **End session…** each act on one only; a third start at 2/2 is refused with no third `agent acp` and shows the at-capacity note, whose **Show** opens Active now; with one reply running, open a saved conversation in History and **Continue in Cursor**: the reply keeps streaming and Active now shows both; end the background conversation's `agent acp` in Task Manager and check the attention strip names it Disconnected with **Open** (and Failed after a failed turn), ending nothing; a request in the background conversation shows "Needs you · in another conversation" on the pet and in the Quick Bubble; quitting leaves no `agent acp` (`docs/design.md`, "Agent processes") |
| Docked panel on a real desktop | `src/desktop/dock-layout.mjs`, `pet-dock.mjs`, `src/main/panel-place.ts`, the tray | The end-to-end suite docks, undocks and closes the docked panel. On Windows: dock with the taskbar at the bottom and at the side, at 125 % and 150 %, and on a second monitor; the panel fills the work area without covering the taskbar and Dinosaurio stands beside it, clickable; unplug the monitor, hide him, quit and restart: each time he comes back to the spot he had before docking; dragging him while docked does nothing; the tray's **Dock panel to screen edge** / **Undock panel** follow the state |
| Always-on-top and recovery | `src/desktop/presence.mjs`, `pet-visibility.mjs`, `window-watch.mjs`, tray | Cover him with other windows; tray and shortcuts bring him back. `DESKPET_DEBUG_ZORDER=1` logs z-order changes |

### Quick Bubble on a real desktop

Unit and integration tests, a headless check of the built page and a headless Electron start-up cover the Quick Bubble. These need a real Windows desktop:

1. **Open and type.** Click Dinosaurio: the bubble opens beside him with the cursor in the box. Type without clicking again. Esc hides it; open it again and the draft is still there.
2. **Focus.** With another app focused, a summon, a reply preview or a tray action does not steal the keyboard. Only a click on him focuses the bubble. After it closes, the previous app can type again.
3. **Click outside.** A click on the desktop, the taskbar or another window hides the bubble, does not stop a running reply, and still reaches the app clicked.
4. **Click-through.** Around the bubble and Dinosaurio the transparent window passes clicks to what is behind it, while the bubble is open and right after it closes (without moving the mouse first). Dragging him works with the bubble open, and the bubble follows.
5. **Positioning.** Put him at each screen edge and corner, above and just below the taskbar, and beside the left and right edges. The bubble stays on screen, flips below near the top, and its pointer touches him. His window always has room for the bubble, so a transparent part of it can reach past a screen edge or over the neighbouring monitor: check that part does not catch clicks or flicker.
6. **Monitors and DPI.** Repeat on a second monitor and on monitors at different scales (for example 100% and 150%), and drag him across the boundary with the bubble open. Change the scale or unplug a monitor with the bubble open: it re-anchors to him on screen.
7. **Poses.** The bubble is anchored to his idle body. A larger pose (for example the laptop) does not make the pointer look wrong.
8. **Streaming and Stop.** A long reply scrolls and stays readable; **Stop** cancels; Esc does not. **Continue in panel** opens the same conversation with nothing duplicated.
9. **Always-on-top and recovery.** The bubble stays above ordinary windows with him, and the tray icon and the summon shortcut still bring him back.

### Dinosaurio does not move: frame recording

He must not move at all when the Quick Bubble or the reply preview opens or closes. The old jump lasted one or two frames, so check with a recording, not by eye:

1. Install [FFmpeg](https://ffmpeg.org/download.html) so `ffmpeg` and `ffprobe` are on PATH.
2. Start DeskPet, leave Dinosaurio idle, and record 20 seconds at 60 FPS: `ffmpeg -f gdigrab -framerate 60 -i desktop -t 20 -c:v libx264 -qp 0 bubble.mp4`. While it records, open and close the Quick Bubble several times by clicking him and with **Ctrl+Alt+Shift+B**, and open and close the panel from the bubble.
3. Run `node scripts/check-pet-frames.mjs bubble.mp4 --crop X,Y,W,H` with a rectangle around him and the bubble, in recording pixels, leaving out other orange things. It lists every frame where he left his ground line or vanished, and prints "No jumps" otherwise.
4. Repeat with him at the top edge (the bubble opens below him), near a side edge, on a second monitor at a different scale, and while a reply streams.

### Global Quick Bubble shortcut

Unit and integration tests cover it, and it was driven end to end in Electron under a virtual X display (real global hotkey, real windows). These need a real Windows desktop:

1. **Keyboard from another app.** With Notepad or Cursor focused, press **Ctrl+Alt+Shift+B** and type at once without clicking: every character lands in the bubble. Enter sends, Esc closes, and the previous app can type again without a click. Repeat, closing with **Ctrl+Alt+Shift+B** instead: the previous app gets the keyboard back and no unrelated window comes to the front.
2. **Rapid presses.** Tap the shortcut quickly several times, and hold it down. The bubble ends up open or closed, never half open, and Dinosaurio never disappears. Alt+Tab right after opening closes the bubble (blur) without stopping a reply.
3. **Hidden and covered.** Hide him with **Ctrl+Alt+Shift+D**, then press **Ctrl+Alt+Shift+B**: he comes back with the bubble focused. Cover him with another always-on-top window and press it: he comes to the front. **Ctrl+Alt+Shift+D** and **Ctrl+Alt+Shift+H** still do what they did before.
4. **While working.** Start a long reply and queue a message, then open and close the bubble with the shortcut several times. The reply keeps streaming, the queued message still runs, and nothing is duplicated.
5. **Panel.** With the panel open and its box empty, the shortcut switches to the bubble on the same conversation and the panel hides. Type something in the panel and press it: the panel stays, its text is intact with the cursor at the end, and a note explains why. Clear it and press again: it switches.
6. **Focus is not stolen.** Startup, a reply preview, a tray tooltip update and a finished reply do not take the keyboard. Only the shortcut, the tray's **Quick Chat** or a click does.
7. **Conflicts.** Start with `DESKPET_QUICK_BUBBLE_SHORTCUT="Control+Alt+Shift+D"` (logged as a conflict; summon still works), with `off` (nothing registered; the tray tooltip leaves it out), and with a chord another app already uses (logged; DeskPet starts normally). After quitting, the other app can use the chord again.
8. **Click-through, drag, monitors and DPI.** After opening by shortcut, the area around the bubble still passes clicks through, dragging him works, and on a second monitor at a different scale the bubble opens beside him there.
