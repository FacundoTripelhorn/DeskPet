# DeskPet

DeskPet is a local-first desktop companion for real coding-agent sessions. Dinosaurio, an original pixel-art cat, lives in a transparent window on the Windows desktop. Click him, type, and send: a small chat talks to the Cursor Agent CLI over ACP (`agent acp`), in General chat or in a project folder you pick, and shows the real session.

It is a personal project for one developer: one provider (Cursor), no database, no cloud service, no installer yet. Scope and principles: [docs/design.md](docs/design.md#context).

## Run on Windows

1. Install [Node.js 22.13 or newer](https://nodejs.org/). ESLint 10 needs `^22.13.0` on the Node.js 22 line, and DeskPet stays on that line.
2. Install the [Cursor CLI](https://cursor.com/docs/cli/installation) and run `agent login`; `agent status` should show a signed-in account. DeskPet never reads or stores that credential. If a first message says you are not signed in, run `agent login` and press **Check again**: your message stays in the box.
3. In PowerShell, from this repository:

```powershell
npm install
npm run dev     # Vite dev server and Electron
npm start       # or: a production build of the same local app
```

`npm install` does not download Electron's binary: the first `npm run dev` does, or run `npx --no install-electron` up front. Tests and other checks: [docs/agent/verification-matrix.md](docs/agent/verification-matrix.md).

## Use it

- **Click Dinosaurio** to open the Quick Bubble, a small chat beside him. Click him again, or **Open in panel**, for the full panel on the same conversation. Drag him by the cat.
- **A new conversation is General chat.** Before the first message, **Use a project folder** picks a folder instead. The folder is Cursor's working directory, not a sandbox ([Sessions](docs/design.md#sessions)).
- **Up to two Cursor sessions run at once**, one per project folder. History's **Active now** switches between them and **End session…** ends one. Closing the panel ends nothing; **Quit DeskPet** ends them all.
- **Commands wait for you.** When Cursor asks to run a command it described exactly, the panel shows it with **Allow once** and **Deny**. Everything else is rejected, and nothing is approved automatically ([Approvals](docs/design.md#approvals)).
- **Conversations are saved** under `%APPDATA%\deskpet\conversations\` and listed in **History**. A saved one is read-only until **Continue in Cursor** restores its session ([Conversation storage](docs/design.md#conversation-storage)).

The full interface, keys included, is in [docs/interface.md](docs/interface.md).

## Find Dinosaurio again

He stays out of the taskbar. If he is covered, hidden or off screen:

- **Tray icon** (his head; Windows may put it in the ^ overflow first): a left-click or **Bring Dinosaurio to Front** brings him back. The menu also has **Hide Dinosaurio** / **Show Dinosaurio**, **Quick Chat**, **Open Conversation**, **Reset Dinosaurio Position**, **Settings…** and **Quit DeskPet**.
- **Ctrl+Alt+Shift+D** shows or hides him from any app. A covered Dinosaurio counts as shown, so the first press hides him and the second brings him to the front.
- **Ctrl+Alt+Shift+B** opens the Quick Bubble ready to type, bringing him back first.
- **Ctrl+Alt+Shift+H** brings him back with the panel open in History.
- **Starting DeskPet again** brings back the running Dinosaurio instead of opening a second one.

Change, turn off or reset a shortcut in **Settings → Keyboard shortcuts**: press **Change**, then the new combination. It takes effect at once and is saved. A combination another app owns is refused and the old one keeps working; the tray still works either way. `DESKPET_SUMMON_SHORTCUT`, `DESKPET_QUICK_BUBBLE_SHORTCUT` and `DESKPET_HISTORY_SHORTCUT`, set to an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator) or `off`, override Settings, which then shows that shortcut as not editable.

Hiding him keeps DeskPet, Cursor and any running reply going; a reply that finishes while he is hidden gets no desktop preview. DeskPet remembers where you left him and whether he was hidden. If his spot is no longer on any screen, he comes back on the screen with the mouse pointer.

## Limitations

- Windows only. CI runs on Linux and does not prove the transparent window, dragging, focus, high DPI or a logged-in Cursor CLI; those checks are listed in [docs/agent/verification-matrix.md](docs/agent/verification-matrix.md#what-only-the-owner-can-verify).
- Always-on-top is not guaranteed: other always-on-top windows, the Start menu, fullscreen games, UAC and the lock screen can still cover him. Use the tray or a shortcut.
- Windows virtual desktops are not handled and were never tested.
- What Cursor's ACP does and does not do (steering, auth re-checks, modes): [docs/design.md](docs/design.md#what-cursors-acp-does).

## Documents

| File | What it covers |
|---|---|
| [AGENTS.md](AGENTS.md) | Rules for working on DeskPet |
| [docs/design.md](docs/design.md) | How DeskPet works, and why: sessions, approvals, storage, agent processes, Cursor's ACP |
| [docs/interface.md](docs/interface.md) | The interface specification (Hearth Balloon) |
| [docs/DINOSAURIO.md](docs/DINOSAURIO.md) | How Dinosaurio's sprites are made and played |
| [docs/VISUAL_TESTING.md](docs/VISUAL_TESTING.md) | The visual regression tests |
| [docs/agent/verification-matrix.md](docs/agent/verification-matrix.md) | Which checks to run, including the manual Windows checks |
