import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { headerMarkBox } from "../pet/catalog.mjs";
import { Dinosaurio } from "./Dinosaurio";
import type { ChatMessage, PanelPhase, Snapshot } from "./types";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPanel;
const headerMark = headerMarkBox();
const GREETING = "What can I help you with?";

const PHASE_LABEL: Record<PanelPhase, string> = {
  idle: "Idle",
  working: "Working",
  completed: "Completed",
  cancelled: "Cancelled",
  disconnected: "Disconnected",
  error: "Error",
  stalled: "Stalled",
};

function loginLabel(snapshot: Snapshot): string {
  if (!snapshot.cli.available) return "Unavailable until the Cursor CLI is installed.";
  if (!snapshot.auth.checked) return "Checked when you send your first message.";
  if (snapshot.auth.authenticated) return "Logged in with Cursor.";
  return snapshot.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.";
}

function visibleMessages(snapshot: Snapshot): ChatMessage[] {
  return snapshot.messages.filter((message) => message.role === "user" || message.content.length > 0);
}

/** Setup and turn progress as one short line. Idle shows nothing. */
function statusFor(snapshot: Snapshot): { text: string; tone: string } | null {
  if (snapshot.setup === "connecting") return { text: "Connecting to Cursor…", tone: "setup" };
  if (snapshot.setup === "starting") return { text: "Starting conversation…", tone: "setup" };
  const phase = snapshot.phase;
  if (phase === "idle") return null;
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
  const [sendingFirst, setSendingFirst] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const firstInFlight = useRef(false);

  useEffect(() => {
    const node = chatRef.current;
    if (!node || !stickToBottom.current) return;
    node.scrollTop = node.scrollHeight;
  }, [snapshot?.messages, snapshot?.activity]);

  const sessionCount = snapshot?.sessions.length ?? 0;
  useEffect(() => {
    if (sessionCount > 0) setSendingFirst(false);
  }, [sessionCount]);

  useEffect(() => {
    if (!api) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") void api.closePanel();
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

  const active = snapshot.sessions.find((session) => session.active) ?? null;
  const hasSession = snapshot.sessions.length > 0;
  const ended = hasSession && !active;
  const phase = snapshot.phase;
  const running = phase === "working" || phase === "stalled";
  const settingUp = Boolean(snapshot.setup) || sendingFirst;
  const started = hasSession || settingUp;
  const status = statusFor(snapshot);
  const canSend = text.trim().length > 0 && !settingUp && !ended;
  const sendLabel = running ? "Queue" : "Send";
  const messages = visibleMessages(snapshot);
  const hasDetails = snapshot.tools.length > 0 || snapshot.permissions.length > 0;
  const shownError = actionError || snapshot.error;
  const statusError = snapshot.errorKind === "status" || !snapshot.cli.available || (snapshot.auth.checked && !snapshot.auth.authenticated);
  const canStartNew = started && !settingUp && !running && snapshot.queued === 0;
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
  }

  async function onSend() {
    const outgoing = text;
    if (!canSend || !outgoing.trim() || firstInFlight.current) return;
    const first = !hasSession;
    setText("");
    setActionError(null);
    setConfirmNew(false);
    stickToBottom.current = true;
    if (first) {
      firstInFlight.current = true;
      setSendingFirst(true);
    }
    const result = await api?.sendPrompt({ text: outgoing });
    if (first) {
      firstInFlight.current = false;
      setSendingFirst(false);
    }
    if (result && !result.ok) {
      if (result.unsent) setText((current) => (current.trim() ? `${outgoing}\n${current}` : outgoing));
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

  return (
    <main className="panel-root">
      <section className="panel-card">
        <header className="panel-header">
          <div className="panel-mark" aria-hidden="true" style={{ width: headerMark.width, height: headerMark.height }}>
            <Dinosaurio animation={snapshot.pet} scale={headerMark.scale} />
          </div>
          <div className="panel-title">
            <h1>Dinosaurio</h1>
            <p className="eyebrow">Golden cat</p>
          </div>
          <button type="button" className="quiet" onClick={() => void api?.closePanel()} title="Closes the panel. Dinosaurio stays.">
            Close
          </button>
        </header>

        {status && (
          <div className="status-row" aria-live="polite">
            <p className={`phase phase-${status.tone}`}>{status.text}</p>
            {snapshot.activity && <p className="activity">{snapshot.activity}</p>}
          </div>
        )}

        <div className="panel-scroll">
          <div className="chat" ref={chatRef} onScroll={onChatScroll}>
            {messages.length === 0 && (
              <article className="bubble bubble-assistant bubble-greeting">
                <p>{GREETING}</p>
              </article>
            )}
            {messages.map((message) => (
              <article key={message.id} className={`bubble bubble-${message.role} bubble-${message.status}`}>
                <p>{message.content}</p>
                {message.role === "assistant" && message.content && (
                  <button type="button" className="copy" onClick={() => void onCopy(message)}>
                    {copiedId === message.id ? "Copied" : "Copy"}
                  </button>
                )}
              </article>
            ))}
          </div>

          {hasDetails && (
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
          {snapshot.queueNote && <p className="note">{snapshot.queueNote}</p>}
          {shownError && (
            <div className="error-row">
              <p className="error-text">{shownError}</p>
              {statusError && !hasSession && (
                <button type="button" className="small" onClick={() => void onCheck()} disabled={checking || settingUp}>
                  {checking ? "Checking…" : "Check Cursor"}
                </button>
              )}
            </div>
          )}
        </div>

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void onSend();
          }}
        >
          <div className="context-row">
            <span className={`context-chip context-${snapshot.context.kind}`}>
              {snapshot.context.kind === "project" ? `Project: ${snapshot.context.label}` : snapshot.context.label}
            </span>
            {started ? (
              <button type="button" className="small quiet" onClick={() => setConfirmNew(true)} disabled={!canStartNew}>
                New conversation
              </button>
            ) : snapshot.context.kind === "general" ? (
              <button type="button" className="small quiet" onClick={() => void onPick()}>
                Use a project folder
              </button>
            ) : (
              <span className="context-actions">
                <button type="button" className="small quiet" onClick={() => void onPick()}>Change</button>
                <button type="button" className="small quiet" onClick={() => void onGeneral()}>General chat</button>
              </span>
            )}
          </div>
          {confirmNew && (
            <div className="confirm-row">
              <span>Start over? This conversation is cleared from DeskPet.</span>
              <button type="button" className="small primary" onClick={() => void onNewConversation()} disabled={!canStartNew}>
                Start new
              </button>
              <button type="button" className="small" onClick={() => setConfirmNew(false)}>Keep</button>
            </div>
          )}
          <textarea
            value={text}
            placeholder={placeholder}
            disabled={ended}
            autoFocus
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
          <button type="button" className="quit" onClick={() => void api?.quit()}>Quit DeskPet</button>
        </form>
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
