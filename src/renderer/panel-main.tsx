import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { headerMarkBox } from "../pet/catalog.mjs";
import { Dinosaurio } from "./Dinosaurio";
import type { ChatMessage, PanelPhase, Snapshot } from "./types";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPanel;
const headerMark = headerMarkBox();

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
  if (!snapshot.auth.checked) return "Not checked yet.";
  if (snapshot.auth.authenticated) return "Logged in with Cursor.";
  return snapshot.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.";
}

function visibleMessages(snapshot: Snapshot): ChatMessage[] {
  return snapshot.messages.filter((message) => message.role === "user" || message.content.length > 0);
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
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const checkedOnce = useRef(false);

  useEffect(() => {
    const node = chatRef.current;
    if (!node || !stickToBottom.current) return;
    node.scrollTop = node.scrollHeight;
  }, [snapshot?.messages, snapshot?.activity]);

  useEffect(() => {
    if (!api || !snapshot || checkedOnce.current || snapshot.auth.checked) return;
    checkedOnce.current = true;
    void api.refreshStatus().then((result) => {
      if (!result.ok) setActionError(result.error ?? "Could not check Cursor.");
    });
  }, [snapshot]);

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
  const latest = active ?? snapshot.sessions[0] ?? null;
  const phase = snapshot.phase;
  const phaseLabel = phase === "idle" && active ? "Ready" : PHASE_LABEL[phase];
  const canSend = text.trim().length > 0 && Boolean(active) && phase !== "disconnected";
  const sendLabel = phase === "working" || phase === "stalled" ? "Queue" : "Send";
  const messages = visibleMessages(snapshot);
  const hasDetails = snapshot.tools.length > 0 || snapshot.permissions.length > 0;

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

  async function onCreate() {
    setCreating(true);
    setActionError(null);
    const result = await api?.createSession();
    setCreating(false);
    if (result && !result.ok) setActionError(result.error ?? "Could not create a session.");
  }

  async function onSend() {
    const outgoing = text;
    if (!outgoing.trim()) return;
    setText("");
    setActionError(null);
    stickToBottom.current = true;
    const result = await api?.sendPrompt({ text: outgoing });
    if (result && !result.ok) {
      setText(outgoing);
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

        <div className="status-row">
          <p className={`phase phase-${phase}`}>{phaseLabel}</p>
          {snapshot.activity && <p className="activity">{snapshot.activity}</p>}
        </div>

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
              <dt>Project</dt>
              <dd title={snapshot.projectDirectory ?? ""}>{snapshot.projectDirectory ?? "No folder selected."}</dd>
            </div>
            <div>
              <dt>Session</dt>
              <dd>
                {latest
                  ? `${active ? "Open" : "Ended"} · ${latest.providerSessionId}`
                  : "No session yet. One Cursor session can be open at a time."}
              </dd>
            </div>
          </dl>
          <div className="row">
            <button type="button" onClick={() => void onCheck()} disabled={checking}>
              {checking ? "Checking…" : "Check Cursor"}
            </button>
            <button type="button" onClick={() => void onPick()} disabled={Boolean(active)}>
              Choose folder
            </button>
          </div>
          <button
            type="button"
            className="primary wide"
            onClick={() => void onCreate()}
            disabled={creating || Boolean(active) || !snapshot.projectDirectory || !snapshot.cli.available}
          >
            {creating ? "Creating…" : "Create session"}
          </button>
          <label className="preview-toggle">
            <input
              type="checkbox"
              checked={snapshot.desktopPreviews}
              onChange={(event) => void api?.setDesktopPreviews(event.target.checked)}
            />
            Desktop previews
          </label>
        </details>

        <div className="panel-scroll">
          <div className="chat" ref={chatRef} onScroll={onChatScroll}>
            {messages.length === 0 && (
              <p className="muted chat-empty">Messages you send, and Cursor’s replies, stay in this conversation.</p>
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
          {(actionError || snapshot.error) && <p className="error-text">{actionError || snapshot.error}</p>}
        </div>

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void onSend();
          }}
        >
          <textarea
            value={text}
            placeholder={active ? "Message Dinosaurio" : "Create a session, then message Dinosaurio"}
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
            <button type="button" onClick={() => void onCancel()} disabled={phase !== "working" && phase !== "stalled"}>Cancel</button>
          </div>
          <p className="fine-print">
            Permissions are rejected automatically. Some reads still run without asking, including outside this folder.
          </p>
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
