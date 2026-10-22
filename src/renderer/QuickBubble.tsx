import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { PET_CAT_TOP } from "../desktop/geometry.mjs";
import { FRAME_HEIGHT } from "../pet/catalog.mjs";
import { restoreDraft, shouldSendOnKey } from "./composer.mjs";
import { sendOutcome } from "./connection.mjs";
import { messageNote } from "./history.mjs";
import { Icon } from "./icons";
import { bubbleAlerts, bubbleText, cancelOutcome, quickBubbleModel } from "./quick-bubble.mjs";
import type { ChatMessage, PetBridge, QuickLayout, Snapshot } from "./types";

const INPUT_MAX = 66;

function fitInput(textarea: HTMLTextAreaElement | null) {
  if (!textarea) return;
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(INPUT_MAX, Math.max(22, textarea.scrollHeight))}px`;
}

function Row({ message }: { message: ChatMessage }) {
  const note = messageNote(message);
  if (message.role === "user") {
    return (
      <p className={`qb-msg qb-user qb-${message.status}`}>
        <span className="qb-text">{message.content}</span>
        {note && <span className="qb-note">{note}</span>}
      </p>
    );
  }
  const streaming = message.status === "streaming";
  const text = bubbleText(message.content);
  return (
    <p className={`qb-msg qb-assistant qb-${message.status}`}>
      {text ? <span className="qb-text">{text}</span> : null}
      {streaming && <span className="qb-caret" aria-hidden="true" />}
      {note && <span className="qb-note">{note}</span>}
    </p>
  );
}

/**
 * Quick Bubble (Issue #17): the small chat Dinosaurio opens beside himself. It reads the same
 * snapshot as the panel and sends through the same controller, so there is one conversation.
 * Everything it can do goes through the pet bridge's three narrow calls.
 */
export function QuickBubble({ snapshot, layout, bridge, draft, setDraft, focusRequest, onFocusDone, onPanel }: {
  snapshot: Snapshot;
  layout: QuickLayout;
  bridge: PetBridge;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** True only when the person's own click opened the bubble. Nothing else may take focus. */
  focusRequest: boolean;
  onFocusDone(): void;
  onPanel(): void;
}) {
  const model = quickBubbleModel(snapshot, draft);
  const { composer } = model;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const sendLock = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  // Focus in the same commit that sets the request. A passive effect is not enough: for the
  // shortcut the request arrives over IPC, a default-priority update, and React may defer its
  // passive effects until some later event, so the box stayed unfocused (a click is a discrete
  // event, whose effects flush at once, so it never showed). Waiting for a frame had the same
  // gap. If the window is not focused yet, the box becomes its active element and gets the keys
  // once the window is.
  useLayoutEffect(() => {
    if (!focusRequest) return undefined;
    inputRef.current?.focus();
    onFocusDone();
    return undefined;
  }, [focusRequest, onFocusDone]);

  // A send only lasts until the draft changes; the lock stops a double Enter in one tick.
  useEffect(() => { sendLock.current = false; }, [draft]);
  useLayoutEffect(() => fitInput(inputRef.current), [draft]);
  // Follow a streaming reply. Once it is done, show it from the top, as a person reads it.
  useLayoutEffect(() => {
    const node = threadRef.current;
    if (node && model.working && stick.current) node.scrollTop = node.scrollHeight;
  }, [snapshot.messages, snapshot.activity, model.working]);
  useLayoutEffect(() => {
    if (!model.working && threadRef.current) threadRef.current.scrollTop = 0;
  }, [model.working]);
  useEffect(() => { if (!model.working) setStopping(false); }, [model.working]);

  async function onSend() {
    const outgoing = draft;
    if (sendLock.current || !composer.canSend || !outgoing.trim()) return;
    sendLock.current = true;
    setDraft("");
    setActionError(null);
    stick.current = true;
    // Resolves when the whole Cursor turn ends, so it must not gate later sends.
    let outcome;
    try {
      outcome = sendOutcome(await bridge.sendPrompt({ text: outgoing }));
    } catch {
      outcome = sendOutcome(undefined, { threw: true });
    }
    if (outcome.restore) {
      setDraft((current) => restoreDraft(current, outgoing));
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    if (outcome.error) setActionError(outcome.error);
  }

  async function onStop() {
    if (stopping || !model.canStop) return;
    setStopping(true);
    setActionError(null);
    let outcome;
    try {
      outcome = cancelOutcome(await bridge.cancel());
    } catch {
      outcome = cancelOutcome(undefined, { threw: true });
    }
    if (!outcome.ok) {
      // Keep the error visible and let the person try Stop again while the turn is still running.
      setActionError(outcome.error);
      setStopping(false);
    }
    // A cancel that worked stays pending until the snapshot shows the turn has ended.
  }

  const { notice, error } = bubbleAlerts(snapshot, actionError);
  const above = layout.placement === "above";
  const style: CSSProperties & Record<"--qb-pointer-x", string> = {
    marginLeft: layout.offsetX - 170,
    maxHeight: layout.maxHeight,
    // `inset` is measured from the cat's frame, which sits PET_CAT_TOP from the window's top (Issue #42).
    ...(above
      ? { bottom: `calc(100% - ${PET_CAT_TOP + FRAME_HEIGHT - layout.inset}px)` }
      : { top: PET_CAT_TOP + layout.inset }),
    "--qb-pointer-x": `${layout.pointerX}px`,
  };
  const hint = model.working ? "Esc hides · Stop cancels" : model.empty ? "" : "Type to reply";

  return (
    <section
      className={`quick-bubble ${above ? "quick-above" : "quick-below"}`}
      style={style}
      role="dialog"
      aria-label="Quick chat with Dinosaurio"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {!model.empty && (
        <div
          className="qb-thread"
          ref={threadRef}
          onScroll={() => {
            const node = threadRef.current;
            if (node) stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
          }}
        >
          {(model.messages as ChatMessage[]).map((message) => <Row key={message.id} message={message} />)}
        </div>
      )}
      {(model.working || snapshot.setup) && (
        <p className="qb-step" role="status">
          <span className="qb-ring" aria-hidden="true" />
          <span>{snapshot.activity ?? model.status.text}</span>
        </p>
      )}
      {notice && (
        <p className="qb-alert" role="alert">
          <Icon name="warning" /> <span><strong>{notice.title}.</strong> Open the panel to check Cursor.</span>
        </p>
      )}
      {error && (
        <p className="qb-alert" role="alert">
          <Icon name="warning" /> <span>{error}</span>
        </p>
      )}
      {(!model.empty || notice) && (
        <div className="qb-links">
          <button type="button" className="qb-link" onClick={onPanel}>
            <Icon name="expand" /> {model.suggestPanel ? "Continue in panel" : "Open in panel"}
          </button>
          {hint && <span className="qb-hint">{hint}</span>}
        </div>
      )}
      <form
        className="qb-entry"
        onSubmit={(event) => {
          event.preventDefault();
          void onSend();
        }}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          disabled={model.inputDisabled}
          placeholder={model.empty ? "Ask Dinosaurio…" : model.placeholder}
          aria-label="Message Dinosaurio"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (shouldSendOnKey(event)) {
              event.preventDefault();
              void onSend();
            }
          }}
        />
        <span className="qb-chip" title={snapshot.context.kind === "project" ? "Project folder" : "General chat, no project"}>
          <i className={snapshot.context.kind === "project" ? "qb-dot qb-dot-project" : "qb-dot"} aria-hidden="true" />
          {model.context.label}
        </span>
        {model.canStop && (
          <button type="button" className="qb-round qb-stop" onClick={() => void onStop()} disabled={stopping} aria-label={stopping ? "Stopping…" : "Stop reply"} title="Stop reply">
            <Icon name="stop" />
          </button>
        )}
        <button type="submit" className="qb-round qb-send" disabled={!composer.canSend} aria-label={composer.sendLabel === "Queue" ? "Queue message" : "Send message"} title={composer.sendLabel}>
          <Icon name="send" />
        </button>
      </form>
    </section>
  );
}
