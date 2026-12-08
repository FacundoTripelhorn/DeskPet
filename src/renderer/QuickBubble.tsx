import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { PET_CAT_TOP } from "../desktop/geometry.mjs";
import { FRAME_HEIGHT } from "../pet/catalog.mjs";
import { resizeComposer, shouldSendOnKey } from "./composer.mjs";
import { sendOutcome } from "./connection.mjs";
import { messageNote } from "./history.mjs";
import { needsYouAttention, shortCommand, visibleCharacters } from "./approval-view.mjs";
import { QuickNeedsElsewhere } from "./AttentionStrips";
import { Icon } from "./icons";
import { bubbleAlerts, bubbleReadableReplies, bubbleText, cancelOutcome, quickBubbleModel } from "./quick-bubble.mjs";
import { attending, createSeenReporter, measureRows, repliesSeen, unreadElsewhere } from "./read-tracking.mjs";
import type { ChatMessage, PetBridge, QuickLayout, Snapshot } from "./types";

/** The Quick Bubble's message box grows from one line to about three, then scrolls. */
const INPUT_SIZE = { min: 22, max: 66 };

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
    <p className={`qb-msg qb-assistant qb-${message.status}`} data-message-id={message.id}>
      {text ? <span className="qb-text">{text}</span> : null}
      {streaming && <span className="qb-caret" aria-hidden="true" />}
      {note && <span className="qb-note">{note}</span>}
    </p>
  );
}

interface QuickBubbleProps {
  snapshot: Snapshot;
  layout: QuickLayout;
  bridge: PetBridge;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** Each conversation's own draft: unsent text goes back to it, never to the one now shown. */
  unsent: { putBack(conversationId: string, outgoing: string): boolean; shows(conversationId: string): boolean };
  /** True only when the person's own click opened the bubble. Nothing else may take focus. */
  focusRequest: boolean;
  onFocusDone(): void;
  onPanel(): void;
}

/**
 * Quick Bubble (Issue #17): the small chat Dinosaurio opens beside himself. It reads the same
 * snapshot as the panel and sends through the same controller, so there is one conversation.
 * Everything it can do goes through the pet bridge's three narrow calls.
 */
export function QuickBubble({ snapshot, layout, bridge, draft, setDraft, unsent, focusRequest, onFocusDone, onPanel }: QuickBubbleProps) {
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
  useLayoutEffect(() => resizeComposer(inputRef.current, INPUT_SIZE), [draft]);
  // Follow a streaming reply. Once it is done, show it from the top, as a person reads it.
  useLayoutEffect(() => {
    const node = threadRef.current;
    if (node && model.working && stick.current) node.scrollTop = node.scrollHeight;
  }, [snapshot.messages, snapshot.activity, model.working]);
  useLayoutEffect(() => {
    if (!model.working && threadRef.current) threadRef.current.scrollTop = 0;
  }, [model.working]);
  useEffect(() => { if (!model.working) setStopping(false); }, [model.working]);

  // Issue #26: a short finished reply the open bubble shows whole, with its end inside the
  // thread, while this window has focus, is read. Main checks the focus again on its side.
  const reporter = useRef<ReturnType<typeof createSeenReporter> | null>(null);
  reporter.current ??= createSeenReporter({
    send: (conversationId: string, messageIds: string[]) => bridge.markSeen({ conversationId, messageIds }),
  });
  const checkSeen = useRef(() => {});
  checkSeen.current = () => {
    const node = threadRef.current;
    const readable = bubbleReadableReplies(snapshot);
    if (!node || readable.length === 0) return;
    const box = node.getBoundingClientRect();
    const ids = repliesSeen({
      unreadIds: readable,
      rows: measureRows(node.querySelectorAll("[data-message-id]")),
      viewport: { top: box.top, bottom: box.bottom },
      attending: attending({ hasFocus: document.hasFocus(), visibility: document.visibilityState, overlay: false }),
    });
    if (ids.length > 0) reporter.current?.report(snapshot.conversation.id, ids);
  };
  const unreadKey = (snapshot.conversation.unreadMessageIds ?? []).join(",");
  useEffect(() => checkSeen.current(), [snapshot.messages, unreadKey, model.working]);
  // The thread can grow with no new snapshot (a larger work area raises the bubble's maximum
  // height): a reply's end that comes into view is read then too (Codex review on #45).
  useEffect(() => {
    const node = threadRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => checkSeen.current());
    observer.observe(node);
    return () => observer.disconnect();
  }, [model.empty]);
  useEffect(() => {
    const onFocus = () => {
      reporter.current?.reset();
      checkSeen.current();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  const elsewhere = unreadElsewhere(snapshot.unread, snapshot.conversation.id);
  const { focused: needs, more, elsewhere: waitingElsewhere } = needsYouAttention(snapshot);

  async function onSend() {
    const outgoing = draft;
    if (sendLock.current || !composer.canSend || !outgoing.trim()) return;
    sendLock.current = true;
    const target = snapshot.conversation.id;
    setDraft("");
    setActionError(null);
    stick.current = true;
    // Resolves when the whole Cursor turn ends, so it must not gate later sends.
    let outcome;
    try {
      outcome = sendOutcome(await bridge.sendPrompt({ conversationId: target, text: outgoing }));
    } catch {
      outcome = sendOutcome(undefined, { threw: true });
    }
    // The panel may have focused another conversation meanwhile: unsent text goes back to its own.
    const stillShown = outcome.restore ? unsent.putBack(target, outgoing) : unsent.shows(target);
    if (outcome.restore && stillShown) requestAnimationFrame(() => inputRef.current?.focus());
    if (outcome.error && stillShown) setActionError(outcome.error);
  }

  async function onStop() {
    if (stopping || !model.canStop) return;
    setStopping(true);
    setActionError(null);
    let outcome;
    try {
      outcome = cancelOutcome(await bridge.cancel({ conversationId: snapshot.conversation.id }));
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
      {/* Issue #19 (approved Q1): a command waiting for an answer. The bubble only points to it;
          the answer is given on the panel's card, so no approval control lives in this window. */}
      {needs && (
        <div className="qb-unread qb-needs" role="status">
          <Icon name="terminal" />
          {/* The tooltip uses the same markers as the line: a native tooltip would otherwise show
              bidi or invisible characters raw (Codex on #46). */}
          <span className="qb-unread-text" title={visibleCharacters(needs.command)}>
            <strong>Needs you</strong> · Run <code>{shortCommand(needs.command, 32)}</code>?
            {more > 0 ? ` (+${more} more)` : ""}
          </span>
          <button type="button" className="qb-link" onClick={() => void bridge.reviewRequest()}>Review</button>
        </div>
      )}
      {!needs && waitingElsewhere > 0 && <QuickNeedsElsewhere onReview={() => void bridge.reviewRequest()} />}
      {/* Issue #26: a reply waiting in another conversation, first, as a banner (approved design B). */}
      {elsewhere && (
        <div className="qb-unread" role="status">
          <span className="qb-unread-dot" aria-hidden="true" />
          <span className="qb-unread-text" title={elsewhere.text}>
            {elsewhere.kind === "one"
              ? <><strong>New reply</strong> · {elsewhere.rows[0].title}</>
              : <><strong>New replies</strong> · {elsewhere.rows.length} other conversations</>}
          </span>
          {/* Opens the panel on it. Opening is not reading: the panel marks it read once seen. */}
          <button type="button" className="qb-link" onClick={() => void bridge.openUnread()}>Open</button>
        </div>
      )}
      {!model.empty && (
        <div
          className="qb-thread"
          ref={threadRef}
          onScroll={() => {
            const node = threadRef.current;
            if (node) stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
            checkSeen.current();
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
          placeholder={model.empty ? "Ask Dinosaurio…" : model.working ? "Message…" : model.placeholder}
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
