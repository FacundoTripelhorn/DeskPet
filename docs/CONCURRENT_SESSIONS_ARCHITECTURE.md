# Concurrent Cursor sessions — architecture proposal

> **Kept while concurrent sessions are being built.** What is implemented is
> described in `docs/design.md` (Sessions); this document keeps the design and
> the plan for the rest. `DECISIONS.md` no longer exists: its decisions that
> still hold are in `docs/design.md`, so the `D-0xx` references below are
> historical. When the work is finished, fold what is true into
> `docs/design.md` and remove this file.

Issue: [#30](https://github.com/FacundoTripelhorn/DeskPet/issues/30) · Status: **proposed, not implemented** · Base: `main` at `5e4dd0e` (after Issue #7) · Revision 2

This document is the first, design-only step of Issue #30. It changes no runtime behavior. Everything in it is a proposal for review; nothing here is a verified fact about Cursor unless it says so. Decision references (D-0xx) are in [DECISIONS.md](DECISIONS.md).

Scope: several concurrent sessions of **one provider (Cursor)**. Multi-provider support (#23) is out of scope, and so are unrelated Hearth UI changes.

**Revision 2** resolves the first architecture review of PR #50:

| Finding | Resolution | Section |
|---|---|---|
| P1 — Allow-once arming must follow real card visibility | Main-owned presentation epochs per approval; the renderer reports only which cards it shows, never a time; Deny is never delayed | 10.3 |
| P1 — Background End session contradicted the ownership rule | Focus-first: End session acts only on the shown conversation, bound to its runtime instance; History's "End session…" focuses the row first | 5.5, 12 |
| P2 — Status probe contradicted single-owner adapters | Transient manager-owned probe, disposed after the handshake, never handed to a runtime | 6.3 |
| P2 — `taskkill /IM electron.exe` could kill unrelated apps | PID- and parent-based identification, single-PID termination, explicit guarantees | 18.4, Q6 |

---

## 1. Summary

DeskPet today has one write-capable Cursor session, owned directly by `DeskPetController`. Dozens of controller fields assume that the active conversation, the adapter, the queue, the approvals and the streaming reply are all "the one". This proposal:

1. Moves everything that belongs to one live conversation into a **`ConversationRuntime`** object: its adapter (and therefore its `agent acp` process), `TurnQueue`, messages window, streaming buffer, tools, approvals, unread set, errors and lifecycle state. An adapter belongs to exactly one runtime for its whole life; the only other owner an adapter can have is the manager's transient status probe, and ownership never moves between them.
2. Adds a main-process **`SessionManager`** that creates runtimes lazily, enforces a **capacity of 2** (configurable later), holds **workspace writer locks** keyed by canonical folder identity, owns every child process it ever starts, and disposes them all at shutdown.
3. Keeps `DeskPetController` as the façade the IPC layer talks to. It owns presentation only: which conversation is **focused**, what saved conversation is being **viewed**, panel and bubble state, and the snapshot projection.
4. Makes every session-targeted IPC action name its **DeskPet conversation id**, and accepts it only when it is the conversation the sending surface is showing right now. There is no exception for background conversations (5.5).
5. Changes **no storage format**, no permission policy and no ACP usage. One `agent acp` process per session, as today.

The work is split into five PRs (section 19). The backend lands behind the existing limit of 1, so the shipped product never has a background session the UI cannot reach; the UI PR raises the limit to 2.

### Key decisions at a glance

| # | Decision | Section |
|---|---|---|
| K1 | One `agent acp` process per live conversation; never two sessions in one process | 3, 17 |
| K2 | Capacity counts live slots (setup, restoring, ready, working, ending), not turns. Idle sessions count. Limit 2. A status check may add one transient probe process that never becomes a session | 6 |
| K3 | At the limit, a new session is refused before anything starts; nothing is ever evicted or cancelled implicitly | 6 |
| K4 | Writer lock scope = nearest Git work-tree root, else the folder; overlapping scopes (same, ancestor, descendant) conflict; identity by `realpath.native` (case-folded on Windows) **and** volume/file id | 7 |
| K5 | The ACP `cwd` stays exactly the path recorded today; canonicalization is only for the lock, so `session/load` of saved conversations keeps working | 7.4 |
| K6 | General chat keeps today's single folder and is one lock like any other: one live General session at a time | 7.5 |
| K7 | "New conversation" and context switches only move focus to a draft; ending a session is a separate, explicit **End session** | 5.4 |
| K7a | End session targets only the conversation the panel shows, and the exact runtime instance its confirmation named (focus-first) | 5.5 |
| K8 | Background events publish only when something a page renders changes; the focused conversation keeps today's snapshot shape | 14 |
| K9 | Allow once arms 1 s after the **latest** event that made that specific card actionable (request raised, conversation shown, panel focused, card presented). Main owns every timestamp; the renderer only reports which cards it presents; Deny never waits | 10.3 |
| K10 | After restart nothing is live; liveness comes only from a runtime in this process, never from stored status | 11 |
| K11 | Status-check adapters are transient probes owned by the manager and disposed after the handshake; an adapter is never transferred between owners | 6.3 |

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
| Allow-once arming | Main: `approval.createdAt` and `panelFocusedAt` (`src/main/index.ts`, reset on blur/hide/minimize). Renderer: `PermissionCard` re-arms when it mounts | Main cannot tell when History, Settings or a conversation switch hid a card; only the renderer re-arms after one. With one session that was a renderer-only safeguard; with background requests it is a real gap | Main-owned presentation epochs per approval (10.3) |
| Needs-you | `needsYouSnapshot`, tray `setNeedsYou(approvals.length)` | Count of the active conversation | Aggregate across runtimes |
| Cancel | `cancel()` takes no target; uses `sessions.find(active)` | Stop targets "the" session | Explicit conversation id |
| Queued removal | `removeQueuedMessage(id)` uses `this.queue` | One queue | Runtime-scoped |
| Unread | `controller.unread`, `readPending`, `commitActiveRead`, `confirmActiveRead` | The active conversation is in memory, all others in the store; "conversation ended" is detected by `this.conversation.id !== conversationId` | Each runtime holds its own; "ended" = runtime no longer live |
| Persistence | `activeRecord`, `saveActive`, `persist`, `endConversation` | One record is written from memory | Each runtime writes its own record (store already supports this, 11.1) |
| Restoration | `continueConversation`/`runContinue`, `resume`, `resumeInit`, `resumeToken`, `resumeOwner`, `isUnpromotedResumeAdapter` | Continue **ends the active conversation and replaces its adapter** (`runContinue`: `endConversation()` + `replaceAdapter()`), refuses while another turn is busy (`RESUME_BUSY`) | A restore builds its own runtime; never touches another (section 11) |
| Context | `projectDirectory`, `setProjectDirectory` (replaces adapter on cwd change), `switchContext` (refuses while busy, calls `newConversation`) | One context; switching ends the session | Draft context; live runtimes keep theirs |
| New conversation | `newConversation()` refuses while busy, ends and disposes the idle session | Starting a new chat ends the old session | Moves focus to a draft; ending is explicit |
| Status check | `refreshStatus()` opens an adapter in the current context, reused for the first message | The probe process becomes the session process | Transient manager-owned probe, disposed after the handshake, never reused (6.3) |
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

Methods moved from the controller (names kept): `onEvent`, `appendAssistantDelta`, `beginAssistant`, `finishAssistant`, `upsertTool`, `holdApproval`, `recordApproval`, `markInterrupted`, `markWaitingUnsent`, `activeRecord`, `saveActive`/`persist`, `commitActiveRead`/`confirmActiveRead`, `removeQueuedMessage`, `submitPrompt`, `cancel`, `turnInFlight`.

A runtime never reads or writes another runtime, the focus, or any window state. In particular it holds no presentation timestamps: when a card became visible is the controller's business (10.3). It reports changes through one callback: `onChange(runtime, { visible })`, where `visible` says whether something a page renders changed (section 14).

### 3.3 `SessionManager` (new, `src/app/session-manager.mjs`)

The only code that creates or disposes `CursorAdapter` instances.

Responsibilities:

- **Registry.** `runtimes: Map<conversationId, ConversationRuntime>` and `processes: Set<CursorAdapter>` — every adapter ever constructed and not yet confirmed disposed, including setup that failed halfway, abandoned restores and the status probe. Shutdown iterates `processes`, not `runtimes`, so nothing can be orphaned by a bookkeeping gap.
- **Owners.** Every adapter has exactly one owner for its whole life: one runtime, or the manager's `probe` field. Ownership is fixed at construction and never transferred (I1).
- **Capacity.** `reserve({ conversationId, workspace, providerSessionId })` is **synchronous**: it checks capacity, the writer lock and provider-session uniqueness, and records the slot before any `await`. This mirrors `CursorAdapter.reserveSessionSlot` (D-011) one level up.
- **Locks.** Delegates to `WorkspaceLocks` (section 7).
- **Lifecycle.** `start(draft)`, `restore(record)`, `end({ conversationId, sessionId, stopRunning })` (5.5), `onRuntimeTerminal(runtime)`, `disposeAll()`.
- **Status probe.** `checkStatus(cwd)` owns at most one transient adapter that only handshakes and is always disposed afterwards (6.3). It is not a runtime, holds no capacity slot and no lock, and is never handed to a runtime.
- **No presentation.** It does not know about the panel, focus, previews or the tray.

### 3.4 `WorkspaceLocks` (new, `src/app/workspace-locks.mjs`)

Pure, synchronous bookkeeping plus one synchronous resolver (`workspaceIdentity(dir)`) that uses `fs.realpathSync.native`, `fs.statSync(…, { bigint: true })` and a bounded parent walk for `.git`. Fully unit-testable with temp directories, junctions and symlinks.

### 3.5 `DeskPetController` (slimmed)

Keeps: CLI/auth/status, first-run, panel/bubble/pet visibility, pet position, desktop previews, History loading and the read-only `viewing` overlay, the **draft** conversation, **focus**, and the snapshot. Delegates conversation work to the focused runtime (or the manager). Its public method names stay, so `ipc.mjs` and `main/index.ts` change little.

New fields:

- `draft: { id, context }` — the not-yet-started conversation the composer targets when nothing live is focused. No process.
- `focusedId` — a runtime's conversation id or `draft.id`. Exactly one at a time.
- `viewing` — unchanged: a saved conversation shown read-only in the panel.
- `presentation` — main-clock epochs for approval arming: `panelShownAt` (when the panel began showing the current focused conversation) and `presentedAt: Map<requestId, time>` (when main received the panel's report that a card is on screen). Section 10.3.
- `authSeq` — a counter stamped on each handshake when it starts; a result is applied only if it is newer than the last applied one (6.3).

### 3.6 Adapter and connection

**No change required.** One `CursorAdapter` keeps one `AcpConnection`, one child and at most one write-capable session (D-011). The proposal relies on that: isolation between sessions is process isolation.

### 3.7 As implemented in PR 3 (limit 1)

PR 3 moves ownership without changing what the person sees. Where it stops short of the design above, it does so on purpose; PR 4 completes it.

- `DeskPetController.runtime` is the current conversation, from its empty draft to its end, so the snapshot keeps exactly today's fields. The separate `draft` object and `focusedId` arrive with PR 4.
- A runtime still holds one error slot for run and status errors, so they replace each other exactly as before. The split into a runtime run error and a controller status error lands with PR 4.
- Before a provider session is reserved, a runtime may stop its handshake-only process (a context change after a failed start, or a restore that needs the slot) and later get a fresh one. Once a session is reserved, its adapter is fixed. An adapter never moves between runtimes, and only `SessionManager` constructs or disposes one.
- Session start, restore, New conversation and context changes are serialized by `SessionManager.serialize`, like the old single adapter lock. Per-runtime locks arrive with PR 4.
- **Cleanup is confirmed only by an observed exit.** `CursorAdapter.dispose()` marks itself disposed before it waits, and `AcpConnection.dispose()` resolves after its kill timers even if no exit was seen, so neither proves anything. `SessionManager` forgets an adapter, and frees its runtime's slot, only once the child's exit was observed (or no OS process was ever spawned). Concurrent releases of one runtime share one operation, and a runtime that is still stopping can get no new adapter. A process that could not be confirmed stopped stays tracked and owned and keeps its slot: its late exit is still recorded, the next start retries the bounded stop once, and until then a new session is refused with "still stopping". Quit retries it once more and logs any that remain. A process that never exits at all is beyond what DeskPet can do from here; that belongs to #52.
- Two process-level differences, neither visible in the panel: (1) Check again's probe is disposed after its handshake and never reused (6.3); (2) Continue always restores in a fresh process, so a process left by an abandoned restore, or kept from a failed start, is stopped instead of being reused by the next conversation (I1).

### 3.8 As implemented: the first UI slice (limit 2)

This slice makes the backend reachable from the panel and the pet window. It changes no payload; its only new IPC route is the one Dismiss needs (below).

- The app passes `SHIPPED_MAX_LIVE_SESSIONS` (2, `session-limits.mjs`) to the controller. The constructor default stays 1, so the limit-1 compatibility branches (5.4) and their tests stay until they are removed.
- **Active now** (15.1) is a group at the top of History. It appears once a live conversation is not the one on screen, so a single live conversation keeps History as it was. Rows show the title, a status word and dot (5.3, the header's tones, names from `live-status.mjs`), the project chip, the queued count and unread replies; the group heading carries the capacity chip ("2/2 running", `aria-label="2 of 2 Cursor sessions running"`). Opening a row is `select-conversation` (presentation only).
- **End session…** on an Active now row is focus-first (5.5): it shows that conversation, and the confirmation under the composer arms only on the snapshot that shows it focused, bound to `activeSessionId` and the idle/running state. It closes by itself, sending nothing, when either changes. The panel header's **Conversation actions** menu (`SessionMenu.tsx`) opens the same confirmation directly for the conversation on screen. It shows only with limit 2 or more, and only while that conversation's live row is one Active now could end (`headerEndSession`); with limit 1 there is no menu.
- **Per-conversation drafts** (15.3), in the panel and in the Quick Bubble, each keyed by the focused conversation id. A send that comes back unsent after the person switched goes to its own conversation's draft.
- **Needs you elsewhere**: the panel's strip, the Quick Bubble's banner and the desktop bubble name a request waiting in another live conversation and open it through the existing routes. Its command is never shown outside its own conversation.
- With limit 2, New conversation and context switches no longer ask for confirmation or refuse during a reply: they only move focus to a draft. History's "New chat", the context menu and the composer's own "New chat" all work during a reply, without confirmation. With limit 1 the composer's "New chat" keeps its old rules (disabled during a reply, asks before ending the idle session).
- The snapshot's `setup` comes from the focused runtime, so a conversation still starting in the background never marks another one as starting.
- A start that fails before its session exists releases its process, slot and writer lock (5.1, `connecting → released`); a retry starts a fresh process. With limit 1 the process is still kept for the retry. The conversation, the draft included, stays in Active now as **Couldn't start** (`failed-starts.mjs`): it holds nothing, has no End session, and opening it shows it in the folder it was started in so the unsent text can be sent again. It stays listed through retries that fail as well, and goes away once one gets a session, or when the person dismisses it while the panel shows it (5.1).
- A conversation whose start took a slot keeps that attempt's context (`start-attempts.mjs`, the `draft: { id, context }` of 3.5 for conversations without a session yet). The snapshot's context and the retry's working directory come from it while it connects, after it fails and when it is retried; focusing it never rewrites the draft folder. New conversation never reuses it as the empty draft, so a draft whose start failed keeps its folder and its unsent text, and New conversation opens a fresh draft. A start refused before it takes a slot (capacity, writer lock) records nothing: the draft stays reusable with its text (15.3).

- **Notes under the panel header** (15.2, `docs/interface.md` 6.15), all derived from the snapshot and presentation only, except Dismiss:
  - The **at-capacity note**: a draft refused a start because every slot is taken shows "*used* of *limit* Cursor sessions are running. End one in History to start this conversation." with **Show** (opens History on Active now). Main sets the snapshot's `capacityRefused` (14.1, `capacity-refusal.mjs`) only for that conversation, only for a refusal at the limit (not a writer lock), and only with limit 2 or more. The note shows while that conversation is on screen (not a saved view) and every slot is still taken; a new start attempt of that conversation replaces it, and a freed slot forgets it, so it does not come back when the slots fill again. The error row does not repeat the refusal beside it. Continue at capacity is not covered: it is refused on a saved view, whose error row says so.
  - The **attention strip**: background live rows that are Failed, Disconnected or Couldn't start, named by title and folder (one: "**Failed** · *title* · *folder*" with **Open**, which is `select-conversation`; several: "**N conversations** need attention" with **Show**, which opens History). The focused row counts only while a saved conversation covers it. A problem the open panel already showed on the conversation itself (History and Settings do not count) is not announced again until that conversation's status changes (renderer memory only).
  - The **Couldn't start note**: when the conversation on screen is a Couldn't start one, it says that sending again retries it, with **Dismiss** (5.1).
- **Continue while another conversation runs** (11.3): with limit 2 main no longer answers a saved view with `RESUME_BUSY` while the focused conversation replies, waits or starts, and the panel's Continue keeps only its gate for the restore already in flight (`continue-action.mjs`). The restore's slot and folder lock are taken in `SessionManager.attach` before any process; a refusal there says what lets this conversation continue (`restoreCapacityMessage`, `heldFolderMessage`), stays as the saved view's note, and leaves the record read-only. With limit 1 the old wait stays, in main and in the panel.
- One IPC route is added: `dismiss-failed-start` (12).

Still to do: removing the limit-1 branches, the Windows smoke tests S1–S14 (18.3), and the snapshot measurements with two streaming sessions (14.3). The design screen (screen 27 in `docs/design/screens/`) and the interface spec (`docs/interface.md` 6.15) exist.

---

## 4. Identity model

| Id | Created by | Scope | Crosses IPC? | Used for |
|---|---|---|---|---|
| `conversationId` | DeskPet (`randomUUID`) at draft creation | Forever (file name in `conversations/`) | **Yes**, the only session handle the renderer has | Every session-targeted action, History, unread |
| `deskpetSessionId` (runtime instance) | DeskPet (`randomUUID`) when a runtime is created | One runtime, from reservation to disposal; a later Continue of the same conversation gets a new one | Only as an echo: main puts the focused runtime's value in the snapshot and `end-session` must return it unchanged (5.5) | Binding End session to the exact runtime the confirmation described |
| `providerSessionId` | Cursor (`session/new`) | That Cursor session | **No** | `session/prompt`, `session/cancel`, `session/load`; uniqueness check across runtimes |
| `adapter.generation` | Adapter, bumped on exit/dispose | One adapter | No | Drops late events and answers after a process ended |
| `requestId` (approval) | Adapter (`randomUUID`) | One held permission request | Yes (already, D-021) | Answering; looked up **inside the owning runtime** |
| `messageId` | DeskPet | One conversation | Yes (already) | Queued removal, unread, rich rendering |
| Workspace identity | `WorkspaceLocks` | One live runtime | No | Writer lock |

The snapshot's `sessions` array keeps its shape and now describes only the **focused** conversation's session (empty for a draft). The renderer reads `sessions.length` and `sessions[].active` (`composer.mjs`, `connection.mjs`, `history.mjs`, `first-run-help.mjs`, `PanelSettings.tsx`) to know whether the shown conversation has started, so keeping it avoids renderer churn in PR 4. `deskpetSessionId` stays in that row as the runtime instance id; the renderer does not read it today, and PR 5 uses it only to echo it back in `end-session`. It is not a provider id and grants nothing by itself: main still requires that the conversation is the one shown (12.1).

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
| `disconnected` | no | no | gone | Disconnected, until opened |

The slot and the lock are released **only after** `adapter.dispose()` resolves (exit observed, or the existing 5 s + 3 s kill path finished). Releasing earlier would let a new writer start in a folder while the old process may still be running a command.

`disconnected` frees the slot at once: `onUnexpectedExit` already means the process exited. The row stays in **Active now** so the person sees what happened; opening it (a presentation action) shows the saved, read-only conversation and removes the row. It never counts toward capacity. A Disconnected row has no Dismiss: opening it is enough.

A **Couldn't start** row (a `released` start kept in `failed-starts.mjs`, 3.8) holds no slot, lock or process either, but opening it keeps it, because its unsent text is waiting to be sent again. It can be **dismissed** without retrying, and only the way End session works (5.5), focus-first: the person opens it, and the panel offers **Dismiss** for the conversation it shows. `dismiss-failed-start` (12) is accepted only when that conversation is the panel's shown, focused one (I7, `runtimeForAction("panel", id)`), no saved conversation covers it, no retry is starting it, it is still a failed start, and it holds no adapter and no slot (a process still releasing refuses it, `PREVIOUS_STOPPING`). Main then forgets the entry and focuses a draft; the renderer drops that conversation's unsent text. It ends, cancels or releases nothing, because there is nothing to release. So no session-mutating IPC ever targets a background row, and Dismiss is not an exception to I7.

### 5.2 Transition owners

| Transition | Initiated by | Code path |
|---|---|---|
| draft → reserved | First message in a draft (`sendPrompt`), or `createSession` | `controller.sendPrompt` → `manager.start` |
| saved → reserved | **Continue in Cursor** | `controller.continueConversation` → `manager.restore` |
| connecting/starting/restoring → released | Failure, cancel, abandon, shutdown | Runtime reports; manager disposes and releases |
| ready/working → ending | **End session** on the shown conversation (5.5) or shutdown | `controller.endSession` → `manager.end` |
| reserved/connecting/starting/restoring → released | **End session** during setup (with `stopRunning: true`) acts as the existing setup cancel | `controller.endSession` → reservation cancel, then dispose |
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
- **End session** is new and explicit, and it only ever acts on the conversation the panel shows (5.5). On a `ready` runtime it ends after one confirmation. On a `working` (or starting/restoring) runtime the confirmation says the reply will be stopped, and the IPC call must carry `stopRunning: true`. The manager cancels the turn (which answers waiting approvals `cancelled`, per D-021), waits up to 5 s for the turn to settle, then disposes. The record is saved `ended` (or `interrupted` if the turn did not settle).
- **Hide panel**, **switch conversation**, **Stop** (current turn only) and **End session** are four different actions, each with its own control (issue #30 UX scope).

**Compatibility while the limit is 1 (PRs 3–4).** With `maxLiveSessions === 1`, `newConversation` and `switchContext` keep today's behavior (refuse while busy; end the idle session), so the shipped product does not change before the UI exists. The branch is deleted in PR 5 when the default becomes 2. Tests run both limits.

### 5.5 Ending a session that is not on screen (review finding 2)

The ownership rule (I7) says a mutation is accepted only for the conversation the sending surface shows. Revision 1 also offered **End session** on a background History row, which that rule would refuse. Two coherent options were evaluated:

| | Option A — focus-first | Option B — narrowly authorized background end |
|---|---|---|
| Flow | History row → **End session…** focuses that conversation, then its confirmation opens over it; confirm ends the shown conversation | History row → main issues a single-use confirmation token for that row; confirm sends the token; main ends the bound runtime without it being shown |
| Authorization | The existing rule (I7), unchanged | A second authorization class ("acting on a conversation not on screen") with its own token store, expiry and replay rules |
| Stale UI | Confirmation names `conversationId` + `deskpetSessionId`; both must still match the shown conversation and its current runtime | Token binds the runtime; still needs expiry, single use, and refusal when the row changed |
| What the person sees | The conversation being ended, its last reply and its status, behind the dialog | Only the row's title and status |
| Clicks | Row menu → End session… → Confirm (3) | Row menu → End session… → Confirm (3) |
| Side effects | Focus moves to the conversation (a presentation change only, I11); its draft and the previous draft are kept | None on focus |
| New code | One IPC action | One IPC action plus a token mechanism and its tests |

**Decision: Option A.** It costs no extra clicks, adds no new authorization class, and the person sees exactly what will end. Option B's only advantage, not moving focus, does not outweigh a second permission path that must be kept correct forever.

**Contract.**

1. **History row menu → "End session…"** calls `select-conversation { id }` (presentation only) and closes History, so the panel shows that conversation. When the next snapshot shows that conversation focused, the panel opens the End session confirmation **for that snapshot's** `focusedConversationId` and the focused runtime's `sessions[0].deskpetSessionId`. Choosing **End session…** in the panel header's overflow opens the same confirmation directly.
2. The confirmation text comes only from main's snapshot of the focused conversation: title, context label and status ("**Refactor tests** · deskpet · Working. Stop the reply and end this Cursor session?" or "… · Ready. End this Cursor session?"). Local History is kept either way, and the dialog says so.
3. The dialog keeps the `conversationId` and `deskpetSessionId` it was opened for. It closes itself, without sending anything, when a snapshot shows a different focused conversation, a different `deskpetSessionId`, or a status change between idle and running (it reopens only on a new user action).
4. **Confirm** sends `end-session { conversationId, sessionId, stopRunning }`. Main accepts it only when (12.1): it came from the panel window; the panel is open and shows that conversation as focused (not a saved view); a live runtime exists for it **and** its `deskpetSessionId === sessionId`; and, if the runtime is starting, restoring or working at the moment main processes the call, `stopRunning === true`. A confirmation made while the session was idle therefore cannot stop a turn that started afterwards: it is refused and the panel asks again.
5. Everything else is refused with one generic message. Nothing is retried or redirected to another conversation.
6. **Stop** (composer, current turn only) and **End session** (header overflow and History menu, never next to Stop) stay separate controls and separate IPC actions. End session never cancels or ends any other runtime.
7. After ending, focus stays on that conversation, now ended and read-only like any saved one. **New conversation** returns to the draft, whose text the renderer kept (15.3).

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

### 6.3 Status probe (review finding 3)

`refreshStatus` ("Check again") needs an `agent acp` handshake when nothing is live. Revision 1 let that probe process become the next session's process, which contradicted single ownership (I1). Two policies were weighed:

1. **Transient probe**, owned by the manager, disposed as soon as the handshake answers, never transferred.
2. **Transfer**: an atomic handover of the probe into a runtime, re-validating cwd, generation, auth freshness and capacity at the moment of transfer.

**Decision: transient probe.** Reuse saves one process start on the first message after an explicit Check again, which is rare. A handover protocol would add a second way for an adapter to enter a runtime, with its own races (probe exits mid-transfer, context changed, capacity filled), for no demonstrated need. Today's reuse goes away; that is the only behavior change.

**Contract (`SessionManager.checkStatus(cwd)`):**

| Question | Answer |
|---|---|
| Who owns it before, during and after authentication | The manager's single `probe` field (`{ adapter, promise, seq }`) and the `processes` registry, from construction until `dispose()` resolves. Never a runtime, never in `runtimes`. Nothing subscribes to its events except the manager, which ignores them (its exit is not anyone's disconnect) |
| What it may do | `initialize` and `authenticate` only (`getAuthStatus`/`recheckAuth`). Never `session/new`, `session/load` or `session/list`, so it can never run a tool; it is not a writer and takes **no workspace lock** |
| Which cwd | The draft's context folder, as today. Harmless because it never opens a session |
| When it ends | In the `finally` of `checkStatus`, success or failure: the result is mapped, then `dispose()` runs; the field clears and the adapter leaves `processes` when `dispose()` resolves |
| Live sessions exist | No probe: the cached auth of a live adapter is reported (today's busy branch). A runtime still in setup reads login itself, so the check returns without spawning (today's `sessionInit` branch) |
| Concurrent checks | Deduplicated: a check while `probe` exists returns the same promise. At most one probe exists |
| Capacity | A probe holds **no** session slot and never blocks a start. Process ceiling: `agent acp` processes ≤ `maxLiveSessions + 1`, where the +1 is only ever the probe |
| A message is sent during a check | The start reserves its slot synchronously and spawns **its own** adapter, which runs its own handshake (D-014 already re-reads login on a retry). It never waits for, reads from or adopts the probe. The probe finishes and is disposed independently |
| Two results racing | Each handshake (probe or session) takes `authSeq` when it starts; the controller applies a result only if its seq is greater than the last applied one. A slow probe cannot overwrite the login state a newer session handshake reported |
| Probe failure | Only the status line changes, through the existing fixed messages (`connection-failed`, CLI missing, not logged in). No runtime, queue or record is touched; the next check starts a fresh probe |
| Shutdown | `closed` is set first, so no new probe starts; `disposeAll()` iterates `processes`, which includes a probe in flight; the pending check resolves with a shutdown error |

### 6.4 Cleanup ownership

- Every adapter (runtime or probe) is constructed by the manager and added to `processes` before its first `await`. It leaves the set only after `dispose()` resolves.
- A runtime that fails setup is disposed by the manager in the same `finally` that releases its slot.
- `disposeAll()` (quit) disposes everything in `processes` in parallel with `Promise.allSettled`, each bounded by `AcpConnection.dispose`'s existing 5 s graceful + 3 s forced timers. Quit keeps today's sequence and bounds (settle reads and History writes, answer approvals, write records, dispose processes, wait for the store); because disposal runs in parallel, two sessions do not double the wait.
- **What DeskPet owns.** Only processes it spawned (the `agent acp` children in `processes`) and, if Q6 shows they survive, their descendants **positively identified** by parent PID and creation time (18.4). DeskPet never terminates anything by image name (`electron.exe`, `node.exe`) or by `taskkill /T`.
- **Grandchildren.** `child.kill()` on Windows terminates that `node.exe` only. Shell commands the agent started may survive a forced kill. This is an existing risk that doubles with two sessions; Q6 says how to verify it, and 18.4 the only cleanup that would be acceptable. No cleanup is implemented by this proposal.
- **What a forced kill of DeskPet itself cannot guarantee.** If DeskPet's main process is killed, none of this code runs. Then only two things hold: the agent processes lose their stdin and may exit by themselves (Q5, unverified), and on next launch the store revives the conversations as `interrupted` and nothing is shown live (I12). 18.4 states how S10 checks this without touching other applications.

---

## 7. Project safety: writer locks

### 7.1 Policy

At most one live runtime per **workspace scope**, regardless of whether it is idle or working (an idle Cursor session can still be told to write). Two scopes conflict when they are the same folder or one contains the other. A conflicting start or Continue is refused before anything starts; the message stays in the composer and the note names the other conversation (DESIGN.md 13.8 wording, adapted to one agent): "**{title}** already has a Cursor session in **{folder}**. End it, or ask in General." A Continue can only `session/load` in the folder it recorded, so its refusal says what makes room instead (`heldFolderMessage`): "“{title}” already has a Cursor session in {folder}. End it in History (Active now) to continue this conversation."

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
| I1 | Every adapter has exactly one owner for its whole life — one runtime, or the manager's status probe — and is never transferred, reassigned or reused | Manager constructs runtime adapters only inside `start`/`restore` and probe adapters only inside `checkStatus`; no code path moves an adapter between them; runtime holds it `readonly` |
| I2 | An adapter event mutates only the runtime it was subscribed for | Subscription closure binds the runtime; runtime drops events when `source !== this.adapter` or `event.sessionId` (when present and the runtime has one) differs from its `providerSessionId` |
| I3 | Live slots ≤ `maxLiveSessions`; `agent acp` processes ≤ `maxLiveSessions + 1`, and the extra one can only be the status probe | Synchronous `reserve`; single deduplicated `probe` field (6.3) |
| I4 | No two live runtimes have conflicting workspace scopes | `WorkspaceLocks.acquire` inside `reserve`; release after dispose |
| I5 | A provider session id is live in at most one runtime | `reserve` checks it; Continue on a live id focuses instead |
| I6 | Every session-targeted IPC names a conversation id; main resolves the target only from that id | `ipc.mjs` validators; controller has no "current session" fallback for these actions |
| I7 | A mutating action is accepted only for the conversation the sending surface shows right now. There are no exceptions: End session on a background conversation focuses it first (5.5) | `controller.shownConversation(surface) === conversationId` |
| I8 | Approvals and queued messages are found only inside their own runtime | `runtime.approvals.get(requestId)`; `runtime.queue.removePending(messageId)` |
| I9 | Work on one runtime never waits on another runtime's lock | Per-runtime locks; manager bookkeeping is synchronous |
| I10 | Every adapter ever created is disposed by quit | `processes` registry |
| I11 | Focus and viewing changes never call adapter or queue methods | Code review rule + test with a spy adapter |
| I12 | Nothing is shown live unless a runtime in this process is in a live state | Snapshot `live[]` built only from the manager; stored `status: active` is revived as before |
| I13 | A queued prompt is sent only by the queue it was submitted to, to that queue's session | `TurnQueue` is per runtime; entries keep `sessionId` (already) |
| I14 | Failure in runtime A changes no state of runtime B | All failure handling is runtime-local; tests compare B's projection before and after |
| I15 | End session acts only on the runtime instance its confirmation named, and never stops a turn the confirmation did not mention | `end-session` must match the shown conversation **and** its `deskpetSessionId`; `stopRunning` required if a turn or setup is running when main processes it (5.5) |
| I16 | Allow once is accepted only when the card has been actionable for `APPROVAL_ARM_MS` since the latest event that made it actionable; every timestamp is taken by main; Deny is never delayed | Controller presentation epochs + main focus epoch (10.3) |
| I17 | A status probe never opens a session, holds no slot and no lock, and its result never overwrites a newer handshake result | `checkStatus` contract and `authSeq` (6.3) |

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
- `answer-permission { conversationId, requestId, decision, fingerprint }` is looked up **only in that runtime's** approvals, and is accepted only when the panel is open and shows that conversation as focused (not a saved view). Allow once additionally needs the arming rule below; Deny does not.
- Expiry stays 10 minutes per request. A background request that nobody looks at is denied on expiry exactly like today.
- Putting Dinosaurio away denies every waiting request **in every runtime** (nothing on screen can show any of them), consistent with D-021.
- Quit answers every runtime's requests `cancelled` before disposing, as today for one.
- The tray's "Needs you" and the pet's attention summarize across runtimes. The pet window still cannot answer anything.

#### 10.3.1 Approval visibility and arming (K9, review finding 1)

Revision 1 armed Allow once from `max(approval.createdAt, runtime.focusedAt)`. That misses every way a card can disappear and come back **without** the focused conversation changing: History or Settings covering it, the panel hidden and reopened, the panel losing focus. Today main checks only `createdAt` and panel focus, and relies on the renderer's own re-arming when a card remounts; with requests waiting in background conversations that renderer-only safeguard is not enough.

**Rule.** For one specific request *r* in runtime *R*, Allow once is accepted only when all four conditions hold **now** and the latest of their start times is at least `APPROVAL_ARM_MS` (1 s) ago:

| # | Condition (all must hold now) | Start time (epoch) | Owner | Becomes true | Becomes false (epoch cleared) |
|---|---|---|---|---|---|
| C1 | *r* is waiting in *R* | `approval.createdAt` | Controller, main clock (`now()`) | `holdApproval` | Answered, expired, denied, process lost |
| C2 | The panel is open and shows *R*'s conversation as focused, not a saved view | `panelShownAt` | Controller, main clock | Panel opens on it; focus moves to it; a saved view over it closes | Panel closed or hidden; focus moves away; a saved view opens over it |
| C3 | The panel window is visible, not minimized and focused | `panelFocusedAt` | `src/main/index.ts`, main clock (exists today) | Window `focus` | `blur`, `hide`, `minimize` (exists today) |
| C4 | The panel's latest **presentation report** for this conversation lists *r* | `presentedAt[r]` | Controller, main clock, stamped **on receipt** | First report listing *r* after a report (or a C2 reset) that did not | A report omitting *r*; any C2 change clears every `presentedAt` |

`armedAt(r) = max(approval.createdAt, panelShownAt, panelFocusedAt, presentedAt[r])`; Allow once is accepted iff C1–C4 hold and `now() − armedAt(r) ≥ APPROVAL_ARM_MS`. Otherwise it is refused with the existing "Allow once isn't ready yet. Try again in a moment." and nothing is answered. The fingerprint and "input unchanged" checks of D-021 still follow.

**Presentation report.** A new one-way message from the panel window, `deskpet:approval-presented` with `{ conversationId, requestIds }`: the ids of the cards that are rendered in the message list **and** intersect its visible area (an `IntersectionObserver` on each card) **and** are not covered by History, Settings, a saved view or any other overlay. The renderer sends the full set whenever it changes, including the empty set when an overlay opens, and once after each snapshot that changes the focused conversation or its approvals. It never sends a time.

Main accepts a report only from the trusted panel window (D-020 sender check), only when `conversationId === shownConversation("panel")`, and keeps only ids that are waiting in that runtime; anything else is ignored. Reports and IPC replies from one window arrive in send order, so a report produced before a switch cannot be applied after it: it names the old conversation and is dropped.

**Why the renderer is involved at all, and why it cannot weaken the rule.** Main cannot see overlays or scrolling; only the panel can. So the report is an input, but only as an **additional** condition and an **additional** max term: it can make Allow once later or impossible, never earlier. Every time is main's own clock, so a renderer cannot back-date anything. A compromised panel renderer could falsely report a card as shown, but it could already click Allow once after a second today; the delay protects a person from an accidental click, and the fingerprint, single-use and sender checks protect against the rest. Without any report, Allow once is refused (fail closed).

**Deny is never delayed.** Deny needs only C1 and C2 (the request is waiting and the panel shows its conversation), exactly as today. It ignores C3, C4 and the arming time. A Deny from a stale card whose conversation is no longer shown is refused; the request keeps waiting and is still denied by expiry, hiding or Stop.

**Transitions** (each is an acceptance scenario in T14):

| # | What happens | Effect on *r* |
|---|---|---|
| A1 | *r* arrives while its conversation is in the background | C1 true; C2 false. Only "Needs you" (attention strip, tray, pet). Allow once refused |
| A2 | The person switches to that conversation (attention strip **Open**, History) | `panelShownAt = now`, every `presentedAt` cleared; the panel renders and reports *r* → `presentedAt[r] = receipt`. Allow once from 1 s after the later of the two. A click that lands where **Open** was is refused |
| A3 | History or Settings opens over the conversation | Report without *r* → `presentedAt[r]` cleared → refused |
| A4 | History or Settings closes | Report with *r* → `presentedAt[r] = now` → armed 1 s later, even though focus and the focused conversation never changed |
| A5 | The panel is hidden (Esc, close button, tray) and reopened | Hide clears C2 and C3; reopen sets `panelShownAt` and, on window focus, `panelFocusedAt`; a fresh report sets `presentedAt[r]`; armed 1 s after the latest |
| A6 | The panel loses focus and regains it | `panelFocusedAt` cleared, then reset on focus; `presentedAt[r]` is kept (the card stayed on screen) but `max` makes the 1 s restart from the refocus |
| A7 | *r* appears while the panel is already focused on its conversation | `createdAt` and then `presentedAt[r]` are the latest; armed 1 s after the report |
| A8 | Rapid navigation A → B → A within a second | Each switch resets `panelShownAt` and clears `presentedAt`; B-reports are ignored for A's cards; Allow once only 1 s after the last switch **and** a report made after it |
| A9 | Requests waiting in A and in B | Each has its own `createdAt` and `presentedAt`; only the shown conversation's cards can be presented; answering one changes no other request's epochs |
| A10 | The card is scrolled out of the visible list (a long reply pushed it up) | Report without *r* → refused until it is scrolled back and reported again |
| A11 | A saved conversation is opened over the focused one (History browse) | C2 false (`shownConversation("panel")` is the saved id) → refused; closing the view counts as A2 |
| A12 | Deny in any of A2–A10 while C1 and C2 hold | Accepted at once |

Main keeps passing `isFocused` and `focusedSince` to `dispatchIpc` as today; the controller adds `panelShownAt` and `presentedAt`. The renderer's own visual arming in `PermissionCard` stays as presentation only.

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

What disappears: ending another conversation before a restore, `replaceAdapter` on the active session, `RESUME_BUSY` ("wait for the current reply"; with limit 2 it is gone, and it stays only for the limit-1 branches), and `resumeOwner`. What stays: one Continue in flight at a time (`resumeInit`), abandon on navigation, the token checks, and never falling back to `session/new`.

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
| `answer-permission` | panel | `{ conversationId, requestId, decision, fingerprint }` (unchanged) | Shown conversation; that runtime's approvals; Allow once needs the arming rule (10.3.1), Deny does not |
| **`approval-presented`** | panel (one-way `send`, like `deskpet:panel-draft`) | `{ conversationId, requestIds: uuid[] }` (at most 8) | Ignored unless the conversation is the panel's shown one; only ids waiting in that runtime are kept; main stamps the receipt time (10.3.1). Returns nothing |
| **`end-session`** | panel | `{ conversationId, sessionId, stopRunning: boolean }` | The panel's shown, focused conversation; its live runtime's `deskpetSessionId` must equal `sessionId`; `stopRunning` must be `true` if that runtime is starting, restoring or working when main processes the call (5.5). There is no background variant |
| **`dismiss-failed-start`** | panel | `{ conversationId }` | The panel's shown, focused conversation, not covered by a saved view; it must be a Couldn't start one with no start in progress, no adapter and no slot (5.1). Forgets the failed start and focuses a draft; ends, cancels and releases nothing. There is no background variant |
| `select-conversation` | panel | `{ id \| null }` (unchanged shape) | Live id → focus runtime; saved id → read-only `viewing`; `null` → focused. Presentation only (I11); it is also the first step of History's "End session…" (5.5) |
| `continue-conversation` | panel | `{ id }` (unchanged) | 11.3 |
| `new-conversation` | panel | `{}` (unchanged) | Focus a draft (5.4) |
| `switch-project-context` / `switch-general-context` / `pick-directory` / `use-general-chat` | panel | unchanged | Draft context only |
| `delete-conversation` | panel | unchanged | Refused for any **live** conversation, not only the focused one |
| `rename-conversation` | panel | unchanged | Live → runtime meta and its record; saved → store |
| `mark-seen` / `quick-mark-seen` | panel / pet | unchanged | Shown conversation only (already) |
| others | — | unchanged | — |

Preload changes are mechanical: `sendPrompt({ conversationId, text })`, `cancel({ conversationId })`, `removeQueued({ conversationId, id })`, `endSession({ conversationId, sessionId, stopRunning })`, `dismissFailedStart({ conversationId })`, `reportApprovalsPresented({ conversationId, requestIds })`. The renderer takes `conversationId` and `sessionId` from the snapshot it rendered, never from user input.

### 12.1 Ownership validation, step by step

For every session-targeted action:

1. **Sender.** `assertSender(event, route.windows())` and the D-020 entrypoint check: the call came from the window allowed for this route, showing its own trusted page.
2. **Shape.** `validate.mjs` exact-object check; ids are UUIDs; `text` passes `validatePrompt`.
3. **Surface shows it.** `controller.shownConversation(surface) === conversationId`. The panel must be open (and for send/cancel/remove/answer, not on a saved `viewing`); the Quick Bubble must be open and not hidden. A late call after the person switched conversations is refused (send: `unsent`, so the draft returns to that conversation's composer).
4. **Exists.** The id is the draft or a live runtime (`manager.get(id)`). Unknown ids are refused with the same generic message as a mismatch, so the renderer cannot probe which ids are live.
5. **Sub-object belongs to it.** `requestId` in `runtime.approvals`; queued `id` in `runtime.queue.pending`; for `end-session`, `sessionId === runtime.deskpetSessionId`; for `dismiss-failed-start`, an entry in `failedStarts`. Never a global search.
6. **State still matches what was confirmed.** `end-session`: `stopRunning` is required if the runtime is starting, restoring or working now. `answer-permission` with Allow once: the arming rule (10.3.1).
7. **Act** on that runtime only.

A compromised renderer can therefore only act on the one conversation it is already showing, through the same narrow actions it has today plus End session on that same conversation. Session ids are resolved only from main's own maps; a provider session id is never accepted from a renderer.

---

## 13. Security boundaries

| Requirement | How it holds |
|---|---|
| Cursor ACP stays in Electron main | Manager, runtimes and adapters live in main; renderers get snapshots only |
| Narrow, validated IPC | Section 12; only ids, text, booleans |
| Renderer cannot target unauthorized session ids | Provider ids never leave main; conversation ids are accepted only when shown (12.1 step 3) |
| One conversation cannot approve, cancel or end another's operations | Runtime-scoped lookup + shown-conversation check (I7, no background exception); End session bound to the runtime instance (I15); Allow-once arming from main-owned epochs (I16) |
| Deny-by-default unchanged | No change to `decidePermission`, `answerableRequest`, timeouts, or `allow-always` handling |
| No automatic approval | Unchanged; locks add refusals only |
| No new process/file/command access for renderers | No new capabilities in preloads; `end-session` takes two ids and a boolean; `dismiss-failed-start` takes one id; `approval-presented` takes ids only and can only delay Allow once |
| Timestamps used for authorization | Taken only by main (`now()` in the controller, window events in `index.ts`); renderers never send a time |
| No cross-project leakage | Each runtime's messages, steps and approvals live in that runtime; the snapshot carries full content only for the focused conversation and **summaries** (title, context label, status, counts) for others |
| Logs | Failure kinds and system codes only (D-016 amendment); runtime logs add the conversation's position (`session 1/2`) at most, never ids or paths |

---

## 14. Snapshot and performance (Issue #39)

### 14.1 Shape

The focused conversation keeps **exactly** today's top-level fields (`messages`, `phase`, `activity`, `tools`, `approvals`, `queued`, `error`, `conversation`, …), so the renderer keeps working in PR 4 without layout changes. Added:

```js
focusedConversationId: "uuid",
capacity: { used: 1, limit: 2 },
capacityRefused: false,        // the shown draft was refused a start at the limit and every slot is still taken (3.8)
live: [{                       // one row per live runtime, plus disconnected ones not yet opened and failed starts
  conversationId, title, context: { kind, label },
  status: "starting" | "restoring" | "working" | "needs-you" | "ready" | "completed" | "failed" | "start-failed" | "disconnected" | "ending",
  focused: boolean, unread: number, queued: number, since: number,
}],
```

`history.items[].live` becomes true for every live conversation (not only the current one). `approvals` keeps listing only the focused conversation's cards; `needsYou.count` and the tray summarize all runtimes. The runtime instance id appears only as the focused conversation's `sessions[0].deskpetSessionId`; `live[]` rows carry none, because End session only ever targets the focused conversation (5.5). Arming epochs are not in the snapshot; the panel learns readiness only by its own presentation and the answer's result.

### 14.2 Publish rule

- Events of the **focused** runtime publish as today (every delta).
- Events of a **background** runtime publish only when its `live[]` row, its History row's rendered fields, the unread summary, the pet summary or the tray state changes. Streamed text and tool updates of a background conversation are not in the snapshot, so they publish nothing. Its `updatedAt` changes are coalesced to at most one publish per second.

This keeps the broadcast rate with two streaming sessions at about today's single-session rate, and it is consistent with the `subscribeSnapshot` contract (Issue #35): the controller still publishes after every change a page can see.

### 14.3 What to measure before PR 5 (not a refactor)

Opt-in diagnostics from #39 (`DESKPET_DIAG_SNAPSHOT=1`, counts and sizes only, never content): serialized bytes per publish, `snapshot()` build time, publishes per second per window, during (a) one long streamed reply, (b) two concurrent streamed replies with the panel open on one, (c) a 500-conversation History.

Proposed thresholds that would justify further work: p95 build time > 4 ms, p95 payload > 256 KB, or sustained > 30 publishes/s per window. If exceeded, the first step is coalescing focused deltas to one publish per animation frame with a guaranteed final publish; the second is splitting a small pet projection from the panel's. A generic event bus is not proposed.

Required before multi-session: only the publish rule in 14.2. Everything else is measure-first.

---

## 15. Minimal UX for concurrent sessions

Uses existing Hearth Balloon components and tokens only (`--dp-state`, `--dp-ok`, `--dp-danger`, `--dp-fur`, `--dp-chip`, `--dp-line`). No new artwork. The approved screen is `docs/design/screens/day-27-active-now.png` (and `night-27-active-now.png`); the built interface is specified in `docs/interface.md` 6.15.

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

- **Active now** sits above Today and lists every live runtime and any Disconnected one not yet opened. The dot and word come from 5.3: Working (`--dp-fur` with halo), Needs you (`--dp-state` with halo), Completed (`--dp-ok` + "New reply"), Ready (`--dp-ok`), Failed / Disconnected (`--dp-danger`), Starting/Restoring (`--dp-state`).
- The row menu (⋯) has only **Open** and, for a live row, **End session…**. **End session…** is focus-first (5.5): it opens the conversation and then its confirmation, so the person always sees what will end. There is no Stop in History: stopping a reply happens in that conversation's composer, after opening it, so no row action mutates a background session (I7).
- `2/2 running` is a chip on the History header, `aria-label="2 of 2 Cursor sessions running"`. Hidden while no session is live.
- History rows of saved conversations stay as today (#20 owns search, filters and grouping; this only adds the group).
- While Active now shows, the list below it is headed "Other conversations" and does not repeat a conversation listed in Active now (`historyRows` in `active-now.mjs`); with the group hidden, the live conversation on screen keeps its ordinary row.

### 15.2 Panel

- Header status line keeps describing the focused conversation (6.1). Its context label is always visible, so the selected project is clear.
- Under the header, one line each, the same strip pattern as 6.14's "New reply in …" line (`docs/interface.md` 6.15 has the copy and the order). Each fact has one line, so none repeats another:
  - a request waiting in another conversation: the **Needs you** strip, with **Review**;
  - another conversation that is Failed, Disconnected or Couldn't start: the **attention strip**, "**Failed** · *title* · *folder*" with **Open**, or "**N conversations** need attention" with **Show**, `aria-live="polite"`;
  - unread replies elsewhere, completed ones included: the unread strip (6.14), unchanged.

  Opening switches focus and Show opens History; none of them answers, stops or ends anything. Names are title and folder only: a background conversation's transcript, prompt or command never appears outside it.
- **Stop** stays in the composer and stops only the focused conversation's turn.
- **End session…** lives in the header's overflow (and, focus-first, in the History row menu), never next to Stop. Its confirmation follows 5.5: it names the conversation, its folder and whether a reply will be stopped, and it closes itself if the focused conversation or its runtime changes underneath it.
- At capacity, sending in a draft keeps the text and shows under the header: "2 of 2 Cursor sessions are running. End one in History to start this conversation." with **Show** (opens History on Active now). The numbers come from the snapshot's `capacity`. No button ends anything from this note, and nothing is evicted or cancelled to make room. After ending one, **New conversation** returns to the same draft with its text (15.3). The note goes away when a slot frees, when the person sends again from that draft (the new attempt decides), or when another conversation is shown; coming back to the draft while every slot is still taken shows it again (3.8).
- When the conversation on screen is a Couldn't start one, a note says sending again retries it, with **Dismiss** (5.1), which removes it from Active now with its unsent text.

### 15.3 Drafts

Each conversation id gets its own composer text in the panel renderer's memory (a `Map<conversationId, string>`), restored on switch. The draft conversation keeps its DeskPet id while it is empty in main's view (D-014's empty-draft reuse), so returning to it with **New conversation** restores its text. Drafts are never sent to main, never persisted (unchanged privacy posture), and the existing `deskpet:panel-draft` boolean reports whether the **shown** conversation's draft has text (D-018 unchanged). The Quick Bubble keeps its own draft (D-018).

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
| End session confirmed while idle, but a turn started before main processed it | Refused (`stopRunning` now required); nothing stopped; the panel asks again (I15) |
| End session while working with `stopRunning` | Cancel (approvals `cancelled`), bounded wait, dispose, record `ended`/`interrupted`, slot freed after exit |
| End session for a conversation that is not shown (stale dialog, crafted call) | Refused; no runtime touched (I7) |
| Dismiss for a Couldn't start conversation that is not shown, is retrying, or has a session or slot again | Refused; nothing forgotten, no runtime touched (5.1, I7) |
| A background conversation fails or its process exits while another is on screen | The attention strip names it by title and folder; nothing else on screen changes |
| End session with an old `sessionId` (A was ended and Continue restarted it while a dialog stayed open) | Refused; the new runtime keeps running (I15) |
| Allow once right after a switch, an overlay closing, or refocus | Refused "isn't ready yet"; accepted once the card has been actionable for 1 s (10.3.1) |
| Presentation report for a conversation no longer shown | Ignored; it cannot arm anything |
| Check again while a message is starting a session | The start spawns its own process; the probe is disposed on its own; the older result never overwrites the newer (I17) |
| Status probe crashes or times out | Status line shows the fixed connection message; no runtime affected; next check starts a new probe |
| Quit with two working sessions | Both records saved `interrupted`, approvals cancelled, both processes disposed in parallel, bounded waits |
| Quit during a status check | Probe disposed with the rest; the check resolves with the shutdown error |
| Main process killed (crash, End Task) | No DeskPet cleanup runs. Agents may exit on stdin EOF (Q5, unverified); their grandchildren may survive (Q6). On next start records are revived `interrupted` and nothing is shown live. Verified by S10 without touching other applications (18.4) |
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
| **Background End session from History with a confirmation token** (finding 2, option B) | A second authorization class with token expiry and replay rules, for the same click count as focus-first; the person would end a session without seeing it (5.5) |
| **Stop a background reply from its History row** | Same exception to I7 for little gain; opening the conversation first costs one click and shows what is being stopped |
| **Arm Allow once from `max(createdAt, focusedAt)`** (revision 1) | Misses overlays, hide/reopen and refocus on the same conversation (10.3.1) |
| **Renderer-supplied arming timestamps** | A renderer could back-date them; main must own every time used for authorization |
| **Arm from main-observable events only** | Main cannot see History, Settings or scrolling covering a card; without the presentation report those transitions would not re-arm |
| **Transfer the status probe into the next session** (finding 3, option 2) | Needs an atomic handover protocol and its races for one saved process start after a rare action (6.3) |
| **Terminate by image name** (`taskkill /IM electron.exe`, `/IM node.exe`) | Kills unrelated Electron apps, Cursor IDE/CLI processes and user workloads (18.4) |
| **`taskkill /T` for agent descendants** | Follows parent PIDs without checking creation time, so a reused PID can pull in an unrelated process (Q6) |
| **Windows Job Object (kill-on-close) for agents** | The cleanest guarantee, but needs native code or a new dependency (D-008: few dependencies). Revisit only if Q6 shows real orphans and the PID-based fallback is not enough |

---

## 18. Test strategy

### 18.1 Fixture changes (PR 3)

`src/app/fake-cursor-agent.mjs` gains: one record per spawned child (`spawns[i]` with its `cwd`, its own message log, its own `respond`/`notify`/`exit` helpers), deferred `session/prompt` results so a turn stays open while another child streams, and `exitChild(i, code)`. Existing tests keep using the single-child helpers, which point at the latest child.

### 18.2 Deterministic acceptance tests (T15 in PR 3, the rest in PR 4)

New files: `src/app/session-manager.test.mjs`, `src/app/workspace-locks.test.mjs`, `src/app/controller-concurrent.test.mjs`; additions to `src/app/ipc.test.mjs`. All run with `maxLiveSessions: 2` against the real controller, manager, runtimes, adapters and `TurnQueue`, with only the child process faked.

| # | Test | Asserts |
|---|---|---|
| T1 | Two projects concurrently | Two spawns with different `cwd`s; both `session/prompt` in flight at once (deferred results); both complete; two records written |
| T2 | Background streaming isolation | While B is focused, A streams deltas and tool updates: B's projection (messages, phase, activity, tools, error) is deep-equal before/after; A's transcript is complete when focused again; no publish carries A's text while B is focused |
| T3 | Session-targeted cancel | `cancel { A }` sends `session/cancel` only on child A with A's provider id; B's turn completes normally |
| T4 | Independent queues | Queue 2 prompts in A and 1 in B; `remove-queued { A, id }` removes only A's; finishing A drains A's queue to child A only; B's order unaffected |
| T5 | Permission ownership | Request in A while B focused: no card in snapshot `approvals`; `needsYou` counts it; `answer-permission` (Allow or Deny) naming A while B shown is refused; naming A's `requestId` with B's id is refused; a presentation report naming A while B is shown is ignored; after focusing A and a report, Allow once follows T14; B's adapter receives nothing |
| T6 | Failure isolation | Exit child A mid-turn: A `disconnected`, reply `error`, queued `unsent`, record `interrupted`, slot/lock freed; B keeps streaming and completes; no `provider_disconnected` handling touches B |
| T7 | Writer locks | Refused: same folder; trailing separator; `..` segments; case variant (win32); junction/symlink to it (`symlinkSync(…, "junction")` on Windows CI); ancestor; descendant; sibling inside one Git work tree (temp `.git` dir); parent of a submodule (`.git` file). Allowed: two unrelated temp folders; a separate worktree root (`.git` file). Identity failure refuses. Lock released only after dispose resolves |
| T8 | Capacity | Third start refused unsent with no spawn; racing two starts for one free slot yields exactly one spawn; Continue at capacity refused; process count never exceeds limit + 1, and the extra process is always the probe, across interleavings of start, Check again and Continue |
| T9 | Rapid switching | 50 random focus/select/new-conversation/context switches while A and B stream: no adapter or queue method called by a switch (spy), no cancel, transcripts intact, `focusedConversationId` always one valid id |
| T10 | Restart and restore | Shutdown with two active → both records `interrupted`; new controller over the same store: `live` empty, no spawn; Continue A → `session/load` with A's recorded cwd and id on a new child; B stays read-only; Continue B too → two live |
| T11 | Crash and cleanup | Kill one child during setup, during load, during a turn; dispose hanging children (fake that ignores stdin EOF) → forced kill path; after `shutdown()`, every spawned child has exited and `processes` is empty |
| T12 | IPC validation | Every changed action rejects missing/extra fields, non-UUIDs, unknown ids, ids not shown on that surface and pet-window calls to panel routes; `approval-presented` accepts only the panel window, at most 8 UUIDs, and only for the shown conversation; `end-session` follows T16 |
| T13 | Unread and attention | A completes while B is focused and the panel is focused: A's reply unread (not read by B's focus), counted in `unread.total`, persisted in A's record; focusing A and reporting the reply as seen clears it; same for a completion while all windows are unfocused; nothing lost if A disconnects right after completing |
| T14 | Approval arming (10.3.1) | With an injected clock and focus deps, one test per transition A1–A12: Allow once refused at 999 ms and accepted at 1,000 ms after the latest of `createdAt`, `panelShownAt`, `panelFocusedAt` and `presentedAt[r]`; refused without any report; refused while any condition is false; a report never moves `armedAt` earlier (a report followed by an older-looking one changes nothing, since main stamps receipt time); Deny accepted at once whenever C1 and C2 hold; two runtimes' requests keep independent epochs |
| T15 | Status probe (6.3) | Nothing live: Check again spawns one probe that only sends `initialize`/`authenticate`, then is disposed and leaves `processes`; two concurrent checks spawn once; a check while a runtime is live or starting spawns nothing; a send during a check spawns its own child and the probe never receives `session/new`; a probe result that started earlier never overwrites a later session handshake (`authSeq`); a probe crash changes only the status line; shutdown during a check disposes the probe |
| T16 | End session targeting (5.5) | Ending a background A while B is shown is refused and A is untouched; the History path (select A, then `end-session` for A with A's `sessionId`) ends A only; a stale `sessionId` after A was ended and restored is refused; an idle confirmation is refused if a turn started first; a focus change between dialog and confirm is refused; End session on A never cancels or disposes B; `cancel` leaves the session live and `end-session` is the only way to end it |

Plus: all existing controller tests pass with `maxLiveSessions: 1` and unchanged expectations (the compatibility branch), which is the evidence that PR 3/4 changed no single-session behavior beyond the two deliberate changes below. Those two exceptions, each called out in its PR: in PR 3 the status-check tests expect the probe to be disposed rather than reused (6.3); in PR 4 `approval.test.mjs`'s Allow-once helpers send a presentation report before answering (the new C4). Every other approval and status assertion stands unchanged.

### 18.3 Real Windows Electron smoke tests (PR 5, owner-run)

Checklist added to the PR 5 description and recorded like `docs/ISSUE_7_ACCEPTANCE.md`:

| # | Steps | Pass |
|---|---|---|
| S1 | Project A: ask Cursor for a long task (e.g. "list every file and summarize each"). Switch to Project B, send another long task | Both Active now rows show Working; the 18.4 listing shows exactly two DeskPet-owned `agent acp` processes, created in that order |
| S2 | While both run, watch B; then open A | B's transcript never shows A's text; A shows its full progress |
| S3 | Stop in A | Only A stops; B finishes |
| S4 | Queue a message in each; remove A's queued one | Only A's disappears |
| S5 | Trigger a command request in A while viewing B. Switch to A with the attention strip; open and close History; hide and reopen the panel; click another app and come back | Attention strip and tray show Needs you; the card appears only in A; after each step Allow once stays unavailable for 1 s, then works; Deny works at once |
| S6 | With the 18.4 listing, take the **older** DeskPet-owned agent PID (A's) and run `Stop-Process -Id <that PID> -Force` | A shows Disconnected; B continues; that PID is gone; B's agent PID and creation time are unchanged |
| S7 | Start a third conversation in another project | Refused with the 2/2 note; text stays; no third process |
| S8 | Pick Project A again via a junction (`mklink /J`), a lower-case path, and a subfolder | All refused while A is live |
| S9 | Record the 18.4 listing; quit from the tray with both working; after 10 s re-check every recorded PID (18.4 step 4); relaunch | Both agent PIDs exited (graceful guarantee); descendants recorded as exited or surviving (Q6); both conversations in History as interrupted; nothing shows running; Continue A works |
| S10 | With both working, follow 18.4 exactly: list DeskPet-owned processes, terminate **only** the DeskPet main PID, re-check after 15 s | Only that PID was terminated; whether each agent PID and descendant exited is recorded as the answer to Q5/Q6 (not guaranteed by DeskPet); relaunch shows both conversations interrupted and nothing running |
| S11 | Hide Dinosaurio while A waits for approval | Request denied "Dinosaurio was put away" |
| S12 | Mixed DPI/two monitors: switch conversations with the Quick Bubble open | Bubble shows the focused conversation; no focus stealing |
| S13 | With A working in the background, choose **End session…** on A's History row; wait in the dialog while B's reply finishes; confirm | The panel shows A behind the dialog naming A, its folder and that its reply will stop; only A ends; B is untouched; **New conversation** brings back the draft text |
| S14 | Check again with no session live, then send immediately | One extra short-lived agent process appears and exits after the check; the send starts its own process; at most limit + 1 agent processes at any time |


### 18.4 Identifying DeskPet-owned processes on Windows (review finding 4)

Manual tests must never terminate processes by image name: `electron.exe` and `node.exe` are also VS Code, Cursor, Slack, Teams, other Electron apps, the Cursor IDE's own agents and the user's own scripts. Identification is by PID, parent PID and creation time, captured **before** anything is terminated (Windows does not re-parent orphans, so after the parent dies its children still point at a PID that may be reused).

Run in PowerShell from the DeskPet checkout while DeskPet is running from it (`npm start`):

```powershell
# 1. DeskPet's main process: the Electron browser process (no --type= flag) of THIS checkout.
$electron = (Resolve-Path .\node_modules\electron\dist\electron.exe).Path
$main = @(Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" |
  Where-Object { $_.ExecutablePath -eq $electron -and $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'agent-guard\.cjs' })
if ($main.Count -ne 1) { throw "Expected exactly one DeskPet main process, found $($main.Count). Stop here." }
$main = $main[0]

# Since Issue #52 each agent runs under a guard (electron.exe running agent-guard.cjs), so the
# agent's parent is the guard, not $main. AGENT_LIFETIME.md §8 has the guard-aware listing; the
# steps below describe DESKPET_AGENT_GUARD=off.
# 2. Cursor ACP processes DeskPet launched: direct children of that PID, created after it,
#    running the Cursor CLI's node.exe with "index.js acp". A Cursor IDE or a terminal `agent`
#    has a different parent, so it never matches.
$agents = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($main.ProcessId)" |
  Where-Object { $_.Name -eq 'node.exe' -and $_.CreationDate -ge $main.CreationDate -and
                 $_.CommandLine -match 'index\.js"?\s+acp\s*$' })

# 3. Their descendants (commands the agent started): parent PID matches AND created after
#    that parent, so a reused PID cannot pull in an unrelated process.
$all = @(Get-CimInstance Win32_Process)
$owned = @($agents); $frontier = @($agents)
while ($frontier.Count -gt 0) {
  $next = @(foreach ($parent in $frontier) {
    $all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate }
  })
  $owned += $next; $frontier = $next
}
$owned | Select-Object ProcessId, ParentProcessId, Name, CreationDate | Format-Table   # record this table

# 4. Re-check later: a recorded process is alive only if the same PID still has the same creation time.
function Show-Owned { foreach ($p in $owned) {
  $now = Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ProcessId)"
  $alive = $null -ne $now -and $now.CreationDate -eq $p.CreationDate
  '{0,7} {1,-12} {2}' -f $p.ProcessId, $p.Name, $(if ($alive) { 'STILL RUNNING' } else { 'exited' }) } }
```

- **S10 (forced):** after steps 1–3, run `Stop-Process -Id $main.ProcessId -Force` — that single PID, no `/T`, no image names — wait 15 s, then `Show-Owned`. Record the result. Do not terminate survivors as part of the test; if the owner wants them gone afterwards, stop them one at a time with `Stop-Process -Id <recorded PID>` after checking the row, never by name.
- **S9 (graceful):** record steps 1–3, quit from the tray, wait 10 s, then `Show-Owned`.
- If step 1 finds zero or several processes (two checkouts running, a packaged and a dev build), stop and disambiguate by creation time; never guess. For a packaged build, step 1 uses its installed executable path instead of this checkout's Electron.

What each path can and cannot guarantee:

| | Graceful quit (S9) | Forced kill of DeskPet's main process (S10) |
|---|---|---|
| Conversation records | Written as `interrupted`/`ended` before processes stop | Not written by that run. Revived as `interrupted` on next start (store recovery) |
| Waiting approvals | Answered `cancelled` | Not answered; the process that held them is gone |
| `agent acp` processes | stdin closed, killed after 5 s, forced after 3 more: **guaranteed** to have exited | **Not guaranteed.** They exit only if the agent exits on stdin EOF (Q5) |
| Commands the agent started | Not guaranteed (Q6) | Not guaranteed (Q6) |
| After relaunch | Nothing shown live | Nothing shown live (I12) |
| Unrelated processes | Never touched | Never touched |

**Issue #52 (proposed, see [AGENT_LIFETIME.md](AGENT_LIFETIME.md)):** a per-agent guard process ends the agent when DeskPet dies, and a PID + creation-time ledger lets the next start end survivors before anything spawns or restores. The "Forced kill" column above describes DeskPet without it (`DESKPET_AGENT_GUARD=off`).

**Future cleanup, if Q6 shows survivors** (not implemented here): only on the forced path of `AcpConnection.dispose` on `win32`, and only for processes positively identified as DeskPet's. The root is the `ChildProcess` DeskPet spawned, while its handle is still open (libuv keeps the process handle until the exit is reaped, so that PID cannot be reused during `dispose`). Descendants are enumerated immediately before termination with the step-3 rule (parent PID **and** creation time no earlier than the parent's), and each is terminated individually by PID (`taskkill /PID <n> /F`, fixed argv, `shell: false`, no `/T`, no image names). If enumeration fails or any check is inconclusive, nothing beyond the root is terminated. A Job Object would be stronger but needs native code (17).

---

## 19. Incremental PR plan

The issue proposes three PRs. This proposal splits the backend into three smaller ones, for two reasons found in the code: (a) the controller is 2,600 lines with over 6,000 lines of controller tests, so a pure extraction verified by the unchanged suite is far easier to review than extraction plus new behavior; and (b) Cursor's behavior with two concurrent processes is unverified, and the design should not be built on it before a probe confirms it.

| PR | Contents | Behavior change | Gate |
|---|---|---|---|
| **1 — Architecture** (this) | This document; D-022 *proposed* in DECISIONS.md | None | Review and approval |
| **2 — Concurrency probe** | `scripts/probe-concurrent-sessions.mjs` (opt-in, like `probe-session-list.mjs`, sanitized output, no credentials), its sanitizer tests, results recorded in `docs/TECHNICAL_SPIKE.md` | None | Owner runs it on Windows; Q1–Q7 answered. If two processes are not safe, stop and revise this design |
| **3 — Extract `ConversationRuntime`** | Move per-conversation state and methods out of the controller; introduce `SessionManager` with `maxLiveSessions: 1`, the `processes` registry and the transient status probe (6.3, T15); multi-child fake agent | One, called out: Check again's process is disposed instead of reused by the next message (6.3). Everything else unchanged, existing tests unchanged except the status-reuse expectations | CI green; Codex review |
| **4 — Multi-session core** | Capacity, `WorkspaceLocks`, provider-id uniqueness, per-runtime locks, restore into its own runtime, session-targeted IPC (+ preload/renderer passing ids), `end-session` bound to the runtime instance (5.5), approval presentation epochs and the panel's `approval-presented` report (10.3.1), snapshot `live`/`capacity`, publish rule, T1–T14 and T16. Default limit stays 1 | IPC payload shapes (renderer updated in the same PR); Allow once also requires the card to be reported on screen, which closes the History/Settings gap for one session too | CI green; Codex review |
| **5 — UI and Windows** | Active now, capacity chip, attention strip, focus-first End session confirmation, per-conversation drafts, `maxLiveSessions: 2`, delete the limit-1 compatibility branch, docs (DESIGN.md, CONVERSATION_STORAGE.md one line, D-022 accepted), S1–S14 using 18.4 | Feature on | Design approval first (screen mock), CI, Codex review, owner Windows smoke |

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
| Q5 | On Windows, does `agent acp` exit on stdin EOF within a few seconds, including when DeskPet's main process dies? | The only cleanup possible after a forced kill of DeskPet (18.4) | Probe closes stdin and measures exit; S10 (18.4) for the real crash |
| Q6 | After a forced kill of the agent's `node.exe`, do commands the agent started (allowed once) survive? | Orphans | Manual: allow a long `ping -n 60 127.0.0.1`, record the 18.4 listing, force-dispose (or S10), then `Show-Owned`. If they survive, the only acceptable cleanup is the PID- and creation-time-verified one in 18.4; never `taskkill /T` or image names |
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
