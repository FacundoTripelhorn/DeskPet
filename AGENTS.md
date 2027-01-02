# DeskPet

A local-first desktop pet that drives real coding-agent sessions: a pixel-art
cat, Dinosaurio, lives on the Windows desktop, and clicking him opens a chat
that talks to the Cursor Agent CLI over ACP (`agent acp`). A personal project
for one developer: Electron 38, React 19, TypeScript and plain-JS ES modules,
Node 22.13, npm.

## More commands

Here `just check` runs ESLint (`eslint.config.mjs`) and the type check, and
`just fix` applies ESLint's autofixes. DeskPet has no formatter yet.

| Do this | Command |
|---|---|
| Run the app (Vite dev server and Electron) | `just dev` |
| Visual regression tests, Windows only (`docs/VISUAL_TESTING.md`) | `just test-visual` |
| Accept intended visual changes, Windows only | `npm run test:visual:update` |
| End-to-end tests of the real app with a stand-in Cursor agent (no Cursor usage; on Linux under `xvfb-run`) | `just test-e2e` |
| Probe a real Cursor CLI (consumes Cursor usage; ask the owner first) | `node scripts/probe-concurrent-sessions.mjs`, `node scripts/probe-session-list.mjs` |

## Architecture

- **Modules:** sandboxed pages in `src/renderer/` (React) reach the main
  process only through `src/preload/` and the fixed IPC routes in
  `src/app/ipc.mjs`. In the main process, `src/main/` (Electron entry, windows,
  tray) → `src/app/` (controller, `SessionManager`, `ConversationRuntime`,
  conversation store) → `src/session/` (turn queue) and `src/providers/cursor/`
  (adapter, ACP connection, agent guard). `src/desktop/` (window geometry,
  presence, shortcuts, renderer trust) and `src/pet/` (sprites) serve both
  sides. Code may cross the process boundary only as pure helpers with no
  Node, Electron or process access. Detail: `docs/design.md`.
- **External systems:** the Cursor Agent CLI (only through
  `src/providers/cursor/`), the files under Electron's `userData` (only from
  the main process), and the OS: tray, global shortcuts, and process identity
  queries on Windows.
- **Invariants.** Do not regress these without a design change in
  `docs/design.md`:
  - **Cursor stays in the main process.** The renderer has context isolation,
    no Node and a sandboxed preload. It never names a path, a command or a
    process, and never sees raw ACP or auth: it gets normalized events and
    snapshots.
  - **Nothing is approved automatically.** Every tool request is rejected
    unless the person allows that one exact command once in the panel;
    `allow-always` is never selected. The project folder is not a sandbox,
    and the UI never says it is.
  - **One writer per project.** At most one live session per workspace scope,
    within the session limit. A start over the limit or on a locked folder is
    refused before anything runs; nothing is evicted or cancelled implicitly.
  - **Only verified processes are ended.** A process is terminated only by its
    recorded PID after its identity is verified, never by name or process
    tree. Anything unknown fails closed.
  - **No secrets, no fake capabilities.** Login stays with the Cursor CLI;
    DeskPet stores and logs no tokens, and never forwards Cursor's or the
    OS's free-form error text. Steering, resume, cancel and approval are
    offered only when verified; the pet animates from real events, never from
    a model call.

## Versioning and release

- The version lives in `package.json`.
- A release is the tag `v<version>` on `main`.
- There is no installer or packaged build yet: until there is, a release is
  the tag only.

## Project rules

- **Verify provider behaviour by running it.** Label what Cursor does as
  confirmed by execution, documented, not verified or not supported
  (`docs/design.md`, "What Cursor's ACP does"). A real-CLI run uses the
  owner's Cursor account and usage: ask first.
- **Windows is the target.** CI on Linux does not prove the transparent
  window, dragging, focus, high-DPI placement or a logged-in Cursor CLI. Say
  which Windows checks a change still needs (`docs/agent/verification-matrix.md`).
- **Every UI colour is a `--dp-*` token** from `src/renderer/tokens.css`, and
  readable text keeps at least 4.5:1 contrast (`docs/interface.md`).
- **Never write visual baselines in CI.** Update them only on purpose, on
  Windows, with `npm run test:visual:update`, and review the images.
- **No new provider, database or cloud service** unless an issue asks for it.

## Other documents

| File | Its one job |
|---|---|
| `docs/interface.md` | The interface specification (Hearth Balloon): surfaces, colour tokens, type, components, Dinosaurio's states, interaction, motion and accessibility. |
| `docs/design/` | The clickable prototype, one screen per state, and the approved Dinosaurio art (`dinosaurio/`), the visual reference for `docs/interface.md`. |
| `docs/DINOSAURIO.md` | How Dinosaurio's sprites are made, played and added to. |
| `docs/VISUAL_TESTING.md` | How to run, read and update the visual regression suite on Windows. |
| `spikes/cursor-acp/README.md` | The original Cursor ACP spike client and how to run it. |

<!-- agent-standards:base v0.12 — synced from agent-standards. Edit it there, not here. -->

## Shared rules

These rules apply to all of the owner's repositories. The project sections
above this block come first: if one of them disagrees with a shared rule,
follow the project section and point out the conflict in your PR.

`project.yml` gives the project key (`FAC`, `GHOST`…), the language for
PRs, issues and docs, the issue tracker, the package manager and where the
version lives.

### Commands

Every repository runs its checks with [just](https://just.systems), under
the same names:

| Command      | What it runs                   |
| ------------ | ------------------------------ |
| `just check` | Lint, format check, type check |
| `just fix`   | Formatter and lint autofixes   |
| `just test`  | The tests                      |
| `just build` | The build                      |

`just --list` shows the project's other recipes. When a recipe cannot run
here (for example, there is no Unity editor), it stops with a message that
says so. Report that check as "not run", never as passed.

### Before you start

- Work on one issue only. If you find something else that needs fixing,
  mention it in the PR instead of fixing it.
- Read `docs/agent/repo-map.md` to find where things live,
  `docs/agent/verification-matrix.md` to see what to run, and
  `docs/agent/known-non-bugs.md` to see what is intended.
- Before some kinds of work, also read the rule file for it:

  | Before you…                                   | Read                               |
  | --------------------------------------------- | ---------------------------------- |
  | write or change code                          | `docs/agent/rules/code.md`         |
  | handle input, files, secrets or saved data    | `docs/agent/rules/security.md`     |
  | create a branch, commit, open a PR or release | `docs/agent/rules/workflow.md`     |
  | add, remove or upgrade a dependency           | `docs/agent/rules/dependencies.md` |
  | change a workflow or a `justfile`             | `docs/agent/rules/ci.md`           |
  | add, move or edit a document                  | `docs/agent/rules/docs.md`         |

### Code

- Files and functions stay under the limits in
  `docs/agent/rules/thresholds.md`. If a file is already over its limit,
  move code out of it before you add anything.
- Use a named constant or enum for every value the code compares, branches
  on, stores or sends, even if it appears only once: `Status.PAID`, not
  `"paid"`. Each value gets one name: copying it into a second constant
  under another name breaks this rule. Reviewers check this; CI does not.
- Type all new code. Do not add `Any`, `@ts-nocheck`, `@ts-ignore` or
  `#pragma warning disable`, unless it is deliberate: then add
  `allow-suppression: <why>` in a comment on that line.
- Handle every error or let it propagate. Never catch an error and do
  nothing with it.
- Never reference this project's issues or PRs in code, comments, tests or
  docs: no IDs, tracker links or "PR #<n>". The commit history already links
  each change to its issue.
- Each piece of logic lives in one place. If two languages share a data
  format, generate one side from the other, or add a test that checks
  they still match.
- Respect the module boundaries in this file's Architecture section.
- Every change comes with tests. A bug fix includes a test that fails
  without the fix.

### Input and user data

- Treat all outside input as untrusted. That includes requests, files, env
  vars, CLI arguments, API and LLM responses, and rows that users wrote.
  Validate it with a schema where it enters.
- Escape or encode input for where it is used: SQL parameters, argument
  lists for subprocesses, template escaping. Never put input in a message
  you show back or in a redirect target.
- If saved user data cannot be read, keep the file and report the error.
  Never delete or overwrite it.

### Branches, commits and PRs

- Branch name is the issue ID: `KEY-12` (`KEY` is the project key). Use
  `claude/KEY-12` only when the platform requires a prefix.
- PR title is the ID plus the issue title: `KEY-12 Export invoices as CSV`.
  It becomes the single squash commit.
- In the PR, list every check you ran with its real result. Write "not run"
  and the reason for any check you skipped.
- When code changes a fact that a doc states, update that doc in the same
  PR.
- An issue that belongs to an epic branches from the epic's branch and its
  PR targets it (`docs/agent/rules/workflow.md`, "Epics"). You may
  squash-merge that PR into the epic branch, and into nothing else, only
  when every check run ended with success, skipped or neutral, no review
  thread is unresolved and not outdated, the PR's base is the epic branch,
  and its issue is a sub-issue of that epic.

### Ask the owner first

- Adding, removing or upgrading a dependency.
- Changing CI, the `justfile`, linter or formatter settings, or repository
  settings.
- Creating a new document outside the list in `docs/agent/rules/docs.md`.

### Never

- Commit secrets, tokens or real personal data, including in test fixtures.
  Never write them to logs either.
- Push to the default branch, rewrite history on a branch you did not
  create or on an epic branch, or merge a PR into the default branch.
- Change the version unless the issue is a release. Never create tags: the
  owner tags releases.
- Skip, disable or delete a test to make CI pass.
- Edit this block or `docs/agent/rules/` in this repository. Change them in
  agent-standards.

<!-- /agent-standards:base -->
