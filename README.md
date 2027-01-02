# DeskPet

[![CI](https://github.com/FacundoTripelhorn/DeskPet/actions/workflows/ci.yml/badge.svg)](https://github.com/FacundoTripelhorn/DeskPet/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows-blue)](#run-on-windows)
[![License](https://img.shields.io/github/license/FacundoTripelhorn/DeskPet)](LICENSE)

A desktop companion for real coding-agent sessions. Dinosaurio, an original
pixel-art cat, lives in a transparent window on your Windows desktop: click
him, type, and chat with the Cursor Agent CLI, in General chat or in a project
folder you pick.

<p align="center">
  <img src="docs/design/screens/day-03-quick-bubble-answer.png" width="360" alt="Dinosaurio with the Quick Bubble open, showing an answer">
  <img src="docs/design/screens/day-13-desktop-reply-ready.png" width="360" alt="A finished reply previewed above Dinosaurio on the desktop">
</p>

A personal project for one developer: one provider (Cursor), no database, no
cloud service, no installer yet. Scope and principles:
[docs/design.md](docs/design.md#context).

## Features

- **Quick Bubble** beside Dinosaurio for short chats, and a full panel for long ones.
- **Project folders:** up to two Cursor sessions at once, one per folder.
- **You approve every command.** Allow once or Deny; nothing runs by itself.
- **History:** conversations are saved locally and can be continued in Cursor.
- **Always reachable:** tray icon and global shortcuts bring him back.

## Run on Windows

1. Install [Node.js 22.13 or newer](https://nodejs.org/).
2. Install the [Cursor CLI](https://cursor.com/docs/cli/installation) and run
   `agent login`. DeskPet never reads or stores that credential.
3. From this repository, in PowerShell:

```powershell
npm install
npm run dev     # Vite dev server and Electron
npm start       # or: a production build of the same local app
```

The first `npm run dev` downloads Electron's binary.

## Use it

- **Click Dinosaurio** to open the Quick Bubble. Click again, or **Open in
  panel**, for the full panel. Drag him by the cat.
- **Use a project folder** before the first message to work in a folder. It is
  Cursor's working directory, not a sandbox
  ([Sessions](docs/design.md#sessions)).
- **Commands wait for you** with **Allow once** and **Deny**
  ([Approvals](docs/design.md#approvals)).
- **Conversations** are saved under `%APPDATA%\deskpet\conversations\` and
  listed in **History**.

## Find Dinosaurio again

| Do this | To |
|---|---|
| Tray icon (his head) | Bring him to the front, hide or show him, reset his position, open Settings or quit |
| **Ctrl+Alt+Shift+D** | Show or hide him from any app |
| **Ctrl+Alt+Shift+B** | Open the Quick Bubble ready to type |
| **Ctrl+Alt+Shift+H** | Open the panel in History |

Shortcuts can be changed in **Settings → Keyboard shortcuts**. Starting DeskPet
again brings back the running Dinosaurio. The full interface, keys and
environment overrides included: [docs/interface.md](docs/interface.md).

## Limitations

- Windows only. CI runs on Linux and cannot prove the transparent window,
  dragging, focus or high DPI; those are manual checks in
  [docs/agent/verification-matrix.md](docs/agent/verification-matrix.md#what-only-the-owner-can-verify).
- Always-on-top is not guaranteed: fullscreen games, UAC and the lock screen
  can still cover him.
- Windows virtual desktops are not handled.

## Development

Requirements: Node.js 22.13+, [just](https://just.systems) 1.59.0.

```bash
just check         # lint, types
just test
just build
just test-visual   # visual regression, on Windows
```

Which checks a change needs:
[docs/agent/verification-matrix.md](docs/agent/verification-matrix.md).

## Documentation

| Document | What it covers |
|---|---|
| [docs/design.md](docs/design.md) | How DeskPet works, and why |
| [docs/interface.md](docs/interface.md) | The interface specification (Hearth Balloon) |
| [docs/DINOSAURIO.md](docs/DINOSAURIO.md) | How Dinosaurio's sprites are made and played |
| [docs/VISUAL_TESTING.md](docs/VISUAL_TESTING.md) | The visual regression tests |
| [AGENTS.md](AGENTS.md) | Rules for working on DeskPet |

## License

[MIT](LICENSE)
