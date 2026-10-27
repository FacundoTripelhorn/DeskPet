# Issue #7 acceptance audit

Issue: [#7](https://github.com/FacundoTripelhorn/DeskPet/issues/7)  
Audit date: 2026-10-27 (America/Buenos_Aires)  
Evidence: merged PR #47 (Continue / `session/load`), local History (D-015), adapter `listSessions` probe + tests, Windows manual Continuity checks reported by the product owner.

Classification key:

- **Verified** — covered by automated tests and/or reported real Windows validation.
- **Implemented, not manually verified** — code exists; needs a specific Windows check.
- **Unsupported by Cursor** — provider limitation; documented, not faked.
- **Outstanding** — still requires work before closing the issue.

## Acceptance criteria

| Criterion | Status | Evidence / notes |
| --- | --- | --- |
| Fresh launch: type/send without folder or Create session | **Verified** | Instant chat / General chat (D-014); composer opens without Create session. |
| First message triggers exactly one Cursor session and is sent once | **Verified** | Controller sessionInit sharing + adapter tests + controller tests. |
| Project chats use chosen folder; context visible | **Verified** | Project picker + context label in panel. |
| Quit/reopen: conversations appear with titles and messages | **Verified** | Local History store + Windows restart Continuity checks (owner). |
| Opening a previous chat restores provider session via `session/load` when supported | **Verified** | PR #47 Continue in Cursor; owner validated resume after restart, abandon, and retry. |
| Session list uses capability detection; does not falsely claim all Cursor IDE sessions | **Verified** (honest bounds) | `sessionCapabilities.list` gated on adapter; no UI claims IDE discovery. Live probe: list advertised; auth required when logged out. Populated IDE listing **not** live-verified here (CLI not logged in). |
| Unavailable/failed resume preserves local history with clear notice | **Verified** | Resume failed/unavailable states + tests; no silent `session/new`. |
| Switching does not interrupt a running turn or allow concurrent write-capable sessions | **Verified** | History browse does not cancel turns; single write-capable session; concurrent sessions remain Issue #30. |
| Closing panel / hiding pet does not end a running conversation | **Verified** | D-012 / D-013 presence rules. |
| Corrupt local files / failed writes do not crash DeskPet | **Verified** | Conversation store skip/corrupt handling + save-failure notice tests. |
| Windows smoke: general, project, several conversations, restart/resume, auth failure | **Implemented, not manually verified** (partial) | Owner verified restart/resume/abandon/retry. Still recommend a short checklist below for auth-failure and project/general smoke on the installed CLI. |
| `npm test` / typecheck / build; validate listing/resume against installed CLI | **Verified** (with listing caveat) | Resume validated. Listing: advertise + auth-gate confirmed live; populated list / pagination / IDE discoverability outstanding until a logged-in probe. |

## Provider `session/list` findings (this machine)

CLI: `2026.09.15-d2fe57e` via `%LOCALAPPDATA%\cursor-agent`.

| Check | Result |
| --- | --- |
| `sessionCapabilities.list` advertised | Yes (`{}`) |
| `loadSession` | Yes |
| Unauthenticated `session/list` | `-32000 Authentication required` |
| Logged-in populated list | **Not verified** — `agent status` → Not logged in in this environment |
| `cwd` filter / `nextCursor` with real rows | **Not verified** live |
| DeskPet-created sessions discoverable via list | **Not verified** live |
| Cursor IDE sessions discoverable via list | **Not verified** live — do not promise |

## Minimal Windows checklist (installed Cursor CLI, logged in)

1. `agent status` shows logged in.
2. Run `node scripts/probe-session-list.mjs <repo-or-project-cwd>` and record whether `sessions` is non-empty, whether `cwd` filter shrinks the set, and whether `nextCursor` appears.
3. DeskPet: General chat send → quit → reopen → History → Continue in Cursor → ask a follow-up that needs prior context.
4. DeskPet: Project chat in a chosen folder → same restart/Continue path.
5. Start Continue, open History and leave mid-restore, return and Continue again (already owner-validated; re-check after listing work if desired).
6. Log out or break auth: Continuity unavailable notice; local History still readable; composer draft not lost on auth failure for a new chat.

## Closing Issue #7

Safe to close when:

1. The criteria table has no **Outstanding** rows that the product still wants in #7.
2. The logged-in `session/list` probe (checklist item 2) is recorded in `docs/TECHNICAL_SPIKE.md` or this file — even if the result is “empty list” or “IDE sessions absent”.
3. CI is green on the completion PR.

Do **not** close #7 solely because adapter `listSessions` exists. Do **not** treat provider listing as History.
