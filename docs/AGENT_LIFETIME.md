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

- **Guard** (`src/providers/cursor/agent-guard.mjs`, bundled as `dist/agent-guard.cjs`). It relays bytes and never parses ACP. It ends its agent through its own handle when any of these happens:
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
- **Restore gate.** Continue retries the sweep, then refuses with a fixed message while any earlier record is unresolved, or while the ledger was unreadable or corrupt. A corrupt ledger is moved aside and blocks Continue for that run only. A ledger that cannot be read is never overwritten: a new record is written only after the existing ledger has been read and merged, otherwise the new process is stopped and its start fails. An agent whose PID was never recorded (its guard died first) is looked for among the recorded guard PID's children on Windows. A child that might be it but cannot be proven (an unreadable command line or creation time, or a slow guard start while the guard PID may have been reused) is never terminated, and it keeps the record unresolved. A guard that may still be starting is stopped before the final look, and its children are listed again once it is confirmed gone, so an agent it started at the last moment is still found. That wider look applies only to a guard positively verified as the recorded one, and only to children created before its confirmed exit and before whatever process now holds its PID; anything later is never terminated and keeps the record unresolved. The check runs before the current conversation is ended, so a refusal changes nothing. New conversations stay allowed, because a new session id cannot conflict with an old one.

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

## 6. Configuration

- `DESKPET_AGENT_GUARD=off` starts `agent acp` directly, as before PR #52. It is still recorded, swept and restore-gated, but nothing ends it the moment DeskPet dies. This is for diagnosis and comparison (checklist W8).
- Ledger: `%APPDATA%\deskpet\cursor-processes.json`. A corrupt ledger is moved to `cursor-processes.json.corrupt`.
- `maxLiveSessions` is still 1. Nothing here enables concurrent sessions.

## 7. Remaining risks and recommendation

1. **Not proven on a real Windows desktop**, with the Electron browser process as the parent and a real Cursor CLI (W1–W9).
2. Guard and DeskPet dying together leaves the agent running until the next launch.
3. Descendants of the agent (Q6) are not cleaned up.
4. The check-then-terminate window of a verified PID kill (about 100 ms).
5. Packaged builds: the `RunAsNode` fuse and the location of the guard script relative to asar.
6. About 50–80 MB extra per session.
7. The identity check on Windows depends on `powershell.exe` and CIM. Where these are blocked, the sweep and the fallback fail closed: Continue stays refused while a recorded PID is still running.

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

Do not mark this checklist passed unless each row was run on Windows and its result recorded in the PR.
