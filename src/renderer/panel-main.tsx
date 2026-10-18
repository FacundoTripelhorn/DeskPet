import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { composerState, restoreDraft } from "./composer.mjs";
import { DinosaurioPortrait } from "./DinosaurioPortrait";
import { History } from "./HistoryPanel";
import { Icon } from "./icons";
import { contextText, displayed, leaveOptions, messageNote, relativeTime } from "./history.mjs";
import type { ChatMessage, PanelPhase, PanelTailLayout, Snapshot } from "./types";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPanel;
const GREETING = "What can I help you with?";

const PHASE_LABEL: Record<PanelPhase, string> = {
  idle: "Listening",
  working: "Working",
  completed: "Done",
  cancelled: "Stopped",
  disconnected: "Disconnected",
  error: "Something went wrong",
  stalled: "No reply for a while",
};

function loginLabel(snapshot: Snapshot): string {
  if (!snapshot.cli.available) return "Unavailable until the Cursor CLI is installed.";
  if (!snapshot.auth.checked) return "Checked when you send your first message.";
  if (snapshot.auth.authenticated) return "Logged in with Cursor.";
  return snapshot.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.";
}

/** One truthful, compact status from normalized events; no invented timer or approval. */
function statusFor(snapshot: Snapshot): { text: string; tone: string } {
  if (snapshot.setup === "connecting") return { text: "Connecting to Cursor…", tone: "setup" };
  if (snapshot.setup === "starting") return { text: "Starting conversation…", tone: "setup" };
  const phase = snapshot.phase;
  if (phase === "idle") return { text: snapshot.messages.length ? "Ready" : "Listening", tone: "idle" };
  if (phase === "working") {
    const streaming = [...snapshot.messages].reverse().find((message) => message.role === "assistant" && message.status === "streaming");
    const thinking = !snapshot.activity && (!streaming || streaming.content.length === 0);
    return { text: thinking ? "Thinking…" : PHASE_LABEL.working, tone: "working" };
  }
  return { text: PHASE_LABEL[phase], tone: phase };
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // The sandboxed page may not have clipboard permission.
  }
  const area = document.createElement("textarea");
  area.value = text;
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

function Panel() {
  const snapshot = useSnapshot(api);
  const [text, setText] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tail, setTail] = useState<PanelTailLayout | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const historyOpenRef = useRef(false);
  historyOpenRef.current = historyOpen;

  useEffect(() => {
    const node = chatRef.current;
    if (!node || !stickToBottom.current) return;
    node.scrollTop = node.scrollHeight;
  }, [snapshot?.messages, snapshot?.activity, snapshot?.viewing?.id, historyOpen]);

  useEffect(() => {
    if (!api) return undefined;
    // Only the main process knows the authoritative position and screen work area.
    return api.onLayout((next) => {
      if ((next.edge === "left" || next.edge === "right") && Number.isFinite(next.top)) setTail(next);
    });
  }, []);

  useEffect(() => {
    if (!api) return undefined;
    return api.onOpenHistory(() => {
      setConfirmNew(false);
      setHistoryOpen(true);
    });
  }, []);

  useEffect(() => {
    if (!api) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setHistoryOpen(true);
        return;
      }
      if (event.key !== "Escape") return;
      if (historyOpenRef.current) setHistoryOpen(false);
      else void api.closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!api) return <p className="missing-preload">DeskPet preload is missing.</p>;
  if (!snapshot) {
    return (
      <main className="panel-root">
        <section className="panel-card">
          <p className="muted">Opening DeskPet…</p>
        </section>
      </main>
    );
  }

  const { active, hasSession, ended, running, settingUp, started, canSend, sendLabel, canStartNew } = composerState(snapshot, text);
  const shown = displayed(snapshot);
  const leave = leaveOptions(snapshot);
  const status = statusFor(snapshot);
  const statusLabel = shown.readOnly ? "Saved conversation" : status.text;
  const statusTone = shown.readOnly ? "saved" : status.tone;
  const contextLabel = shown.readOnly ? shown.context.label : snapshot.context.label;
  const headerContext = contextLabel === "General chat" ? "General" : contextLabel;
  const hasDetails = snapshot.tools.length > 0 || snapshot.permissions.length > 0;
  const shownError = actionError || snapshot.error;
  const statusError = snapshot.errorKind === "status" || !snapshot.cli.available || (snapshot.auth.checked && !snapshot.auth.authenticated);
  const placeholder = ended ? "Start a new conversation to keep talking" : "Message Dinosaurio";

  function onChatScroll() {
    const node = chatRef.current;
    if (!node) return;
    stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
  }

  async function onCheck() {
    setChecking(true);
    setActionError(null);
    const result = await api?.refreshStatus();
    setChecking(false);
    if (result && !result.ok) setActionError(result.error ?? "Could not check Cursor.");
  }

  async function onPick() {
    setActionError(null);
    const result = await api?.pickDirectory();
    if (result && !result.ok) setActionError(result.error ?? "Could not choose a folder.");
  }

  async function onGeneral() {
    setActionError(null);
    const result = await api?.useGeneralChat();
    if (result && !result.ok) setActionError(result.error ?? "Could not switch to General chat.");
  }

  async function onNewConversation() {
    setConfirmNew(false);
    setActionError(null);
    const result = await api?.newConversation();
    if (result && !result.ok) setActionError(result.error ?? "Could not start a new conversation.");
    else setHistoryOpen(false);
  }

  /** One obvious way to an empty chat. Ending a started conversation asks first. */
  function onRequestNew() {
    setActionError(null);
    if (leave.newNeedsConfirm) setConfirmNew(true);
    else void onShow(null);
  }

  async function onShow(id: string | null) {
    setActionError(null);
    setConfirmNew(false);
    stickToBottom.current = true;
    const result = await api?.selectConversation(id);
    if (result && !result.ok) setActionError(result.error ?? "Could not open that conversation.");
    else setHistoryOpen(false);
  }

  async function onRename(id: string, title: string): Promise<boolean> {
    setActionError(null);
    const result = await api?.renameConversation(id, title);
    if (result && !result.ok) {
      setActionError(result.error ?? "Could not rename that conversation.");
      return false;
    }
    return true;
  }

  async function onRemove(id: string): Promise<boolean> {
    setActionError(null);
    const result = await api?.deleteConversation(id);
    if (result && !result.ok) {
      setActionError(result.error ?? "Could not remove that conversation.");
      return false;
    }
    return true;
  }

  async function onSend() {
    const outgoing = text;
    if (!canSend || !outgoing.trim()) return;
    setText("");
    setActionError(null);
    setConfirmNew(false);
    stickToBottom.current = true;
    // Resolves when the whole Cursor turn ends, so nothing here may gate later sends.
    const result = await api?.sendPrompt({ text: outgoing });
    if (result && !result.ok) {
      if (result.unsent) setText((current) => restoreDraft(current, outgoing));
      setActionError(result.error ?? "Could not send the message.");
    }
  }

  async function onCancel() {
    setActionError(null);
    const result = await api?.cancel();
    if (result && !result.ok) setActionError(result.error ?? "Could not cancel the turn.");
  }

  async function onCopy(message: ChatMessage) {
    await copyText(message.content);
    setCopiedId(message.id);
  }

  const confirmRow = confirmNew && (
    <div className="confirm-row">
      <span>Start a new conversation? This one stays in History, but it can't continue yet.</span>
      <button type="button" className="small primary" onClick={() => void onNewConversation()} disabled={!leave.canStartNew}>
        Start new
      </button>
      <button type="button" className="small" onClick={() => setConfirmNew(false)}>Keep</button>
    </div>
  );

  const errorRow = shownError && (
    <div className="error-row">
      <p className="error-text">
        <Icon name="warning" />
        <span>{shownError}</span>
      </p>
      {statusError && !hasSession && !shown.readOnly && (
        <button type="button" className="small" onClick={() => void onCheck()} disabled={checking || settingUp}>
          {checking ? "Checking…" : "Check Cursor"}
        </button>
      )}
    </div>
  );

  return (
    <main className="panel-root">
      {tail && (
        <span className={`panel-tail panel-tail-${tail.edge}`} style={{ top: tail.top }} aria-hidden="true">
          <svg width="14" height="24" viewBox="0 0 14 24" aria-hidden="true">
            <path d="M14 0C10 7 5 10 0 12c5 2 10 5 14 12Z" />
          </svg>
        </span>
      )}
      <section className="panel-card">
        <header className="panel-header">
          <DinosaurioPortrait />
          <div className="panel-title">
            <h1>Dinosaurio</h1>
            <p className={`panel-header-status header-status-${statusTone}`} role="status" title={`${statusLabel} · ${headerContext}`}>
              <span className="header-status-dot" aria-hidden="true" />
              <span className="header-status-text">{statusLabel} · {headerContext}</span>
            </p>
          </div>
          <button
            type="button"
            className="header-action"
            aria-label="History"
            title="History: Ctrl+K here, Ctrl+Alt+Shift+H from anywhere"
            aria-expanded={historyOpen}
            aria-controls="history"
            onClick={() => {
              setConfirmNew(false);
              setHistoryOpen((open) => !open);
            }}
          >
            <Icon name="history" />
          </button>
          <button type="button" className="header-action" aria-label="Close panel" onClick={() => void api?.closePanel()} title="Close panel (Esc). Dinosaurio stays.">
            <Icon name="close" />
          </button>
        </header>

        {snapshot.activity && !shown.readOnly && (
          <div className="status-row" aria-live="polite">
            <p className="activity">{snapshot.activity}</p>
          </div>
        )}

        {historyOpen ? (
          <div className="panel-scroll">
            <History
              snapshot={snapshot}
              onOpen={(id) => void onShow(id)}
              onRename={onRename}
              onRemove={onRemove}
              onNew={onRequestNew}
              onClose={() => setHistoryOpen(false)}
              newControl={confirmRow}
            />
            {errorRow}
          </div>
        ) : (
          <div className="panel-scroll">
            {shown.readOnly && (
              <div className="viewing-head">
                <h2>{shown.title}</h2>
                <p className="history-meta">
                  <span className={`context-chip context-${shown.context.kind}`}>{contextText(shown.context)}</span>
                  {shown.updatedAt ? <span>Saved {relativeTime(shown.updatedAt).toLowerCase()}</span> : null}
                  {shown.status === "interrupted" && <span className="history-badge badge-interrupted">Interrupted</span>}
                </p>
              </div>
            )}
            <div className="chat" ref={chatRef} onScroll={onChatScroll} aria-live={shown.readOnly ? undefined : "polite"}>
              {shown.messages.length === 0 && !shown.readOnly && (
                <article className="bubble bubble-assistant bubble-greeting">
                  <p>{GREETING}</p>
                </article>
              )}
              {shown.messages.map((message: ChatMessage) => {
                const note = messageNote(message);
                return (
                  <article key={message.id} className={`bubble bubble-${message.role} bubble-${message.status}`}>
                    {message.content && <p>{message.content}</p>}
                    {note && <span className="bubble-note">{note}</span>}
                    {message.role === "assistant" && message.content && (
                      <button type="button" className="copy" onClick={() => void onCopy(message)}>
                        <Icon name="copy" />
                        {copiedId === message.id ? "Copied" : "Copy"}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>

            {hasDetails && !shown.readOnly && (
              <details className="activity-details">
                <summary>Activity details</summary>
                {snapshot.permissions.length > 0 && (
                  <ul className="notices">
                    {snapshot.permissions.map((notice, index) => (
                      <li key={`${notice.title}-${index}`}>
                        <strong>{notice.decision === "reject" ? "Permission rejected" : "Permission not approved"}</strong>
                        <span>{notice.kind ? `${notice.kind}: ` : ""}{notice.title}</span>
                        <p>{notice.explanation}</p>
                      </li>
                    ))}
                  </ul>
                )}
                {snapshot.tools.length > 0 && (
                  <ul className="tools">
                    {snapshot.tools.map((tool) => (
                      <li key={tool.id}>
                        <span>{tool.status || "tool"}</span>
                        {tool.title}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            )}
            {snapshot.queueNote && !shown.readOnly && <p className="note">{snapshot.queueNote}</p>}
            {(shown.readOnly ? actionError : shownError) && errorRow}
          </div>
        )}

        {snapshot.storageNotice && <p className="note storage-note" role="status">{snapshot.storageNotice}</p>}

        {historyOpen ? null : shown.readOnly ? (
          <section className="composer readonly-bar" aria-label="Saved conversation">
            <p className="note readonly-note">{shown.note}</p>
            {(running || settingUp) && <p className="note">Your current conversation is still running. Viewing History does not interrupt it.</p>}
            {confirmRow}
            <div className="row">
              {leave.back ? (
                <>
                  <button type="button" className="primary" onClick={() => void onShow(null)}>Back to current chat</button>
                  <button type="button" onClick={onRequestNew} disabled={!leave.canStartNew} title={leave.busyReason ?? undefined}>
                    New conversation
                  </button>
                </>
              ) : (
                <button type="button" className="primary" onClick={() => void onShow(null)}>New chat</button>
              )}
            </div>

          </section>
        ) : (
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void onSend();
            }}
          >
            <div className="context-row">
              <span className={`context-chip context-${snapshot.context.kind}`}>{contextText(snapshot.context)}</span>
              {started ? (
                <button type="button" className="small quiet" onClick={() => setConfirmNew(true)} disabled={!canStartNew}>
                  New conversation
                </button>
              ) : snapshot.context.kind === "general" ? (
                <button type="button" className="small quiet" onClick={() => void onPick()}>
                  <Icon name="folder" />
                  Use a project folder
                </button>
              ) : (
                <span className="context-actions">
                  <button type="button" className="small quiet" onClick={() => void onPick()}>Change</button>
                  <button type="button" className="small quiet" onClick={() => void onGeneral()}>General chat</button>
                </span>
              )}
            </div>
            {confirmRow}
            <textarea
              value={text}
              placeholder={placeholder}
              disabled={ended}
              autoFocus
              aria-label="Message"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void onSend();
                }
              }}
            />
            <div className="row">
              <button type="submit" className="primary" disabled={!canSend}>{sendLabel}</button>
              <button type="button" onClick={() => void onCancel()} disabled={!running}>Cancel</button>
            </div>
            <p className="fine-print">
              Permissions are rejected automatically. Some reads still run without asking, including outside this folder.
            </p>
            <details className="session-details">
              <summary>Session details</summary>
              <dl className="facts">
                <div>
                  <dt>Cursor CLI</dt>
                  <dd>{snapshot.cli.detail}</dd>
                </div>
                <div>
                  <dt>Login</dt>
                  <dd>{loginLabel(snapshot)}</dd>
                </div>
                <div>
                  <dt>Folder</dt>
                  <dd title={snapshot.projectDirectory ?? ""}>
                    {snapshot.projectDirectory ?? "General chat uses a DeskPet folder in its app data. It is not a confinement boundary."}
                  </dd>
                </div>
                <div>
                  <dt>Session</dt>
                  <dd>
                    {active
                      ? "Open"
                      : ended
                        ? "Ended"
                        : settingUp
                          ? "Starting"
                          : "Starts with your first message. One Cursor session at a time."}
                  </dd>
                </div>
              </dl>
              <div className="row">
                <button type="button" onClick={() => void onCheck()} disabled={checking || settingUp}>
                  {checking ? "Checking…" : "Check Cursor"}
                </button>
              </div>
              <label className="preview-toggle">
                <input
                  type="checkbox"
                  checked={snapshot.desktopPreviews}
                  onChange={(event) => void api?.setDesktopPreviews(event.target.checked)}
                />
                Desktop previews
              </label>
            </details>

          </form>
        )}
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Panel />
    </StrictMode>,
  );
}
