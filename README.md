# DeskPet

DeskPet is a **local-first desktop AI companion** for controlling real coding-agent sessions through a small, original pixel-art pet rather than a traditional dashboard.

The pet lives in a draggable transparent desktop window. Click him, type, and send: a compact floating panel talks to Cursor right away in General chat, or in a project folder you pick, and shows the real session.

**First provider integration:** Cursor Agent CLI via **ACP** (`agent acp`). Cursor is also the development environment, but these are separate roles.

**Current milestone:** a first desktop companion. Electron hosts the existing `src/providers/cursor/` adapter in the main process. React renders Dinosaurio and a compact panel. There is still no database and no second provider.

## Project context

- [Rules for working on DeskPet](AGENTS.md)
- [How DeskPet works, and why](docs/design.md): scope, sessions, approvals, conversation storage, agent processes, what Cursor's ACP does
- [Interface design (Hearth Balloon)](docs/interface.md)
- [First character: Dinosaurio](docs/DINOSAURIO.md)
- [Visual regression tests](docs/VISUAL_TESTING.md)

## Principles

- Personal project; avoid enterprise or SaaS complexity.
- Local execution first, with room for optional cloud runtimes later.
- Use official provider authentication; no credential harvesting or mandatory additional paid API.
- Treat provider capabilities as features to test, not assumptions.
- Derive pet animations from real session events; do not call an LLM to animate.
- Never approve arbitrary shell commands or writes without clear authorization.

## Run on Windows

DeskPet targets a Windows desktop. This repository's cloud checks run on Linux and do not prove the transparent window, drag behavior, or a logged-in Cursor CLI.

1. Install [Node.js 22.12 or newer](https://nodejs.org/). The locked Vite 8.4.0 and `@vitejs/plugin-react` 6.3.0 releases require `^20.19.0 || >=22.12.0`. DeskPet stays on the Node.js 22 line, so 22.12.0 is the minimum.
2. Install the [Cursor CLI](https://cursor.com/docs/cli/installation) and log in with `agent login`. `agent status` should show a signed-in account. DeskPet does not read or store that credential. If your first message says Cursor is not logged in, run `agent login`, then press **Send** again or click **Check Cursor**. Your message stays in the composer. That rechecks login without restarting the app or changing the conversation's folder.
3. In PowerShell, from this repository:

```powershell
npm install
npm test
npm run dev
```

`npm install` does not download Electron's binary: the first `npm run dev` does, or run `npx --no install-electron` to fetch it up front. `npm run dev` starts the Vite renderer and Electron. Dinosaurio appears as a small frameless window. Drag him by the cat. Click him to open the panel, type a message, and send it. The first message starts one Cursor session; later messages stay in it. Cancel stops the running turn. Close hides the panel and leaves the session in memory. **Quit DeskPet** stops the Cursor process and exits.

## General chat and project conversations

A new conversation is **General chat**. Its Cursor working directory is `general-chat` under Electron's `userData` folder (`%APPDATA%\deskpet\general-chat` on Windows). DeskPet creates it on the first message. That folder is only the `cwd` that ACP requires. It is not a sandbox or a confinement boundary: Cursor tools can still read outside it, and the same permission policy applies (tool permissions are rejected, nothing is approved automatically).

Before the first message, **Use a project folder** picks a folder for a project conversation. The panel shows `Project: <folder name>` next to the composer, and **General chat** switches back. Once a conversation has a Cursor session, its context is fixed. To talk in a different context, or to start over, click **New conversation** or pick the other context. An empty conversation opens, without asking, even during a reply; the one you were in keeps its session and its reply in History's **Active now**, and **End session…** there stops its `agent acp` process. The next message starts a new session in the chosen context. Repeated clicks on an empty chat do not add extra records.

To run a production build of the same local app:

```powershell
npm start
```

There is no installer in this milestone.

`npm test` runs the Cursor adapter tests, the desktop controller tests, the conversation-history tests, and the pet placement and recovery tests with synthetic displays. It does not launch Electron or contact Cursor.

`npm run test:visual` renders the real panel and Quick Bubble in a test-only Electron harness on Windows and compares them with the reviewed screenshots in `tests/visual/__screenshots__`. It uses fixture conversations in a temporary profile and never starts Cursor. See [docs/VISUAL_TESTING.md](docs/VISUAL_TESTING.md) for how to read a failure and how to accept an intended change.

## Find Dinosaurio again

Dinosaurio stays out of the taskbar. If another window covers him, or he ends up off screen, use one of these:

- **Tray icon** (his head, in the notification area). Left-click it, or choose **Bring Dinosaurio to Front**. The menu also has **Hide Dinosaurio** (it reads **Show Dinosaurio** while he is hidden), **Quick Chat** (opens the Quick Bubble, ready to type), **Open Conversation**, **Reset Dinosaurio Position** (bottom-right of the primary screen), and **Quit DeskPet**. Windows may put new tray icons in the overflow (^) area first; you can drag him out onto the taskbar.
- **Ctrl+Alt+Shift+D** from any app shows or hides him. If he is hidden, minimized, or off screen, it brings him back exactly like the tray does. If he is shown, it hides him. Windows has no supported way to ask whether another window covers him, so a covered Dinosaurio counts as shown: the first press hides him and the second brings him to the front. The tray's **Bring Dinosaurio to Front** raises him in one step. To use another shortcut, set `DESKPET_SUMMON_SHORTCUT` to an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator) before starting, for example `$env:DESKPET_SUMMON_SHORTCUT="Control+Alt+Shift+K"; npm run dev`. Set it to `off` to turn the shortcut off. If another app already owns the shortcut, DeskPet logs that and the tray icon still works.
- **Message composer:** Enter sends, Shift+Enter inserts a new line; Ctrl+Enter remains supported. The context chip lets you select General or open a project folder. Switching context after a Cursor session started opens a new conversation in the other context without asking; the previous one keeps running, and its messages remain in local History. Messages waiting behind the active Cursor turn have a working **Remove** control that cannot retract a message once Cursor has started it.
- **Quick Bubble shortcut:** **Ctrl+Alt+Shift+B** from any app opens the Quick Bubble on the current conversation with the cursor in its box, so you can type, press Enter, and press Esc to get back to work. If Dinosaurio is hidden, minimized, covered, or off screen, it brings him back first; it never hides him. Pressing it again closes the bubble, like Esc. Neither stops a running reply, removes queued messages, or throws away what you typed in the bubble. If the conversation panel is open, it switches to the bubble on the same conversation, unless the panel's box holds a message you have not sent: then the panel stays, the cursor goes to the end of that message, and a note says to send or clear it first. To customize or disable it use `DESKPET_QUICK_BUBBLE_SHORTCUT` with an Electron accelerator or `off`. It is never registered over the summon or History shortcut; if it names the same keys, or another app owns it, DeskPet logs that and clicking Dinosaurio or the tray's **Quick Chat** still works. The tray tooltip shows the shortcuts that are active.
- **History shortcut:** **Ctrl+Alt+Shift+H** from any app summons Dinosaurio and opens the chat directly in History, even if he was hidden. Inside the open chat, **Ctrl+K** opens History without taking over that common shortcut in Cursor, browsers, or other applications. To customize or disable the global shortcut use `DESKPET_HISTORY_SHORTCUT` with an Electron accelerator or `off`. If the global shortcut is in use, the tray's **Open Conversation** still works.
- **Start DeskPet again.** A second launch summons the running Dinosaurio instead of opening another one.

Bringing him back does not restart DeskPet, Cursor, or the session, and it does not minimize your other windows. If his spot is no longer on any screen, he moves to the screen with the mouse pointer.

Hiding him puts away Dinosaurio, his speech bubble, and the conversation panel. DeskPet keeps running in the tray. The Cursor session, a running turn, and the conversation are not touched. A reply that finishes while he is hidden gets no desktop preview, and none appears when he comes back; the full reply is in the conversation. **Bring Dinosaurio to Front**, **Show Dinosaurio**, **Quick Chat**, **Open Conversation**, **Reset Dinosaurio Position**, a left-click on the tray icon, the summon, Quick Bubble or History shortcut, and a second launch all show him again. Nothing else does. DeskPet remembers whether he was hidden, so he starts hidden after a restart if you left him that way. If neither the tray icon nor the shortcut can be set up, he starts shown.

DeskPet remembers where you leave him, and whether he is hidden, in `pet-position.json` under Electron's `userData` folder (`%APPDATA%\deskpet` on Windows). It is written once a drag settles, not on every frame. If that file is missing, unreadable, or invalid, or its spot is not on any current screen, he starts in a visible place instead. Dragging cannot push his body off the usable screen area. When a monitor is unplugged he moves to a remaining one, and he goes back when it returns.

Conversations are saved automatically under `%APPDATA%\deskpet\conversations\`, separate from the general-chat folder and from Dinosaurio's position file. There is no save button. **History** in the panel header lists recent conversations (title, last updated, General chat vs project). Open one to read it, rename it, or remove DeskPet's local copy after a confirmation. Removing it does not delete the Cursor session or your project folder. A conversation appears in History after its first message reaches Cursor. Transcripts on disk can contain sensitive text: DeskPet redacts some known secret patterns, but it cannot catch everything. See [Conversation storage](docs/design.md#conversation-storage) for the file format, limits, and what is redacted.

To diagnose always-on-top on Windows, start with `$env:DESKPET_DEBUG_ZORDER="1"`. DeskPet then logs focus, blur, show, hide, and always-on-top changes for both windows. `$env:DESKPET_TOPMOST_LEVEL="floating"` restores the previous level for a side-by-side comparison. Without the debug flag, DeskPet still logs when Windows drops a window's always-on-top style.

## What you should see

- Dinosaurio is original pixel art of a golden/orange cat with green eyes and a blue collar. Idle can breathe, blink, or groom. The working pose, with its small computer, plays only while a real session event says the agent is working.
- Idle, working, waiting for permission, completed, and error follow normalized session events. Nothing animates as if the agent were working unless a real event says so.
- The panel opens to a usable composer and a short "What can I help you with?" greeting. Opening it does not start Cursor.
- The panel is a conversation with Dinosaurio. Your message appears as soon as you send it, with its line breaks and the full text that was sent to Cursor. On the first message a small status line says **Connecting to Cursor…**, then **Starting conversation…**, then **Thinking…** once the real turn starts. Dinosaurio only shows his working pose after Cursor starts the turn. Cursor’s reply streams into Dinosaurio’s bubble and stays there. Closing the panel keeps that conversation. Quitting and relaunching still shows it in **History**.
- **History** opens a compact list. Opening a previous conversation shows its messages, title, and context. It is saved locally; DeskPet does not reconnect it to Cursor in this version. Opening History does not interrupt a running reply. **New conversation** or **New chat** is always one obvious action and is never blocked by History.
- A first-time user sees one small, optional **Welcome** card in the empty chat with a single **Got it** button. It says what Dinosaurio can do and that requests to run commands or change files are declined for now, because approvals are not built yet. It never blocks the composer, and it goes away for good after **Got it** or after your first conversation starts. The choice is kept in `first-run.json` under Electron's `userData` folder (`%APPDATA%\deskpet\first-run.json` on Windows), written only by the main process.
- If the CLI is missing, you are not signed in, or Cursor cannot be reached, a compact note appears above the chat: **Cursor CLI not found** (with **Open Cursor's install guide** and **Check again**), **Sign in to Cursor** (with **Copy agent login** and **Check again**), or **Couldn't connect to Cursor** (with **Check again**). The header says **Cursor not found**, **Authentication required** or **Connection failed**, and **Checking Cursor…** while a check runs. Nothing is diagnosed until you send a first message or press a check button. The typed message goes back into the composer, anything you typed meanwhile is kept after it, no session is left half-open, and a retry sends it exactly once. Error text from Cursor, the launcher or the operating system is never shown or logged, because it can name files, folders or accounts. The panel shows a fixed message for each kind of failure instead (for example **Could not start a Cursor conversation.**), and the log records only the kind of failure and a system code such as `ENOENT`. Quitting waits briefly for the first-run choice to be saved.
- If the panel is closed when a reply finishes, Dinosaurio shows a short wrapped preview of that real reply, with an ellipsis when the reply is longer. The full reply stays in the conversation. Click the preview to open the panel; click him to open the Quick Bubble. Clicking him again opens the panel, and clicking him once more closes it. Closing it does not stop a running reply. Desktop previews can be turned off under Session details, which also has Check Cursor.
- Session details, under the composer, stays collapsed. It shows Cursor and login status and the conversation's folder. Session ids are not shown. Tool output stays in Activity details, separate from the chat.
- Clicking Dinosaurio opens the **Quick Bubble**: a small chat beside him, about 340 wide and at most 260 tall, with the same conversation as the panel. Type and press Enter to send; while a reply is running a message is queued and **Stop** stops the reply. Replies stream in as plain text, with code shown as "[code]". **Open in panel** (or a second click on him) continues the same conversation in the panel. Esc, a click elsewhere, or switching to another app only hides the bubble; they never stop a running reply. Opening the bubble does not start Cursor. **Ctrl+Alt+Shift+B** opens and closes the same bubble from any app.
- A second prompt during a turn is queued. Mid-turn steering was not verified.
- Permission requests are rejected, with an explanation. Some agent reads can still run without a prompt, including outside the selected folder.

## Limitations

- Up to two Cursor sessions at once, each in its own project folder (General chat counts as one). History's **Active now** lists them and switches between them without stopping either; **End session…** there ends one. Closing the panel does not end them. Quitting does. After a restart the saved messages are in History; the Cursor session itself is not restored, so an old conversation is read-only. A conversation that was mid-reply when DeskPet stopped is marked interrupted and is never treated as complete. Queued prompts are not resent.
- **New conversation** opens an empty chat; the one you were in keeps running in Active now. If Cursor disconnects, that conversation stays readable in History but cannot continue; DeskPet does not silently start a replacement session. Use New conversation.
- Check Cursor can see an external `agent login` only while no Cursor session is open. A second `authenticate` on the same `agent acp` process was not verified, so DeskPet does not stop a running turn to re-read login. Before a session exists, Check Cursor or a retried first message starts a new handshake in the conversation's folder.
- `session/set_mode` (for example an ask-only mode for General chat) is not used; it was not tested.
- A Cursor turn is not cut off after 3 minutes while session events are still arriving. Cancel is how you stop it. If nothing new arrives, the panel says the turn stalled and the session stays open.
- When Cursor asks to run a command it described exactly, the panel shows it in full with **Allow once** and **Deny** (`docs/design.md`, Approvals). Nothing is approved automatically, an unanswered request is denied after 10 minutes, and `allow-always` is never selected. File changes and every other permission are still rejected automatically. Reads and searches, and anything Cursor's own settings allow, can run without asking.
- The selected folder, or the general-chat folder, is the session working directory. It is not a confinement boundary.
- Codex, Claude, and Grok are not connected. There is no database, cloud service, or auto-update.
- The Linux/macOS `agent` launch path from the spike was not re-tested here.
- Each Cursor process runs under a small guard process that ends it if DeskPet crashes or is ended from Task Manager ([Agent processes](docs/design.md#agent-processes)). DeskPet records these processes in `cursor-processes.json` under `userData`. At the next start it ends any recorded process that survived, after checking that it really is that process. Continue in Cursor waits until that check has finished, and is refused while a recorded process cannot be confirmed stopped. Commands the agent started are not covered. This has **not** been checked on a real Windows desktop yet. `DESKPET_AGENT_GUARD=off` starts Cursor without the guard.
- Always-on-top is not guaranteed. Other always-on-top windows, the Start menu, fullscreen games, UAC, and the lock screen can still cover Dinosaurio. Use the tray icon or the shortcut to bring him back. The Windows always-on-top change in this version has not been confirmed on a real Windows desktop yet.
- Windows virtual desktops are not handled, and DeskPet has not been tested with them.
- The Quick Bubble (Issue #17) is covered by unit and integration tests, a headless-browser check of the built page, and a headless Electron start-up check. It has **not** been run on a real Windows desktop. Please check these by hand:
  - Click Dinosaurio: the bubble opens beside him and the cursor is in the box. Type without clicking again. Esc hides it; open it again and the draft is still there.
  - Focus: with another app focused, a summon, a reply preview or a tray action does not steal the keyboard. Only your click on him focuses the bubble. After it closes, the previous app can type again.
  - Click outside: a click on the desktop, the taskbar or another window hides the bubble and does not stop a running reply. That click still reaches the app you clicked.
  - Click-through: around the bubble and Dinosaurio the transparent window passes clicks to what is behind it, both while the bubble is open and after it closes (without moving the mouse first). Dragging him still works with the bubble open and the bubble follows.
  - Positioning: put him at each screen edge and corner, above and just below the taskbar, and beside the left and right edges. The bubble stays on screen, flips below near the top, and its pointer touches him. His window always has room for the bubble (Issue #42), so a transparent part of it can reach past a screen edge or over the neighbouring monitor; check it does not catch clicks or flicker.
  - Multiple monitors and DPI: repeat on a second monitor, on monitors at different scales (for example 100% and 150%), and drag him across the boundary with the bubble open. Change the scale or unplug a monitor with the bubble open: it re-anchors to him on screen.
  - Poses: the bubble is anchored to his idle body. Check that a larger pose (for example the laptop) does not make the pointer look wrong.
  - Streaming and Stop: a long reply scrolls and stays readable; **Stop** cancels; Esc does not. **Continue in panel** opens the same conversation with nothing duplicated.
  - Always-on-top and recovery: the bubble stays above ordinary windows with him, and the tray icon and the summon shortcut still bring him back.
- Dinosaurio must not move at all when the Quick Bubble or the reply preview opens or closes (Issue #42). His window no longer resizes for a bubble; check it with a recording rather than by eye, because the old jump lasted one or two frames:
  1. Install [FFmpeg](https://ffmpeg.org/download.html) so `ffmpeg` and `ffprobe` are on PATH.
  2. Start DeskPet, leave Dinosaurio idle, then record 20 seconds at 60 FPS: `ffmpeg -f gdigrab -framerate 60 -i desktop -t 20 -c:v libx264 -qp 0 bubble.mp4`. While it records, open and close the Quick Bubble several times by clicking him and with **Ctrl+Alt+Shift+B**, and open and close the panel from the bubble.
  3. Run `node scripts/check-pet-frames.mjs bubble.mp4 --crop X,Y,W,H`, with a rectangle around him and the bubble (in recording pixels; leave out other orange things). It lists every frame where he left his ground line or vanished, and prints "No jumps" otherwise. The same build before the fix reports frames.
  4. Repeat with him at the top edge (the bubble opens below him), near a side edge, on a second monitor at a different scale, and while a reply is streaming.
- The global Quick Bubble shortcut (Issue #33) is covered by unit and integration tests and was driven end to end in Electron under a virtual X display (real global hotkey, real windows): it opened the bubble with the box focused, typing landed in it, a second press closed it, a third reopened it with the draft, it summoned a hidden Dinosaurio, and it respected a panel draft. It has **not** been run on a real Windows desktop. Please check these by hand:
  - Keyboard focus from another app: with Notepad or Cursor focused, press **Ctrl+Alt+Shift+B** and type at once without clicking. Every character lands in the bubble. Press Enter to send and Esc to close; the previous app can type again without a click. Repeat but close with **Ctrl+Alt+Shift+B** instead of Esc: the previous app gets the keyboard back and no unrelated window comes to the front.
  - Rapid presses: tap the shortcut quickly several times, and hold it down. The bubble ends up open or closed, never half open, and Dinosaurio never disappears. Alt+Tab right after opening it closes the bubble (blur) without stopping a reply.
  - Hidden and covered: hide him with **Ctrl+Alt+Shift+D**, then press **Ctrl+Alt+Shift+B**: he comes back with the bubble focused. Cover him with another always-on-top window and press it: he comes to the front. Press **Ctrl+Alt+Shift+D** and **Ctrl+Alt+Shift+H** afterwards; both still do what they did before.
  - While working: start a long reply and queue a message, then open and close the bubble with the shortcut several times. The reply keeps streaming, the queued message still runs, and nothing is duplicated.
  - Panel: with the panel open and its box empty, the shortcut switches to the bubble on the same conversation and the panel hides. Type something in the panel and press the shortcut: the panel stays, its text is intact with the cursor at the end, and a note explains why. Clear it and press again: it switches.
  - Focus is not stolen: startup, a reply preview, a tray tooltip update, and a finished reply do not take the keyboard. Only the shortcut, the tray's **Quick Chat**, or your click does.
  - Conflicts: start with `DESKPET_QUICK_BUBBLE_SHORTCUT="Control+Alt+Shift+D"` (logged as a conflict, summon still works), `off` (nothing registered, tray tooltip omits it), and a chord another app already uses (logged, DeskPet starts normally). Quit DeskPet and check the other app can use the chord again.
  - Click-through, drag, multi-monitor and mixed DPI: after opening by shortcut, the area around the bubble still passes clicks through, dragging him still works, and on a second monitor at a different scale the bubble opens beside him there.

## Status

Cursor ACP was verified on Windows; what works and what is not verified is in [What Cursor's ACP does](docs/design.md#what-cursors-acp-does). The desktop shell reuses `CursorAdapter` and does not speak ACP itself. Steering is not available, so a second instruction waits in `TurnQueue`. Cancelling or failing the current turn does not start that waiting instruction. A command Cursor describes exactly can be allowed once from the panel; every other permission is rejected automatically.
