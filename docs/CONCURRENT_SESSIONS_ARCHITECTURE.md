# Concurrent Cursor sessions — architecture proposal

Issue: [#30](https://github.com/FacundoTripelhorn/DeskPet/issues/30) · Status: **proposed, not implemented** · Base: `main` at `5e4dd0e` (after Issue #7)

This document is the first, design-only step of Issue #30. It changes no runtime behavior. Everything in it is a proposal for review; nothing here is a verified fact about Cursor unless it says so. Decision references (D-0xx) are in [DECISIONS.md](DECISIONS.md).

Scope: several concurrent sessions of **one provider (Cursor)**. Multi-provider support (#23) is out of scope, and so are unrelated Hearth UI changes.

---

## 1. Summary

DeskPet today has one write-capable Cursor session, owned directly by `DeskPetController`. Dozens of controller fields assume that the active conversation, the adapter, the queue, the approvals and the streaming reply are all "the one". This proposal:

1. Moves everything that belongs to one live conversation into a **`ConversationRuntime`** object: its adapter (and therefore its `agent acp` process), `TurnQueue`, messages window, streaming buffer, tools, approvals, unread set, errors and lifecycle state. An adapter belongs to exactly one runtime for its whole life.
2. Adds a main-process **`SessionManager`** that creates runtimes lazily, enforces a **capacity of 2** (configurable later), holds **workspace writer locks** keyed by canonical folder identity, owns every child process it ever starts, and disposes them all at shutdown.
3. Keeps `DeskPetController` as the façade the IPC layer talks to. It owns presentation only: which conversation is **focused**, what saved conversation is being **viewed**, panel and bubble state, and the snapshot projection.
4. Makes every session-targeted IPC action name its **DeskPet conversation id**, and accepts it only when it is the conversation the sending surface is showing right now.
5. Changes **no storage format**, no permission policy and no ACP usage. One `agent acp` process per session, as today.

The work is split into five PRs (section 19). The backend lands behind the existing limit of 1, so the shipped product never has a background session the UI cannot reach; the UI PR raises the limit to 2.

### Key decisions at a glance

| # | Decision | Section |
|---|---|---|
| K1 | One `agent acp` process per live conversation; never two sessions in one process | 3, 17 |
| K2 | Capacity counts live slots (setup, restoring, ready, working, ending), not turns. Idle sessions count. Limit 2, plus at most one short-lived non-session process | 6 |
| K3 | At the limit, a new session is refused before anything starts; nothing is ever evicted or cancelled implicitly | 6 |
| K4 | Writer lock scope = nearest Git work-tree root, else the folder; overlapping scopes (same, ancestor, descendant) conflict; identity by `realpath.native` (case-folded on Windows) **and** volume/file id | 7 |
| K5 | The ACP `cwd` stays exactly the path recorded today; canonicalization is only for the lock, so `session/load` of saved conversations keeps working | 7.4 |
| K6 | General chat keeps today's single folder and is one lock like any other: one live General session at a time | 7.5 |
| K7 | "New conversation" and context switches only move focus to a draft; ending a session is a separate, explicit **End session** | 5.4 |
| K8 | Background events publish only when something a page renders changes; the focused conversation keeps today's snapshot shape | 14 |
| K9 | A permission card's arming delay counts from when the card became visible on screen, not from when it was raised | 10.3 |
| K10 | After restart nothing is live; liveness comes only from a runtime in this process, never from stored status | 11 |

---

## 2. Current architecture and its single-session assumptions

### 2.1 How it works today

```
renderer (pet, panel)  ──narrow IPC──▶  main/index.ts ──dispatchIpc──▶ DeskPetController
                                                                          │ this.adapter  (one CursorAdapter)
                                                                          │ this.queue    (one TurnQueue)
                                                                          │ this.conversation / messages / unread / approvals …
                                                                          ▼
                                                              AcpConnection ── one `agent acp` child
```

`DeskPetController.publish()` builds one full snapshot and `broadcast()` in `src/main/index.ts` sends it to both windows after every change, including each streamed delta.

### 2.2 Inventory of single-session assumptions

Every item below breaks, or becomes ambiguous, with two live sessions. "Owner after" says where the state moves (section 3).

| Area | Where (today) | Assumption | Owner after |
|---|---|---|---|
| Adapter ownership | `controller.adapter`, `openAdapter`, `replaceAdapter`, `withAdapterLock` | One adapter; opening a new cwd **disposes** the current one; one global lock serializes all adapter work | Runtime (adapter), Manager (registry); per-runtime lock |
| Turn queue | `controller.queue = new TurnQueue(adapter)` | One queue; `queued`/`queueNote` are global | Runtime |
| Session list | `controller.sessions` (array of one), `activeSessionId` | `sessions[0]` is "the" session; `conversationStarted()` checks it | Runtime state; Manager map |
| Conversation | `controller.conversation`, `messages`, `removedMessageIds`, `assistantRaw` | The active conversation is the only one that can talk to Cursor | Runtime |
| Phase and pet | `controller.phase`, `controller.pet`, `petAnimationForEvent` | One phase drives header and Dinosaurio | Runtime phase; controller aggregates pet (13.5 of DESIGN.md) |
| Streaming | `appendAssistantDelta`, `streamingAssistant()` | The last streaming assistant message in `this.messages` is the target | Runtime |
| Tools/activity | `controller.tools`, `activity`, `upsertTool` | Global | Runtime |
| Errors | `controller.error`, `statusError`, `noteRunError`, `sessionBusy()` | One run error; status errors suppressed while "the" session is busy | Runtime run error; controller keeps status (CLI/auth) errors |
| Event routing | `onEvent(event, source)` returns when `source !== this.adapter` | Only the current adapter's events count; everything else is dropped | Each runtime subscribes to its own adapter (section 9) |
| Disconnect | `provider_disconnected` marks **all** `this.sessions` inactive | One process loss ends the conversation | Runtime only |
| Approvals | `controller.approvals`, `holdApproval` binds `this.conversation.id` | A request belongs to the active conversation | Runtime; controller looks up by conversation |
| Answering | `answerPermission` checks `approval.conversationId === this.conversation.id` | Only the active conversation can have a card | Runtime-scoped lookup plus "shown conversation" check |
| Needs-you | `needsYouSnapshot`, tray `setNeedsYou(approvals.length)` | Count of the active conversation | Aggregate across runtimes |
| Cancel | `cancel()` takes no target; uses `sessions.find(active)` | Stop targets "the" session | Explicit conversation id |
| Queued removal | `removeQueuedMessage(id)` uses `this.queue` | One queue | Runtime-scoped |
| Unread | `controller.unread`, `readPending`, `commitActiveRead`, `confirmActiveRead` | The active conversation is in memory, all others in the store; "conversation ended" is detected by `this.conversation.id !== conversationId` | Each runtime holds its own; "ended" = runtime no longer live |
| Persistence | `activeRecord`, `saveActive`, `persist`, `endConversation` | One record is written from memory | Each runtime writes its own record (store already supports this, 11.1) |
| Restoration | `continueConversation`/`runContinue`, `resume`, `resumeInit`, `resumeToken`, `resumeOwner`, `isUnpromotedResumeAdapter` | Continue **ends the active conversation and replaces its adapter** (`runContinue`: `endConversation()` + `replaceAdapter()`), refuses while another turn is busy (`RESUME_BUSY`) | A restore builds its own runtime; never touches another (section 11) |
| Context | `projectDirectory`, `setProjectDirectory` (replaces adapter on cwd change), `switchContext` (refuses while busy, calls `newConversation`) | One context; switching ends the session | Draft context; live runtimes keep theirs |
| New conversation | `newConversation()` refuses while busy, ends and disposes the idle session | Starting a new chat ends the old session | Moves focus to a draft; ending is explicit |
| Status check | `refreshStatus()` opens an adapter in the current context, reused for the first message | The probe process becomes the session process | Bounded probe (6.3) |
| Snapshot | `snapshot()` top-level fields describe the active conversation; `historyItems(live)` marks `current && live` | One live row | Focused conversation keeps the same fields; `live[]` and `capacity` added |
| Preview | `speechPreview` from `run_completed` | Belongs to the active conversation | Carries its conversation id |
| Shutdown | `shutdown()` disposes `this.adapter` only | One process to stop | Manager disposes its whole registry |
| Adapter | `CursorAdapter`: one `sessionId`, `sessionReservation`, `busy` | One write-capable session per adapter (D-011) | **Unchanged** — still true per runtime |
| IPC | `send-prompt`, `cancel`, `remove-queued`, `quick-*` carry no conversation id | Commands go to "the" conversation | Payloads name the conversation (section 12) |
| Renderer | `panel-main.tsx` keeps one composer `text`; `history.mjs` `historyBadge` shows one "Active" | One draft, one live row | Per-conversation drafts (renderer memory only) and Active now (PR 5) |
| Test fixture | `fake-cursor-agent.mjs` tracks one `active` child and one global `messages` log | One process | Per-child logs, cwd and scripted results |

Things that are already multi-session safe and stay as they are:

- `ConversationStore` keeps pending writes per conversation id (`pending` map), merges transcripts by message id, serializes all writes through one queue, and revives any number of records left `active` after a crash.
- `CursorAdapter` and `AcpConnection` are per-instance; nothing is static or module-global.
- `src/desktop/renderer-trust.mjs` and sender checks (D-020) do not depend on the session count.
- The unread store fields (`unreadMessageIds`, `unreadCount`) are already per conversation.

---

## 3. Proposed architecture

### 3.1 Components

```mermaid
flowchart LR
  subgraph Renderer["Renderers (sandboxed)"]
    P[Panel] 
    B[Pet + Quick Bubble]
  end
  subgraph Main["Electron main process"]
    IPC["ipc.mjs<br/>validate + route"]
    C["DeskPetController<br/>focus · viewing · surfaces · snapshot"]
    M["SessionManager<br/>capacity · locks · registry · lifecycle"]
    L["WorkspaceLocks"]
    R1["ConversationRuntime A<br/>queue · messages · approvals · unread"]
    R2["ConversationRuntime B"]
    S["ConversationStore (unchanged)"]
  end
  A1["CursorAdapter A → agent acp (cwd A)"]
  A2["CursorAdapter B → agent acp (cwd B)"]
  P -- "ids + validated payloads" --> IPC
  B -- "ids + validated payloads" --> IPC
  IPC --> C
  C --> M
  M --> L
  M --> R1
  M --> R2
  R1 --> A1
  R2 --> A2
  R1 --> S
  R2 --> S
  C -- "snapshot (focused full, others summary)" --> P
  C -- snapshot --> B
```

### 3.2 `ConversationRuntime` (new, `src/app/conversation-runtime.mjs`)

One per live (or starting, or restoring) conversation. It is mostly a **move** of existing controller methods, renamed from `this.conversation`/`this.adapter` to the runtime's own fields, so the reviewed logic is reused rather than rewritten.

Owns:

- `conversation` (id, title, titleSource, timestamps, status, providerSessionId, context), `messages` live window, `removedMessageIds`, `assistantRaw`.
- `adapter` (exactly one, set once), `queue` (`TurnQueue` over that adapter), `unsubscribe`.
- `state` (section 5), `phase`, `pet`, `activity`, `tools`, `permissions`, `pendingPermission`, `queued`, `queueNote`, `runError`.
- `approvals` (`Map<requestId, approval>`), `unread`, `readPending`.
- `lock` (per-runtime async lock replacing the global `adapterLock` for this runtime's adapter work).
- `focusedAt` (when it last became visible on a surface; used by K9).

Methods moved from the controller (names kept): `onEvent`, `appendAssistantDelta`, `beginAssistant`, `finishAssistant`, `upsertTool`, `holdApproval`, `recordApproval`, `markInterrupted`, `markWaitingUnsent`, `activeRecord`, `saveActive`/`persist`, `commitActiveRead`/`confirmActiveRead`, `removeQueuedMessage`, `submitPrompt`, `cancel`, `turnInFlight`.

A runtime never reads or writes another runtime, the focus, or any window state. It reports changes through one callback: `onChange(runtime, { visible })`, where `visible` says whether something a page renders changed (section 14).

### 3.3 `SessionManager` (new, `src/app/session-manager.mjs`)

The only code that creates or disposes `CursorAdapter` instances.

Responsibilities:

- **Registry.** `runtimes: Map<conversationId, ConversationRuntime>` and `processes: Set<CursorAdapter>` — every adapter ever constructed and not yet confirmed disposed, including setup that failed halfway and abandoned restores. Shutdown iterates `processes`, not `runtimes`, so nothing can be orphaned by a bookkeeping gap.
- **Capacity.** `reserve({ conversationId, workspace, providerSessionId })` is **synchronous**: it checks capacity, the writer lock and provider-session uniqueness, and records the slot before any `await`. This mirrors `CursorAdapter.reserveSessionSlot` (D-011) one level up.
- **Locks.** Delegates to `WorkspaceLocks` (section 7).
- **Lifecycle.** `start(draft)`, `restore(record)`, `end(conversationId, { stopRunning })`, `onRuntimeTerminal(runtime)`, `disposeAll()`.
- **Probe process.** At most one non-session adapter for status checks (section 6.3).
- **No presentation.** It does not know about the panel, focus, previews or the tray.

### 3.4 `WorkspaceLocks` (new, `src/app/workspace-locks.mjs`)

Pure, synchronous bookkeeping plus one synchronous resolver (`workspaceIdentity(dir)`) that uses `fs.realpathSync.native`, `fs.statSync(…, { bigint: true })` and a bounded parent walk for `.git`. Fully unit-testable with temp directories, junctions and symlinks.

### 3.5 `DeskPetController` (slimmed)

Keeps: CLI/auth/status, first-run, panel/bubble/pet visibility, pet position, desktop previews, History loading and the read-only `viewing` overlay, the **draft** conversation, **focus**, and the snapshot. Delegates conversation work to the focused runtime (or the manager). Its public method names stay, so `ipc.mjs` and `main/index.ts` change little.

New fields:

- `draft: { id, context }` — the not-yet-started conversation the composer targets when nothing live is focused. No process.
- `focusedId` — a runtime's conversation id or `draft.id`. Exactly one at a time.
- `viewing` — unchanged: a saved conversation shown read-only in the panel.

### 3.6 Adapter and connection

**No change required.** One `CursorAdapter` keeps one `AcpConnection`, one child and at most one write-capable session (D-011). The proposal relies on that: isolation between sessions is process isolation.

---

## 4. Identity model

| Id | Created by | Scope | Crosses IPC? | Used for |
|---|---|---|---|---|
| `conversationId` | DeskPet (`randomUUID`) at draft creation | Forever (file name in `conversations/`) | **Yes**, the only session handle the renderer has | Every session-targeted action, History, unread |
| `providerSessionId` | Cursor (`session/new`) | That Cursor session | **No** | `session/prompt`, `session/cancel`, `session/load`; uniqueness check across runtimes |
| `adapter.generation` | Adapter, bumped on exit/dispose | One adapter | No | Drops late events and answers after a process ended |
| `requestId` (approval) | Adapter (`randomUUID`) | One held permission request | Yes (already, D-021) | Answering; looked up **inside the owning runtime** |
| `messageId` | DeskPet | One conversation | Yes (already) | Queued removal, unread, rich rendering |
| Workspace identity | `WorkspaceLocks` | One live runtime | No | Writer lock |

The snapshot's `sessions` array keeps its shape and now describes only the **focused** conversation's session (empty for a draft). The renderer reads `sessions.length` and `sessions[].active` (`composer.mjs`, `connection.mjs`, `history.mjs`, `first-run-help.mjs`, `PanelSettings.tsx`) to know whether the shown conversation has started, so keeping it avoids renderer churn in PR 4. `deskpetSessionId` stays in that row as a per-runtime id; the renderer does not read it.

A conversation id maps to **at most one** runtime. A provider session id maps to at most one runtime (Continue on a conversation that is already live just focuses it).

---

## 5. Lifecycle

### 5.1 Runtime states

```mermaid
stateDiagram-v2
  [*] --> reserved: start(draft) / restore(record)\n(sync: capacity + lock + provider id)
  reserved --> connecting: spawn agent acp, initialize, authenticate
  connecting --> starting: session/new
  connecting --> restoring: session/load
  connecting --> released: setup failed (draft kept, message unsent)
  starting --> ready: sessionId set
  starting --> released: setup failed
  restoring --> ready: load ok + promote
  restoring --> released: load failed / abandoned (record stays read-only)
  ready --> working: run_started
  working --> ready: run_completed / run_cancelled / run_failed
  working --> working: run_stalled / run_resumed / approvals
  ready --> ending: End session
  working --> ending: End session (explicit stop)
  ending --> ended: dispose resolved (process exited)
  ready --> disconnected: agent acp exited
  working --> disconnected: agent acp exited
  ended --> [*]
  released --> [*]
  disconnected --> [*]
```

| State | Holds a capacity slot | Holds the writer lock | Process | Shown in Active now as |
|---|---|---|---|---|
| `reserved` | yes | yes | not yet | Starting |
| `connecting` | yes | yes | spawning / handshake | Starting ("Connecting to Cursor…") |
| `starting` | yes | yes | yes | Starting |
| `restoring` | yes | yes | yes | Restoring |
| `ready` | yes | yes | yes | Ready / Completed / Failed (5.3) |
| `working` | yes | yes | yes | Working / Needs you |
| `ending` | yes | yes | exiting | Ending |
| `ended` | no | no | gone | (leaves Active now) |
| `released` | no | no | gone | (never shown as live) |
| `disconnected` | no | no | gone | Disconnected, until dismissed |

The slot and the lock are released **only after** `adapter.dispose()` resolves (exit observed, or the existing 5 s + 3 s kill path finished). Releasing earlier would let a new writer start in a folder while the old process may still be running a command.

`disconnected` frees the slot at once: `onUnexpectedExit` already means the process exited. The row stays in **Active now** so the person sees what happened; selecting it or dismissing it removes the row. It never counts toward capacity.

### 5.2 Transition owners

| Transition | Initiated by | Code path |
|---|---|---|
| draft → reserved | First message in a draft (`sendPrompt`), or `createSession` | `controller.sendPrompt` → `manager.start` |
| saved → reserved | **Continue in Cursor** | `controller.continueConversation` → `manager.restore` |
| connecting/starting/restoring → released | Failure, cancel, abandon, shutdown | Runtime reports; manager disposes and releases |
| ready/working → ending | **End session** (explicit) or shutdown | `manager.end` |
| ready/working → disconnected | Process exit | Adapter `provider_disconnected` → runtime → manager releases |

### 5.3 What the user-facing states mean

These are derived, not stored: `runtimeStatus(runtime)` in the runtime, so the panel header, Active now and the pet use one function.

| Shown | Derived from |
|---|---|
| **Starting** / **Restoring** | `reserved`, `connecting`, `starting` / `restoring` |
| **Working** | `working` with no waiting approval (stalled shows "No reply for a while", as today) |
| **Needs you** | at least one approval waiting |
| **Completed** | `ready`, last turn `run_completed`, its reply still unread |
| **Ready** | `ready`, nothing unread from the last turn, last turn did not fail |
| **Failed** | `ready`, last turn `run_failed` (the session is still open; D-011 keeps it) |
| **Disconnected** | `disconnected` |

### 5.4 Draft, focus, New conversation and End session

- **Focus** is presentation. Changing it never calls an adapter method, never cancels, never touches a queue (invariant I11). The panel and the Quick Bubble show the focused conversation; the panel may overlay a saved one (`viewing`), exactly as today.
- **New conversation** focuses a fresh (or the reused empty) draft in the current context. It no longer ends the previously focused session. Today's refusal while busy disappears because nothing is interrupted.
- **Switch context** (project picker, General) changes the draft's context and focuses it. A live runtime's context never changes (D-014).
- **End session** is new and explicit, per conversation. On a `ready` runtime it ends at once. On a `working` runtime the panel first asks "Stop the reply and end this session?"; the IPC call must then carry `stopRunning: true`. The manager cancels the turn (which answers waiting approvals `cancelled`, per D-021), waits a bounded time for the turn to settle, then disposes. The record is saved `ended` (or `interrupted` if the turn did not settle).
- **Hide panel**, **switch conversation**, **Stop** (current turn only) and **End session** are four different actions, each with its own control (issue #30 UX scope).

**Compatibility while the limit is 1 (PRs 3–4).** With `maxLiveSessions === 1`, `newConversation` and `switchContext` keep today's behavior (refuse while busy; end the idle session), so the shipped product does not change before the UI exists. The branch is deleted in PR 5 when the default becomes 2. Tests run both limits.

---

## 6. Resource management

### 6.1 Capacity

- `maxLiveSessions` is a controller option (default 1 until PR 5, then 2). Not an environment variable in production; a later settings issue (#27) can expose it.
- `used` = runtimes in `reserved` … `ending`. A `disconnected`, `ended` or `released` runtime does not count.
- The check and the reservation are one synchronous call. Two first messages racing for the last slot cannot both get it.
- A refused start leaves the draft and its message **unsent** (the existing `unsentError` path), so the renderer puts the text back. The error is a DeskPet message, e.g. "2 of 2 Cursor sessions are running. End one to start another." Nothing starts, nothing is cancelled, nothing is evicted.
- Continue in Cursor obeys the same check before any process starts.

### 6.2 Lazy creation

Unchanged from D-014: opening the panel, the bubble, History, focusing or browsing never starts a process. Only the first message of a draft, `createSession`, or Continue does.

### 6.3 Non-session processes (status check)

`refreshStatus` ("Check again") needs an `agent acp` handshake. Rules:

- If any runtime is live, report the cached auth of a live adapter (today's "busy" branch) and spawn nothing.
- Otherwise use one **probe** adapter bound to the draft's context. At most one probe exists. It is the first process the draft's next session uses (today's reuse), and it is disposed when the draft changes context, when a start is refused for capacity, or after it has been idle for 60 s.
- Ceiling: `agent acp` processes ≤ `maxLiveSessions + 1` at any instant. A test asserts it under racing starts, checks and Continue.

### 6.4 Cleanup ownership

- Every adapter is constructed by the manager and added to `processes` before its first `await`. It leaves the set only after `dispose()` resolves.
- A runtime that fails setup is disposed by the manager in the same `finally` that releases its slot.
- `disposeAll()` (quit) disposes everything in `processes` in parallel with `Promise.allSettled`, each bounded by `AcpConnection.dispose`'s existing 5 s graceful + 3 s forced timers. Quit therefore waits at most ~8 s for processes plus the existing 3 s store bound, as today (the waits overlap; they are not multiplied by the session count).
- **Grandchildren.** `child.kill()` on Windows terminates `node.exe` only. Shell commands the agent started may survive a forced kill. This is an existing risk that doubles with two sessions; section 20 (Q6) proposes how to verify it and the fallback.

---

## 7. Project safety: writer locks

### 7.1 Policy

At most one live runtime per **workspace scope**, regardless of whether it is idle or working (an idle Cursor session can still be told to write). Two scopes conflict when they are the same folder or one contains the other. A conflicting start or Continue is refused before anything starts; the message stays in the composer and the note names the other conversation (DESIGN.md 13.8 wording, adapted to one agent): "**{title}** already has a Cursor session in **{folder}**. End it, or ask in General."

A second session for the same project is **not** offered in this issue. Worktrees or isolated copies need their own reviewed policy (D-009, issue #30).

### 7.2 Scope

```
scopeOf(dir):
  real  = realpathSync.native(dir)          // resolves symlinks, junctions, subst, 8.3 names
  root  = nearest ancestor of real (inclusive, ≤ 64 levels, stop at volume root)
          that contains a `.git` entry (directory or file)
  return root ?? real
```

- A folder inside a Git work tree locks the whole work tree. Two sibling folders of one repository conflict, because they share an index and a working tree.
- A separate `git worktree` has its own `.git` file and its own root, so it is a separate scope. This keeps the door open for D-009's "future worktrees" without enabling anything now.
- A submodule's root is inside its parent's root, so a session in the parent and one in the submodule conflict (ancestor rule). Conservative on purpose.
- No `git` binary is executed; only `existsSync`/`lstatSync` of `<dir>/.git` up the tree.

### 7.3 Identity and comparison

Each scope gets two keys; a conflict on **either** refuses:

1. **Path key**: `realpathSync.native(root)`, normalized with `path.resolve`, trailing separator removed, and on `win32` folded with `toLowerCase()` after `normalize('NFC')`. Containment is checked segment-wise with `path.relative` on path keys (never a string prefix, so `C:\repo` does not contain `C:\repo2`).
2. **File key**: `${dev}:${ino}` from `statSync(root, { bigint: true })`, used only when `ino !== 0n`. It catches aliases the path key misses (a second mapped drive or UNC name for the same share, hard-to-normalize mounts).

| Alias | Caught by |
|---|---|
| `C:\Repo` vs `c:\repo` | path key (case fold) |
| `C:\repo\` vs `C:\repo` vs `C:\x\..\repo` | `resolve` + trailing separator |
| Junction / symlink / `mklink /D` | `realpath.native` |
| `subst X: C:\repo` | `realpath.native` (resolves to the target) |
| 8.3 short name `C:\PROGRA~1\…` | `realpath.native` |
| Mapped drive vs `\\server\share` | file key, when the server reports a file id; otherwise unverified (Q8) |
| Nested folder / sibling in the same repo | containment / Git scope |
| Per-directory case sensitivity (WSL-enabled folders) | Over-matches (two truly distinct `Foo`/`foo` folders conflict). Accepted: refusing is safe |
| ReFS / Dev Drive file ids | File key may be truncated; path key still applies. A false conflict refuses; it never allows |

Errors fail closed: if the identity of a project folder cannot be computed, the start is refused with "DeskPet couldn't check whether another session uses this folder."

The lock is checked at reservation time. A folder renamed or re-pointed while a session runs is not re-checked (accepted; it would need a filesystem watcher for little gain).

### 7.4 The ACP `cwd` is not canonicalized

The process `cwd` and the `cwd` sent in `session/new`/`session/load` stay exactly what DeskPet records today (`resolve()` of the picked folder). Saved conversations store that string, and Cursor may key its sessions by it; replacing it with a canonical path could make `session/load` miss sessions that exist. Canonical identity is used only for locking.

### 7.5 General chat

General conversations keep today's single folder, `<userData>/general-chat` (D-014), and its scope is that folder. So:

- At most **one live General session** at a time, alongside project sessions.
- No change to saved records, the `cwd` that `session/load` needs, or the folder layout.
- A project folder that contains DeskPet's General folder (for example the user's home folder) conflicts with a live General session. Conservative and rare.

Rejected for now: one folder per General conversation (`general-chat/<conversationId>`). It would allow several General sessions but creates a folder per chat with no clear cleanup (Remove only deletes DeskPet's copy, D-015), and Cursor's behavior for a never-seen cwd (workspace trust, per-folder state) is unverified (Q9). DESIGN.md 13.1's `general-chat/<agent-id>` is about other agents and is unaffected.

### 7.6 Permissions are unchanged

Locks are an additional refusal. They do not grant anything. Every tool request in every runtime goes through the same adapter path as today: automatic rejection, or a held request that only the person can allow once (D-011, D-021). The selected folder is still not a confinement boundary, and the UI keeps saying so.

---

## 8. Concurrency and ownership invariants

These are what the PR 4 tests assert. Each names its enforcement point.

| # | Invariant | Enforced by |
|---|---|---|
| I1 | An adapter belongs to exactly one runtime for its whole life and is never reassigned or reused by another conversation | Manager constructs it inside `start`/`restore`; runtime holds it `readonly` |
| I2 | An adapter event mutates only the runtime it was subscribed for | Subscription closure binds the runtime; runtime drops events when `source !== this.adapter` or `event.sessionId` (when present and the runtime has one) differs from its `providerSessionId` |
| I3 | Live slots ≤ `maxLiveSessions`; `agent acp` processes ≤ `maxLiveSessions + 1` | Synchronous `reserve`; probe rule 6.3 |
| I4 | No two live runtimes have conflicting workspace scopes | `WorkspaceLocks.acquire` inside `reserve`; release after dispose |
| I5 | A provider session id is live in at most one runtime | `reserve` checks it; Continue on a live id focuses instead |
| I6 | Every session-targeted IPC names a conversation id; main resolves the target only from that id | `ipc.mjs` validators; controller has no "current session" fallback for these actions |
| I7 | A mutating action is accepted only for the conversation the sending surface shows right now | `controller.shownConversation(surface) === conversationId` |
| I8 | Approvals and queued messages are found only inside their own runtime | `runtime.approvals.get(requestId)`; `runtime.queue.removePending(messageId)` |
| I9 | Work on one runtime never waits on another runtime's lock | Per-runtime locks; manager bookkeeping is synchronous |
| I10 | Every adapter ever created is disposed by quit | `processes` registry |
| I11 | Focus and viewing changes never call adapter or queue methods | Code review rule + test with a spy adapter |
| I12 | Nothing is shown live unless a runtime in this process is in a live state | Snapshot `live[]` built only from the manager; stored `status: active` is revived as before |
| I13 | A queued prompt is sent only by the queue it was submitted to, to that queue's session | `TurnQueue` is per runtime; entries keep `sessionId` (already) |
| I14 | Failure in runtime A changes no state of runtime B | All failure handling is runtime-local; tests compare B's projection before and after |

---

## 9. Event routing

```
CursorAdapter A ──emit──▶ closure(runtimeA) ──▶ runtimeA.onEvent(event, adapterA)
                                                 │ guard: adapterA === runtimeA.adapter
                                                 │ guard: event.sessionId ∈ {undefined, runtimeA.providerSessionId}
                                                 ▼
                                      mutate runtimeA only → manager.onChange(runtimeA, {visible})
                                                                       ▼
                                      controller: publish if visible || runtimeA is focused
```

- There is no global event handler and no lookup by "most recent" anything. Routing is structural.
- The second guard is defense in depth. Adapter events today carry `sessionId` (all `emit` calls in `adapter.mjs` and `TurnQueue`). Before `session/new` returns there is no provider id, and the first guard is the only one; that is fine because the adapter belongs to this runtime only.
- `history_replay` during `session/load` and load-time noise are dropped by the runtime while it is `restoring`, replacing today's `resumeOwner`/`isUnpromotedResumeAdapter` bookkeeping (the restoring runtime simply is not promoted until load succeeds).
- Pet animation: each runtime computes its own `pet` with the existing `petAnimationForEvent`. The controller shows the highest-priority state across runtimes (DESIGN.md 13.5: needs you → problem → working → done → idle). The panel header always describes the focused conversation.

---

## 10. Queues, cancellation and permissions

### 10.1 Queues

One `TurnQueue` per runtime, unchanged code. Queued messages stay in their runtime's `messages`, carry their conversation's `messageId`, and are removed with `remove-queued { conversationId, id }`. Cancelling or failing a turn discards only that queue (D-011).

### 10.2 Cancellation

`cancel { conversationId }` → the runtime's `adapter.cancel(providerSessionId)`. The adapter already refuses a mismatched session id. Cancelling a runtime in `reserved`/`connecting`/`starting` uses the existing reservation-cancel path. Cancel never touches another runtime.

### 10.3 Permissions (Issue #19 rules, per runtime)

- `holdApproval` binds the approval to its runtime and conversation. The adapter's `answerableRequest` limits (open session, running turn, at most 4 waiting) are per adapter, i.e. per runtime.
- `answer-permission { conversationId, requestId, decision, fingerprint }` is accepted only when the panel is open and showing that conversation (not a saved view), the request is in **that runtime's** map, and — for Allow once — the panel is focused and both the card and the focus are at least `APPROVAL_ARM_MS` old.
- **K9.** "The card is at least 1 s old" counts from `max(approval.createdAt, runtime.focusedAt)`: a request raised in a background conversation becomes visible only when the person switches to it, and a click aimed at the switch target (for example **Open** on the attention strip) must not land on Allow once.
- Expiry stays 10 minutes per request. A background request that nobody looks at is denied on expiry exactly like today.
- Putting Dinosaurio away denies every waiting request **in every runtime** (nothing on screen can show any of them), consistent with D-021.
- Quit answers every runtime's requests `cancelled` before disposing, as today for one.
- The tray's "Needs you" and the pet's attention summarize across runtimes. The pet window still cannot answer anything.

---

## 11. Persistence and restoration

### 11.1 No format change

Each runtime writes its own record through the existing `ConversationStore`. The store already keeps one pending copy per id, merges by message id, serializes all writes through one queue, and refuses oversized writes per file. With two streaming sessions a batched flush writes two files instead of one. `docs/CONVERSATION_STORAGE.md` needs no change in PR 4; the "Writes" paragraph gets one sentence ("several live conversations each write their own file") in PR 5.

`store.setSelected` keeps meaning "what the panel had on screen" (focused or viewing), so the existing restore-selection behavior at startup is unchanged.

### 11.2 Restart semantics

- At startup nothing is live. Records left `active` (crash, forced quit) are revived by the store to `interrupted`/`ended`, for any number of them, as today.
- `live[]` in the snapshot comes only from the manager (I12). A record's stored `status` never makes a row show as running.
- Continue in Cursor is the only path back to a live session for a saved conversation, through real `session/load`, per conversation.

### 11.3 Continue in Cursor with several runtimes

`restore(record)`:

1. If the conversation is already live, focus it and return.
2. Eligibility as today (`resumeAvailability`, folder usable).
3. `reserve` synchronously: capacity, workspace lock of `record.context.cwd`, provider session id. Refusals are DeskPet messages; nothing starts.
4. New runtime in `restoring`, new adapter, `session/load` with the **recorded** cwd and provider id.
5. On success, read the record fresh (waiting for in-flight History writes, as today) and promote: the runtime becomes `ready`, `viewing` closes if it showed this record, and focus moves to it **only if** the person is still viewing it (otherwise it appears in Active now and focus stays where the person went).
6. On failure or abandon, dispose and release; the record stays read-only with the reason, as today.

What disappears: ending another conversation before a restore, `replaceAdapter` on the active session, `RESUME_BUSY` ("wait for the current reply"), and `resumeOwner`. What stays: one Continue in flight at a time (`resumeInit`), abandon on navigation, the token checks, and never falling back to `session/new`.

---

## 12. IPC contracts

All payloads stay exact objects checked by `exactObject` in `validate.mjs`. Ids are UUIDs (`isConversationId`). No path, command, provider id, ACP method or process handle crosses IPC.

| Action | Window | Payload (new or changed in **bold**) | Target resolution |
|---|---|---|---|
| `send-prompt` | panel | `{ **conversationId**, text }` | Must equal the panel's shown conversation (focused, not a saved view). Draft id → start; live id → that runtime |
| `quick-send-prompt` | pet | `{ **conversationId**, text }` | Bubble open and showing that id |
| `cancel` | panel | `{ **conversationId** }` | Shown conversation; that runtime |
| `quick-cancel` | pet | `{ **conversationId** }` | Bubble open and showing that id |
| `remove-queued` | panel | `{ **conversationId**, id }` | Shown conversation; that runtime's queue |
| `answer-permission` | panel | `{ conversationId, requestId, decision, fingerprint }` (unchanged) | Shown conversation; that runtime's approvals; K9 |
| **`end-session`** | panel | `{ conversationId, stopRunning: boolean }` | Live runtime with that id; `stopRunning` must be `true` if a turn or setup is running |
| `select-conversation` | panel | `{ id \| null }` (unchanged shape) | Live id → focus runtime; saved id → read-only `viewing`; `null` → focused |
| `continue-conversation` | panel | `{ id }` (unchanged) | 11.3 |
| `new-conversation` | panel | `{}` (unchanged) | Focus a draft (5.4) |
| `switch-project-context` / `switch-general-context` / `pick-directory` / `use-general-chat` | panel | unchanged | Draft context only |
| `delete-conversation` | panel | unchanged | Refused for any **live** conversation, not only the focused one |
| `rename-conversation` | panel | unchanged | Live → runtime meta and its record; saved → store |
| `mark-seen` / `quick-mark-seen` | panel / pet | unchanged | Shown conversation only (already) |
| others | — | unchanged | — |

Preload changes are mechanical: `sendPrompt({ conversationId, text })`, `cancel({ conversationId })`, `removeQueued({ conversationId, id })`, `endSession({ conversationId, stopRunning })`. The renderer takes `conversationId` from the snapshot it rendered.

### 12.1 Ownership validation, step by step

For every session-targeted action:

1. **Sender.** `assertSender(event, route.windows())` and the D-020 entrypoint check: the call came from the window allowed for this route, showing its own trusted page.
2. **Shape.** `validate.mjs` exact-object check; ids are UUIDs; `text` passes `validatePrompt`.
3. **Surface shows it.** `controller.shownConversation(surface) === conversationId`. The panel must be open (and for send/cancel/remove/answer, not on a saved `viewing`); the Quick Bubble must be open and not hidden. A late call after the person switched conversations is refused (send: `unsent`, so the draft returns to that conversation's composer).
4. **Exists.** The id is the draft or a live runtime (`manager.get(id)`). Unknown ids are refused with the same generic message as a mismatch, so the renderer cannot probe which ids are live.
5. **Sub-object belongs to it.** `requestId` in `runtime.approvals`; queued `id` in `runtime.queue.pending`. Never a global search.
6. **Act** on that runtime only.

A compromised renderer can therefore only act on the one conversation it is already showing, through the same narrow actions it has today.

---

## 13. Security boundaries

| Requirement | How it holds |
|---|---|
| Cursor ACP stays in Electron main | Manager, runtimes and adapters live in main; renderers get snapshots only |
| Narrow, validated IPC | Section 12; only ids, text, booleans |
| Renderer cannot target unauthorized session ids | Provider ids never leave main; conversation ids are accepted only when shown (12.1 step 3) |
| One conversation cannot approve or cancel another's operations | Runtime-scoped lookup + shown-conversation check; K9 arming |
| Deny-by-default unchanged | No change to `decidePermission`, `answerableRequest`, timeouts, or `allow-always` handling |
| No automatic approval | Unchanged; locks add refusals only |
| No new process/file/command access for renderers | No new capabilities in preloads; `end-session` takes an id and a boolean |
| No cross-project leakage | Each runtime's messages, steps and approvals live in that runtime; the snapshot carries full content only for the focused conversation and **summaries** (title, context label, status, counts) for others |
| Logs | Failure kinds and system codes only (D-016 amendment); runtime logs add the conversation's position (`session 1/2`) at most, never ids or paths |

---

## 14. Snapshot and performance (Issue #39)

### 14.1 Shape

The focused conversation keeps **exactly** today's top-level fields (`messages`, `phase`, `activity`, `tools`, `approvals`, `queued`, `error`, `conversation`, …), so the renderer keeps working in PR 4 without layout changes. Added:

```js
focusedConversationId: "uuid",
capacity: { used: 1, limit: 2 },
live: [{                       // one row per runtime that is live or disconnected-undismissed
  conversationId, title, context: { kind, label },
  status: "starting" | "restoring" | "working" | "needs-you" | "ready" | "completed" | "failed" | "disconnected" | "ending",
  focused: boolean, unread: number, queued: number, since: number,
}],
```

`history.items[].live` becomes true for every live conversation (not only the current one). `approvals` keeps listing only the focused conversation's cards; `needsYou.count` and the tray summarize all runtimes.

### 14.2 Publish rule

- Events of the **focused** runtime publish as today (every delta).
- Events of a **background** runtime publish only when its `live[]` row, its History row's rendered fields, the unread summary, the pet summary or the tray state changes. Streamed text and tool updates of a background conversation are not in the snapshot, so they publish nothing. Its `updatedAt` changes are coalesced to at most one publish per second.

This keeps the broadcast rate with two streaming sessions at about today's single-session rate, and it is consistent with the `subscribeSnapshot` contract (Issue #35): the controller still publishes after every change a page can see.

### 14.3 What to measure before PR 5 (not a refactor)

Opt-in diagnostics from #39 (`DESKPET_DIAG_SNAPSHOT=1`, counts and sizes only, never content): serialized bytes per publish, `snapshot()` build time, publishes per second per window, during (a) one long streamed reply, (b) two concurrent streamed replies with the panel open on one, (c) a 500-conversation History.

Proposed thresholds that would justify further work: p95 build time > 4 ms, p95 payload > 256 KB, or sustained > 30 publishes/s per window. If exceeded, the first step is coalescing focused deltas to one publish per animation frame with a guaranteed final publish; the second is splitting a small pet projection from the panel's. A generic event bus is not proposed.

Required before multi-session: only the publish rule in 14.2. Everything else is measure-first.

---

## 15. Minimal UX (for PR 5; needs approval before implementation)

Uses existing Hearth Balloon components and tokens only (`--dp-state`, `--dp-ok`, `--dp-danger`, `--dp-fur`, `--dp-chip`, `--dp-line`). No new artwork. This is a proposal to review; a screen in `docs/design/screens/` will be added for approval before PR 5 changes the panel.

### 15.1 History: Active now

```
┌ History ────────────────────────────────────────────┐
│ [search…]                              2/2 running │
│ ACTIVE NOW                                         │
│ ● Working · deskpet           Refactor tests      ⋯│  ← focused row has the "current" bar
│ ● Needs you · api-service     Migrate handlers    ⋯│
│ + New conversation · General                       │
│ TODAY                                              │
│   Plan the week · General · 12 messages            │
└────────────────────────────────────────────────────┘
```

- **Active now** sits above Today and lists every live runtime and any undismissed Disconnected one. The dot and word come from 5.3: Working (`--dp-fur` with halo), Needs you (`--dp-state` with halo), Completed (`--dp-ok` + "New reply"), Ready (`--dp-ok`), Failed / Disconnected (`--dp-danger`), Starting/Restoring (`--dp-state`).
- The row menu (⋯) has **Open**, **Stop reply** (only while working), **End session**, and for Disconnected, **Dismiss**.
- `2/2 running` is a chip on the History header, `aria-label="2 of 2 Cursor sessions running"`. Hidden while no session is live.
- History rows of saved conversations stay as today (#20 owns search, filters and grouping; this only adds the group).

### 15.2 Panel

- Header status line keeps describing the focused conversation (6.1). Its context label is always visible, so the selected project is clear.
- When another live conversation needs you, completed, failed or disconnected: the existing "New reply in …" line (6.14) is reused and extended into DESIGN.md 13.5's one-line **attention strip**: "**api-service** needs you · **Open**", `aria-live="polite"`. Opening switches focus; it answers nothing.
- **Stop** stays in the composer and stops only the focused conversation's turn.
- **End session** lives in the header's overflow and in the History row menu, never next to Stop.
- At capacity, sending in a draft keeps the text and shows under the header: "2 of 2 Cursor sessions are running. End one in History to start this conversation." with **Show** (opens History on Active now). No button ends anything from this note.

### 15.3 Drafts

Each conversation id gets its own composer text in the panel renderer's memory (a `Map<conversationId, string>`), restored on switch. Drafts are never sent to main, never persisted (unchanged privacy posture), and the existing `deskpet:panel-draft` boolean reports whether the **shown** conversation's draft has text (D-018 unchanged). The Quick Bubble keeps its own draft (D-018).

### 15.4 Pet, tray and notifications

- Dinosaurio shows the highest-priority state across conversations (13.5). The unread badge already counts all conversations (6.14).
- Tray "Needs you" and "Read New Reply" cover all conversations (routes already exist).
- Desktop notifications remain #18's: PR 4 adds `conversationId` to `speechPreview` so #18 can open the right conversation; no new bubble kinds here.

---

## 16. Failure scenarios

| Scenario | Expected behavior |
|---|---|
| A's `agent acp` crashes mid-turn while B streams | A → `disconnected`: its streaming reply `error`, queued prompts `unsent`, approvals answered "disconnected", record `interrupted`, slot and lock freed. B unchanged (I14). Pet shows "problem" if A outranks B |
| A's setup fails (CLI missing, not logged in, `session/new` error) | A `released`; message unsent, draft text restored; status error shown only if it is a CLI/auth problem; B unaffected |
| A's `session/load` fails or is abandoned | A `released`, process disposed, record read-only with reason; B unaffected |
| Two first messages race for the last slot | One reserves synchronously; the other is refused unsent |
| Start in a folder whose scope overlaps a live runtime (any alias) | Refused before spawn; note names the other conversation |
| Continue on a conversation already live | Focus it; no second process |
| Continue at capacity | Refused before spawn; record stays read-only |
| Stop pressed after the person switched conversations | IPC carries the old id; shown-conversation check fails; nothing cancelled; panel refreshes |
| Background request expires | Denied `expired` after 10 min, recorded on that conversation's reply |
| Pet put away with requests in two conversations | All denied `hidden` |
| End session while working without `stopRunning` | Refused; UI asks for confirmation first |
| End session while working with `stopRunning` | Cancel (approvals `cancelled`), bounded wait, dispose, record `ended`/`interrupted`, slot freed after exit |
| Quit with two working sessions | Both records saved `interrupted`, approvals cancelled, both processes disposed in parallel, bounded waits |
| Main process crashes | Children see stdin EOF and should exit (Q5); records revived `interrupted` on next start; nothing shown live |
| Store write fails for A | A's in-memory transcript kept; global save notice (unchanged); B writes continue |
| A turn stalls (no events for 180 s) | A shows "No reply for a while"; B unaffected (idle timer is per connection) |
| A's approval answered from a stale card after A disconnected | Request no longer in A's map (or generation changed) → "no longer waiting" |

---

## 17. Alternatives considered and rejected

| Alternative | Why not |
|---|---|
| **Add an array of adapters to the controller** | Every state field in 2.2 is still single-valued; routing, unread, approvals and errors would collide. The issue explicitly warns against this |
| **One `agent acp` process hosting several sessions** | ACP allows several `sessionId`s per connection, but it is unverified for Cursor, the process `cwd` is bound at spawn (`bindCwd`), a crash would take every session down (no failure isolation), and D-011's one-session-per-adapter guarantees would need re-proving. Kept as a question (Q10), not a plan |
| **Electron `utilityProcess` per session** | ACP is already out of process; another hop adds IPC surface and lifecycle complexity without isolation benefit |
| **Generic event bus / per-window delta streams** | Premature (#39). The publish rule in 14.2 removes the multiplier without new infrastructure |
| **Evict the oldest idle session at capacity** | Forbidden by the issue ("no implicit cancellation or eviction"); an idle session still has context the person may want |
| **Count only working sessions toward capacity** | An idle session keeps a live process and Cursor context; the limit is about processes and provider load, so idle counts |
| **Two sessions in one folder, one "read-only"** | No verified read-only ACP mode; `session/set_mode` is untested (D-014). Permission policy cannot make it safe |
| **Automatic Git worktrees for same-project sessions** | Needs its own reviewed policy (branching, cleanup, disk) — out of scope |
| **Canonicalize the ACP `cwd`** | Could break `session/load` for saved conversations (7.4) |
| **Per-conversation General folders now** | Folder sprawl, unclear cleanup, unverified Cursor behavior for new cwds (7.5, Q9) |
| **Keep "New conversation" ending the idle session in multi mode** | Makes a navigation action destructive; mixes "switch" and "end", which the issue asks to keep apart |
| **Let the Quick Bubble pick any live conversation** | More IPC surface for little gain; it shows the focused one |

---

## 18. Test strategy

### 18.1 Fixture changes (PR 3)

`src/app/fake-cursor-agent.mjs` gains: one record per spawned child (`spawns[i]` with its `cwd`, its own message log, its own `respond`/`notify`/`exit` helpers), deferred `session/prompt` results so a turn stays open while another child streams, and `exitChild(i, code)`. Existing tests keep using the single-child helpers, which point at the latest child.

### 18.2 Deterministic acceptance tests (PR 4)

New files: `src/app/session-manager.test.mjs`, `src/app/workspace-locks.test.mjs`, `src/app/controller-concurrent.test.mjs`; additions to `src/app/ipc.test.mjs`. All run with `maxLiveSessions: 2` against the real controller, manager, runtimes, adapters and `TurnQueue`, with only the child process faked.

| # | Test | Asserts |
|---|---|---|
| T1 | Two projects concurrently | Two spawns with different `cwd`s; both `session/prompt` in flight at once (deferred results); both complete; two records written |
| T2 | Background streaming isolation | While B is focused, A streams deltas and tool updates: B's projection (messages, phase, activity, tools, error) is deep-equal before/after; A's transcript is complete when focused again; no publish carries A's text while B is focused |
| T3 | Session-targeted cancel | `cancel { A }` sends `session/cancel` only on child A with A's provider id; B's turn completes normally |
| T4 | Independent queues | Queue 2 prompts in A and 1 in B; `remove-queued { A, id }` removes only A's; finishing A drains A's queue to child A only; B's order unaffected |
| T5 | Permission ownership | Request in A while B focused: no card in snapshot `approvals`; `needsYou` counts it; `answer-permission` naming A while B shown is refused; naming A's `requestId` with B's id is refused; after focusing A, Allow once is refused until 1 s after focus (K9), then accepted; B's adapter receives nothing |
| T6 | Failure isolation | Exit child A mid-turn: A `disconnected`, reply `error`, queued `unsent`, record `interrupted`, slot/lock freed; B keeps streaming and completes; no `provider_disconnected` handling touches B |
| T7 | Writer locks | Refused: same folder; trailing separator; `..` segments; case variant (win32); junction/symlink to it (`symlinkSync(…, "junction")` on Windows CI); ancestor; descendant; sibling inside one Git work tree (temp `.git` dir); parent of a submodule (`.git` file). Allowed: two unrelated temp folders; a separate worktree root (`.git` file). Identity failure refuses. Lock released only after dispose resolves |
| T8 | Capacity | Third start refused unsent with no spawn; racing two starts for one free slot yields exactly one spawn; Continue at capacity refused; process count never exceeds limit + 1 across interleavings of start, Check again and Continue |
| T9 | Rapid switching | 50 random focus/select/new-conversation/context switches while A and B stream: no adapter or queue method called by a switch (spy), no cancel, transcripts intact, `focusedConversationId` always one valid id |
| T10 | Restart and restore | Shutdown with two active → both records `interrupted`; new controller over the same store: `live` empty, no spawn; Continue A → `session/load` with A's recorded cwd and id on a new child; B stays read-only; Continue B too → two live |
| T11 | Crash and cleanup | Kill one child during setup, during load, during a turn; dispose hanging children (fake that ignores stdin EOF) → forced kill path; after `shutdown()`, every spawned child has exited and `processes` is empty |
| T12 | IPC validation | Every changed action rejects missing/extra fields, non-UUIDs, unknown ids, ids not shown on that surface, pet-window calls to panel routes, and `end-session` on a working runtime without `stopRunning` |
| T13 | Unread and attention | A completes while B is focused and the panel is focused: A's reply unread (not read by B's focus), counted in `unread.total`, persisted in A's record; focusing A and reporting the reply as seen clears it; same for a completion while all windows are unfocused; nothing lost if A disconnects right after completing |

Plus: all existing controller tests pass with `maxLiveSessions: 1` and unchanged expectations (the compatibility branch), which is the evidence that PR 3/4 changed no single-session behavior.

### 18.3 Real Windows Electron smoke tests (PR 5, owner-run)

Checklist added to the PR 5 description and recorded like `docs/ISSUE_7_ACCEPTANCE.md`:

| # | Steps | Pass |
|---|---|---|
| S1 | Project A: ask Cursor for a long task (e.g. "list every file and summarize each"). Switch to Project B, send another long task | Both header/Active now rows show Working; Task Manager shows two `node.exe` agent processes with different working directories |
| S2 | While both run, watch B; then open A | B's transcript never shows A's text; A shows its full progress |
| S3 | Stop in A | Only A stops; B finishes |
| S4 | Queue a message in each; remove A's queued one | Only A's disappears |
| S5 | Trigger a command request in A while viewing B | Attention strip and tray show Needs you; card appears only after switching to A; Allow once not clickable for 1 s |
| S6 | End Task the agent process of A in Task Manager | A shows Disconnected; B continues; no leftover process for A |
| S7 | Start a third conversation in another project | Refused with the 2/2 note; text stays; no third process |
| S8 | Pick Project A again via a junction (`mklink /J`), a lower-case path, and a subfolder | All refused while A is live |
| S9 | Quit with both working; check Task Manager after 10 s; relaunch | No agent processes left; both conversations in History as interrupted; nothing shows running; Continue A works |
| S10 | Force-kill DeskPet (`taskkill /F /IM electron.exe` in dev) with both working | Agent processes exit on their own within ~10 s (Q5); relaunch shows both interrupted |
| S11 | Hide Dinosaurio while A waits for approval | Request denied "Dinosaurio was put away" |
| S12 | Mixed DPI/two monitors: switch conversations with the Quick Bubble open | Bubble shows the focused conversation; no focus stealing |

---

## 19. Incremental PR plan

The issue proposes three PRs. This proposal splits the backend into three smaller ones, for two reasons found in the code: (a) the controller is 2,600 lines with over 6,000 lines of controller tests, so a pure extraction verified by the unchanged suite is far easier to review than extraction plus new behavior; and (b) Cursor's behavior with two concurrent processes is unverified, and the design should not be built on it before a probe confirms it.

| PR | Contents | Behavior change | Gate |
|---|---|---|---|
| **1 — Architecture** (this) | This document; D-022 *proposed* in DECISIONS.md | None | Review and approval |
| **2 — Concurrency probe** | `scripts/probe-concurrent-sessions.mjs` (opt-in, like `probe-session-list.mjs`, sanitized output, no credentials), its sanitizer tests, results recorded in `docs/TECHNICAL_SPIKE.md` | None | Owner runs it on Windows; Q1–Q7 answered. If two processes are not safe, stop and revise this design |
| **3 — Extract `ConversationRuntime`** | Move per-conversation state and methods out of the controller; introduce `SessionManager` with `maxLiveSessions: 1`; multi-child fake agent | None (existing tests unchanged) | CI green; Codex review |
| **4 — Multi-session core** | Capacity, `WorkspaceLocks`, provider-id uniqueness, per-runtime locks, restore into its own runtime, session-targeted IPC (+ preload/renderer passing ids), `end-session`, snapshot `live`/`capacity`, publish rule, T1–T13. Default limit stays 1 | Only IPC payload shapes (renderer updated in the same PR) | CI green; Codex review |
| **5 — UI and Windows** | Active now, capacity chip, attention strip, End session, per-conversation drafts, `maxLiveSessions: 2`, delete the limit-1 compatibility branch, docs (DESIGN.md, CONVERSATION_STORAGE.md one line, D-022 accepted), S1–S12 | Feature on | Design approval first (screen mock), CI, Codex review, owner Windows smoke |

#39's measurement can land any time before PR 5; PR 5 should include its numbers for one and two streaming sessions.

---

## 20. Open questions requiring real Cursor ACP verification

Each is answered by PR 2's probe unless noted. "Unverified" until then.

| # | Question | Why it matters | How to check |
|---|---|---|---|
| Q1 | Can two `agent acp` processes run at once on this machine, both authenticated with `cursor_login`, without one failing or logging the other out? | The whole design (K1) | Probe spawns two in different temp folders, initializes and authenticates both concurrently, then sequentially |
| Q2 | Do two simultaneous `session/prompt` turns really run in parallel, or does Cursor serialize or reject the second (account-level concurrency limit)? | "Genuinely concurrent", not sequential | Probe sends a slow prompt to each and compares event timestamps; records any error code |
| Q3 | Does `session/cancel` in one process affect the other? | T3 in real life | Probe cancels one mid-turn |
| Q4 | Shared on-disk state: does Cursor's local chat store (or token refresh) conflict between processes (lock errors, lost sessions)? | Silent corruption risk | Run Q2 several times; then `session/list` and `session/load` both sessions afterwards |
| Q5 | On Windows, does `agent acp` exit on stdin EOF within a few seconds, including when DeskPet's main process dies? | Crash cleanup without a PID file | Probe closes stdin and measures exit; S10 for the real crash |
| Q6 | After a forced kill of `node.exe`, do commands the agent started (allowed once) survive? | Orphans | Manual: allow a long `ping -n 60 127.0.0.1`, force-dispose, check Task Manager. If they survive, proposal: in `AcpConnection.dispose`'s forced path on `win32`, run `taskkill /PID <pid> /T /F` with a fixed argv, `shell: false`, only for the PID DeskPet spawned |
| Q7 | Memory and CPU per idle and working `agent acp` process | Justifies the limit of 2 | Owner records each process's working set and CPU in Task Manager while idle and while working |
| Q8 | Do mapped drives / UNC shares report stable `dev`/`ino` through Node on Windows? | Alias detection for network folders (7.3) | Owner check with a mapped drive, if used; otherwise documented as unverified |
| Q9 | Does `agent acp` behave differently in a never-seen cwd (workspace trust prompt, created state)? | Only for a future per-conversation General folder | Not needed for PR 4 |
| Q10 | Does one `agent acp` process accept several `session/new` calls with different cwds? | Only to record why K1 is chosen | Optional probe step; informational |
| Q11 | Does `session/load` of a session id that is already loaded in another process fail, duplicate, or steal it? | I5 prevents it in DeskPet; this is about external Cursor clients | Optional; informational |

---

## 21. References

- Issue [#30](https://github.com/FacundoTripelhorn/DeskPet/issues/30); related #7, #18, #20, #23, #26, #39.
- [DECISIONS.md](DECISIONS.md): D-009 (one writer per folder), D-011 (adapter bounds), D-012 (desktop bounds), D-014 (lazy session, General folder), D-015 (local history), D-016 and amendment "several agents", D-017/D-018 (Quick Bubble), D-020 (renderer trust), D-021 (approval).
- [DESIGN.md](DESIGN.md) 6.1, 6.7, 6.14, 13.
- [CONVERSATION_STORAGE.md](CONVERSATION_STORAGE.md).
- Code: `src/app/controller.mjs`, `src/providers/cursor/adapter.mjs`, `src/providers/cursor/connection.mjs`, `src/session/turn-queue.mjs`, `src/app/conversation-store.mjs`, `src/app/ipc.mjs`, `src/main/index.ts`, `src/preload/*.ts`, `src/renderer/snapshot-subscription.mjs`.
