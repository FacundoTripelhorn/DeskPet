# Agent lifetime guard and startup orphan cleanup (Issue #52)

Status: **proposed, draft PR.** Deterministic tests pass on Linux and on the Windows CI runner with fake agents. Behaviour with a real, authenticated Cursor CLI on a real Windows desktop is **not verified**. The owner-run checklist at the end covers it. D-023 in [DECISIONS.md](DECISIONS.md) stays *proposed* until that checklist passes.

## 1. Problem

PR #51's probe showed that on Windows `agent acp` does not exit within 5 s of stdin EOF (0 of 4; [TECHNICAL_SPIKE.md](TECHNICAL_SPIKE.md) Q5). A graceful quit is safe, because `AcpConnection.dispose()` escalates to `kill()`. If DeskPet crashes or is ended from Task Manager, no DeskPet code runs, and its agents keep running for an unknown time. Continue in Cursor could then `session/load` a session that the old process still holds (architecture Q11, untested).

## 2. What was evaluated

| Question | Finding | Evidence |
| --- | --- | --- |
| Does a guard see DeskPet die? | Yes, three ways: stdin EOF, the IPC channel disconnecting, and a 1 s parent-PID poll. When a process dies, the OS closes its handles, so DeskPet's ends of both pipes close. libuv creates the parent's pipe ends non-inheritable, so another process cannot keep them open by inheritance. | `agent-guard.test.mjs` "when DeskPet's process is killed…": a stand-in DeskPet is killed with `TerminateProcess`/`SIGKILL`, and the agent is gone about 10 ms later (Linux). The same test runs on the Windows runner. It has **not** been run with the real Electron browser process as the parent. |
| Is stdin EOF reliable with inherited handles? | It is reliable for the guard. EOF depends on DeskPet's server end, which is never inheritable. A leaked copy of the *client* end does not keep the pipe open. The IPC disconnect and the PID poll are independent backups. Chromium launches its own children with an explicit handle list. This is reasoning from the libuv and Win32 docs, not a measurement. | Unverified on a real desktop (checklist W3) |
| What if the guard itself crashes or is killed? | The agent survives. Nothing can intercept TerminateProcess. If DeskPet is still running, it sees the guard exit without an agent-exit report and ends the agent itself by recorded PID, after verifying its identity. If DeskPet is also gone, the startup sweep ends the agent at the next launch. A Job Object would close this gap; a pure-Node guard cannot. | `guarded-process.test.mjs`. The real-process test "real guard failure during a working turn" covers it on Linux and on the Windows runner |
| Electron with `ELECTRON_RUN_AS_NODE` | Works in development. Electron 38 runs the guard as Node 22.22 with IPC. A packaged build needs the `RunAsNode` fuse left on, and the guard script outside `app.asar` or readable from it. DeskPet has no packaging yet, so this is unverified. | `agent-guard.test.mjs` "the same holds with Electron's own executable…" (runs wherever `node_modules/electron` is installed, including the Windows runner) |
| Cursor CLI's `node.exe` instead | Possible on Windows only, and lighter. But DeskPet code would then run on a third-party runtime whose version DeskPet does not control, the path changes with every Cursor update, and that runtime cannot read `app.asar`. Not chosen. It is a fallback if the fuse has to be turned off. | — |
| Creation-time queries | DeskPet does **not** query at spawn. It records the PID and the time it recorded it (`at`) while it still holds an open handle (DeskPet holds the guard's handle and the guard holds the agent's), so no other process can have that PID at that moment. Identity is checked only during the sweep and in the guard-crash fallback. On Windows that is one `Get-CimInstance Win32_Process` call: fixed script, integer-only WQL filter, absolute `powershell.exe` path, `shell: false`, 8 s timeout. On Linux it reads `/proc/<pid>/stat` (start ticks, exact). If every recorded PID is already gone, which is the normal case after the guard has done its job, no query runs at all. | `process-identity.test.mjs` (`t.diagnostic` prints the measured query latency; about 1 ms on Linux, Windows value printed in the CI log) |
| PID reuse | A record matches only if the process now holding that PID was created no later than `at + 2 s`. On Linux the start ticks must match exactly. On Windows, a guard also needs its random 128-bit token on its command line, and an agent needs the guard's PID as its parent (Windows never re-parents) plus a command line ending in `acp`. Any mismatch counts as "a different process, so ours is gone". It is never terminated. | Unit tests, plus a real bystander process holding a recorded PID that is left untouched |
| Descendants (tools the agent started) | **Not handled.** Positive identification needs an enumeration at termination time, with its own race, and Q6 is still open. A Job Object handles descendants in the kernel. | — |
| Startup and memory overhead | One extra process per session. Linux measurements: Node guard about 48 MB RSS and about 30 ms to the agent's spawn; Electron-as-Node guard about 80 MB RSS and about 110 ms. Windows numbers are printed by the Windows CI run, and the real desktop numbers come from checklist W8. For comparison, an idle agent is about 170–200 MB (Q7). | `agent-guard.test.mjs` diagnostics |
| Windows Job Object | Strongest. With `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and the job handle held only by DeskPet's main process, the kernel ends every agent **and its descendants** when DeskPet dies, with no window for a race, and a guard crash can no longer orphan anything. It needs native code: an FFI dependency such as koffi, a small native addon, or a PowerShell/C# helper that holds the job. The helper is blocked by Constrained Language Mode and costs about 60–80 MB. Not done here: it needs the owner's dependency decision (issue #52, "Alternative"). | — |

**Assessment.** The pure-Node guard does **not** give Job Object guarantees:

- If the guard and DeskPet die together, the agent lives until the next launch.
- Descendants are not covered.
- A PID verified with a query can, in theory, be reused between the query and the kill (a window of about 100 ms, and only if the verified process exits on its own inside it).

It does meet the safety invariants this issue requires:

- DeskPet never terminates an unverified PID, never terminates by name or tree, and never reports an exit it did not see.
- Nothing is restored while an earlier process might still hold its session.
- Every unknown result keeps the record and fails closed.

So it is implemented as the first layer, with the Job Object recommended as follow-up hardening (§7).

## 3. Design

```
DeskPet main (Electron) ── stdin/stdout/stderr + IPC ──▶ guard (DeskPet's executable as Node, agent-guard.cjs)
        │                                                        │ stdin/stdout/stderr, own handle
        │ ledger: userData/cursor-processes.json                 ▼
        └── records owner, guard {pid, at, token}, agent {pid, at}   agent acp (Cursor CLI)
```

- **Two-phase startup.** Nothing runs before DeskPet owns it durably:
  1. DeskPet starts the guard, which waits and starts nothing.
  2. DeskPet records the guard (PID, time, token) on disk, then sends `start` with the token. A guard that is not authorized leaves without starting anything: DeskPet disappeared (IPC, stdin, parent PID), the start timed out (30 s), the token was wrong, or the record failed (DeskPet then ends the waiting guard itself, which is safe because no agent can exist yet).
  3. The guard starts the agent and reports its PID. DeskPet records it on disk and only then sends `open`. Until `open`, the guard holds DeskPet's stdin bytes (`initialize` included) and relays them afterwards, in order. If the agent's PID cannot be recorded, `open` is never sent and the start fails; the guard also ends an agent that is never opened (120 s).

  So **an agent whose PID is not in the ledger has never received a request**, and cannot hold a Cursor session.
- **Guard** (`src/providers/cursor/agent-guard.mjs`, bundled as `dist/agent-guard.cjs`). It relays bytes and never parses ACP. Once started, it ends its agent through its own handle when any of these happens:
  - a `kill` request arrives on IPC;
  - IPC disconnects;
  - stdin hits EOF and the agent has not exited after a 5 s grace (the same as `dispose`);
  - the parent PID is gone;
  - it receives a termination signal or throws an unexpected error.

  It escalates SIGTERM to SIGKILL after 3 s on POSIX. It reports `{t:"exit"}` and only then exits. It strips `ELECTRON_RUN_AS_NODE` and Node's IPC variables from the agent's environment.
- **`GuardedProcess`** (`src/providers/cursor/guarded-process.mjs`). DeskPet's handle on a guard, shaped like `ChildProcess`, so `AcpConnection` is unchanged in shape:
  - `kill()` asks the guard. If the guard is gone or silent for 2 s, DeskPet ends the agent itself (verified). The guard process is terminated only after the agent's exit is confirmed.
  - `"exit"` fires only after a confirmed agent exit *and* the guard's exit.
  - A guard exit without a report is reported as `"error"` (connection lost), never as an exit.
  - An agent that cannot be confirmed stopped leaves `exitCode` null and sets `unresolved`.
- **`ProcessOwnership`** (`src/app/process-ownership.mjs`):
  - It writes the ledger synchronously and atomically (temporary file, `fsync`, rename; mode 0600; retried on transient `EPERM`/`EBUSY`) before the process is used.
  - A process that cannot be recorded is stopped, and its start fails.
  - A record is removed only on a confirmed exit.
  - The ledger holds PIDs, record times, start tokens and the guard token. It holds no paths, prompts, conversation ids or session ids.
- **Startup sweep.** It runs once DeskPet holds its single-instance lock (`controller.startProcessRecovery()` in `main`). `SessionManager.serialize()` and `checkStatus()` wait for it, and `construct()`/`attach()` refuse to run before it. For each record of an earlier run:
  - If that run's DeskPet is verifiably still running, the record is left alone.
  - Otherwise the agent is ended (verified, by that one PID) and confirmed gone, and then the guard.
  - A record it cannot decide stays.
- **An agent whose PID was never recorded** (the guard died, or went silent, before reporting it). Windows keeps an orphan's parent PID, but a *reused* guard PID's children look exactly like an orphan's, so time alone never proves ownership. A child is terminated only when it was created strictly inside an interval in which the guard's PID provably belonged to DeskPet's guard:
  - **In this run** (the guard exited): from the guard's record to the moment DeskPet saw it exit. DeskPet held the guard's handle until then, so no other process could have that PID. Nothing created before the `start` can be the agent.
  - **At the next start, guard still running and verified** (PID, creation time, token): from the guard's own creation time to the moment it was verified. The guard is then stopped, verified again immediately before, and its children are listed once more, bounded by that last verification and by whatever process now holds the PID.
  - **At the next start, guard gone** (or its PID now someone else's): nothing can be proven, so **nothing is terminated**.

  Children in the clock-tolerance bands (500 ms on Windows) or with an unreadable command line or creation time are never terminated and keep the result unconfirmed.
- **Restore gate.** Continue retries the sweep, then refuses with a fixed message while any blocking earlier record is unresolved, while the ledger is unreadable, or while unresolved corrupt-ledger evidence exists. The check runs before the current conversation is ended, so a refusal changes nothing. New conversations stay allowed, because a new session id cannot conflict with an old one.
  - A record whose agent PID is missing, made with the handshake, is **sessionless**. If its agent cannot be proven gone, the record is kept and checked again at every start, and nothing is terminated. It does not block Continue, because that agent never received a request (phase 2). A record without the handshake (from an earlier build of this PR) still blocks.
  - A ledger that cannot be read is never overwritten. A new record is written only after the existing ledger has been read and merged; otherwise the new process is stopped and its start fails. This holds at every launch while the file stays unreadable.
  - A **corrupt** ledger is kept as evidence (`cursor-processes.json.corrupt-<time>-<boot id>`). While such a file exists, Continue stays refused at every launch, and new ledger writes never touch it. It is resolved automatically only once the machine has restarted since it was detected (a different boot id: no process of the earlier boot can still run). The file is then renamed `….resolved-corrupt-…` and kept. Otherwise, see §6.

## 4. Every `AcpConnection` termination path

| Path | Before | With the guard |
| --- | --- | --- |
| `dispose()` | stdin `end()`, wait 5 s, `kill()`, wait 3 s, `kill("SIGKILL")`. It returned without waiting after SIGKILL | Same calls. `kill()` is a request to the guard (or a verified fallback). It now also waits 3 s after the forced step, as documented, and then stops any abandoned child. Resolves bounded. `processGone()` stays false unless the exit was seen |
| `releaseIdleProcess()` | stdin `end()`, 5 s, `kill()`. Threw if the exit had not *already* been seen | Same, plus a bounded 3 s wait for the exit after `kill()`, because a kill is a request. Still throws if the exit is unconfirmed, and keeps the child referenced |
| `reset()` | `kill("SIGKILL")` and forget the child | Same call. A child whose exit is not confirmed goes to `connection.abandoned` until its exit arrives. `processGone()` and `whenAllExited()` include it, and `dispose()` stops it again |
| `child` `"error"` | `kill()` | Same. A guard exit without a report raises this, so the turn fails as a disconnect and the fallback ends the agent |
| Request timeout (`terminateOnTimeout`) | `kill()` | Same call, so a kill request goes to the guard. The guard itself is never killed |
| `session/list` soft timeout | No kill | No kill |
| stdout error / unexpected exit | Marks the connection lost | Same. **Fixed:** readline re-emitted the stdout error on an interface with no listener, which would have thrown in DeskPet's main process |

## 5. Outcomes

| Event | What happens | Guarantee |
| --- | --- | --- |
| Normal quit | `dispose()` as before; the guard reports the agent's exit, then exits; records removed | Confirmed exits only; anything unconfirmed is logged and kept for the next start |
| DeskPet crashes / End Task on the main process | The guard sees EOF + IPC disconnect, ends the agent at once, reports to nobody, exits. The record stays. The next start finds both PIDs gone (no query) and clears it | Depends on the OS delivering EOF/disconnect (checklist W3). Backstop: PID poll, then the next start's sweep |
| Guard crashes or is ended, DeskPet running | The turn fails as "Cursor disconnected". DeskPet verifies the agent by PID and ends it. Only a confirmed result clears the record; otherwise the process stays tracked, its slot is held, and quit and the next start retry | Bounded by the fallback (one identity query plus a 3 s confirmation wait); measured on the CI runners, not on a desktop |
| Guard and DeskPet both die | The agent survives until the next launch; the sweep then verifies and ends it before anything can spawn or restore | **No immediate guarantee** (the Job Object gap) |
| Guard hung (alive, unresponsive) | DeskPet ends the agent itself, verified, then the guard. If the agent cannot be verified, the guard is left alone (it still holds the agent's handle and still ends the agent when DeskPet exits) | Never kills a guard while its agent may be alive |
| Ledger cannot be written at spawn | The process is stopped and the start fails | Nothing runs unrecorded |
| Identity query fails or times out | Nothing is terminated; records are kept; Continue refused; retried at every Continue | Fails closed |
| DeskPet dies after starting the guard, before recording it | The guard is never authorized, starts nothing, and leaves on the IPC disconnect | No agent exists |
| DeskPet and the guard die after the agent starts, before its PID is recorded | The agent survives, idle: it never received a request. At the next start it is ended only if the guard is still running and verified; otherwise the record is kept as sessionless and nothing is terminated | No session conflict; a leaked idle process is possible (risk 8) |
| The guard's PID is reused by an unrelated process that starts its own `agent acp` | Never terminated: its children are outside every proven interval | No unrelated termination |
| Ledger found corrupt | Kept as evidence; Continue refused at this and every later launch until a reboot or the manual step in §6 | Unknown earlier processes are never assumed gone |

## 6. Configuration

- `DESKPET_AGENT_GUARD=off` starts `agent acp` directly, as before PR #52. It is still recorded, swept and restore-gated, but nothing ends it the moment DeskPet dies. This is for diagnosis and comparison (checklist W8).
- Ledger: `%APPDATA%\deskpet\cursor-processes.json`. A corrupt ledger is moved to `cursor-processes.json.corrupt-<time>-<boot id>` (`unknown` when the boot id could not be read).
- **Resolving corrupt-ledger evidence by hand** (only needed when the machine has not restarted since, or the boot id was unknown). DeskPet cannot know which processes the unreadable file recorded, so it never decides this itself:
  1. Quit DeskPet.
  2. Run the §8 listing (steps 2–4, with `$main` set to nothing). Confirm that no process has a command line containing `agent-guard.cjs --deskpet-guard=`, and that no `index.js acp` process you do not recognize is left. Stop any such process only by its PID, after checking its row; never by name.
  3. Or restart Windows, which resolves it automatically at the next launch.
  4. Rename `cursor-processes.json.corrupt-…` to `cursor-processes.json.resolved-corrupt-…`. The file is kept.
- `maxLiveSessions` is still 1. Nothing here enables concurrent sessions.

## 7. Remaining risks and recommendation

1. **Not proven on a real Windows desktop**, with the Electron browser process as the parent and a real Cursor CLI (W1–W9).
2. Guard and DeskPet dying together leaves the agent running until the next launch.
3. Descendants of the agent (Q6) are not cleaned up.
4. The check-then-terminate window of a verified PID kill (about 100 ms).
5. Packaged builds: the `RunAsNode` fuse and the location of the guard script relative to asar.
6. About 50–80 MB extra per session.
7. The identity check on Windows depends on `powershell.exe` and CIM. Where these are blocked, the sweep and the fallback fail closed: Continue stays refused while a recorded PID is still running.
8. If DeskPet and the guard die in the milliseconds between the agent's start and its record, and the guard is gone at the next start, the idle agent (which never received a request) is not terminated, because its ownership cannot be proven. Its record is kept and checked at every start.
9. Automatic resolution of corrupt-ledger evidence relies on the Windows boot counter (`PrefetchParameters\BootId`, read with `reg.exe`). Where it cannot be read, the evidence stays unresolved until the manual step.

**Recommendation:** run the checklist. If W3 or W5 fail, or if risks 2 and 3 are not acceptable for concurrent sessions (PR 5), approve a Job Object (one FFI dependency, used only on `win32`, the handle held by the main process) and keep the ledger, the sweep and the restore gate from this PR as its fail-closed backstop.

## 8. Windows acceptance checklist (owner-run; requires explicit approval; uses real Cursor usage)

Never terminate anything by image name, and never use `taskkill /T`. Every terminating step below names one PID recorded from these listings.

Run in PowerShell from the DeskPet checkout while DeskPet runs from it (`npm start`):

```powershell
# 1. DeskPet's main process: this checkout's electron.exe, no --type= flag, and NOT a guard.
$electron = (Resolve-Path .\node_modules\electron\dist\electron.exe).Path
$main = @(Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" |
  Where-Object { $_.ExecutablePath -eq $electron -and $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'agent-guard\.cjs' })
if ($main.Count -ne 1) { throw "Expected exactly one DeskPet main process, found $($main.Count). Stop here." }
$main = $main[0]

# 2. Guards: direct children of that PID, created after it, running agent-guard.cjs with a token.
$guards = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($main.ProcessId)" |
  Where-Object { $_.CreationDate -ge $main.CreationDate -and $_.CommandLine -match 'agent-guard\.cjs"?\s+--deskpet-guard=[a-f0-9]{32}' })

# 3. Agents: direct children of a guard, created after it, running "index.js acp".
$agents = @(foreach ($g in $guards) {
  Get-CimInstance Win32_Process -Filter "ParentProcessId = $($g.ProcessId)" |
    Where-Object { $_.CreationDate -ge $g.CreationDate -and $_.CommandLine -match 'index\.js"?\s+acp\s*$' } })

# 4. Agent descendants, as in architecture §18.4 step 3 (parent PID AND creation time).
$all = @(Get-CimInstance Win32_Process)
$owned = @($guards) + @($agents); $frontier = @($agents)
while ($frontier.Count -gt 0) {
  $next = @(foreach ($p in $frontier) { $all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.CreationDate -ge $p.CreationDate } })
  $owned += $next; $frontier = $next
}
$owned | Select-Object ProcessId, ParentProcessId, Name, CreationDate | Format-Table   # record this table

# 5. Re-check: alive only if the same PID still has the same creation time.
function Show-Owned { foreach ($p in $owned) {
  $now = Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ProcessId)"
  $alive = $null -ne $now -and $now.CreationDate -eq $p.CreationDate
  '{0,7} {1,-12} {2}' -f $p.ProcessId, $p.Name, $(if ($alive) { 'STILL RUNNING' } else { 'exited' }) } }

# 6. Unrelated processes to prove untouched (read-only listing; NEVER terminate from it).
$bystanders = @(Get-CimInstance Win32_Process -Filter "Name = 'Cursor.exe' OR Name = 'node.exe' OR Name = 'electron.exe' OR Name = 'Code.exe'" |
  Where-Object { $owned.ProcessId -notcontains $_.ProcessId -and $_.ProcessId -ne $main.ProcessId })
function Show-Bystanders { foreach ($p in $bystanders) {
  $now = Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ProcessId)"
  '{0,7} {1,-12} {2}' -f $p.ProcessId, $p.Name, $(if ($null -ne $now -and $now.CreationDate -eq $p.CreationDate) { 'untouched' } else { 'GONE (check whether you closed it)' }) } }
$ledger = Join-Path $env:APPDATA 'deskpet\cursor-processes.json'
```

| # | Step | Pass when |
| --- | --- | --- |
| W1 | Start DeskPet and send a message in a project conversation. Run steps 1–6 | Exactly one guard and one agent. `Get-Content $ledger` shows one entry, holding only PIDs, times and a token (no paths) |
| W2 | Quit from the tray. Wait 15 s. `Show-Owned`, `Show-Bystanders`, `Get-Content $ledger` | Everything `exited`, all bystanders `untouched`, ledger `entries: []` |
| W3 | Restart, start a long reply, re-run steps 1–6, then `Stop-Process -Id $main.ProcessId -Force` (that one PID). Wait 10 s. `Show-Owned`, `Show-Bystanders` | Guard and agent `exited` within the wait. Record any descendant that survived (Q6). Ledger still has the entry. Bystanders untouched |
| W4 | Relaunch DeskPet. Read its log for `DeskPet processes: recovery: …`. Open History | Ledger `entries: []`. The conversation shows as interrupted. Nothing shows as running. Continue works |
| W5 | With a reply streaming, run steps 1–6, then `Stop-Process -Id $guards[0].ProcessId -Force` (that one guard PID). Wait 15 s. `Show-Owned` | DeskPet shows Cursor disconnected. The agent `exited` (ended by DeskPet). Ledger `entries: []` |
| W6 | Guard and DeskPet together: run steps 1–6, then `Stop-Process -Id $guards[0].ProcessId -Force; Stop-Process -Id $main.ProcessId -Force`. `Show-Owned` | Usually the agent is `STILL RUNNING` (the documented gap; DeskPet's own fallback may win the race, which is also fine). Relaunch, then **immediately** try Continue on that conversation |
| W7 | (from W6) | Continue does not load until the log shows the recovery line. The recorded agent is `exited` before `session/load`. Continue then succeeds. `Show-Bystanders` untouched |
| W8 | Overhead: during W1, `Get-Process -Id $guards[0].ProcessId \| Select-Object WorkingSet64, CPU`. Time send to first token 3 times, then again with `$env:DESKPET_AGENT_GUARD="off"; npm start` | Record both. Expect about 40–80 MB per guard and tens to low hundreds of ms of startup |
| W9 | Normal use for a day: Check again, New conversation, Continue, Stop, an Allow once approval | No regressions. The ledger is empty after each quit |
| W10 | Corrupt ledger: with DeskPet quit, `Set-Content $ledger '{broken'`. Launch, try Continue, quit; launch again, try Continue. Run `reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters" /v BootId`. Restart Windows, launch, try Continue | Continue is refused on both launches before the restart, and a `cursor-processes.json.corrupt-<time>-win-<id>` file is kept (no `-unknown`). `reg query` shows a `BootId`. After the restart, Continue works and the file is renamed `….resolved-corrupt-…` |

Do not mark this checklist passed unless each row was run on Windows and its result recorded in the PR.
