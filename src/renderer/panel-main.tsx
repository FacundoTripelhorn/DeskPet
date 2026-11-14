import { Fragment, StrictMode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { composerState, contextChangeNeedsConfirmation, contextSwitchNotice, draftHoldsPanel, resizeComposer, restoreDraft, shouldSendOnKey } from "./composer.mjs";
import { copyText } from "./clipboard";
import { ConnectionNotice, type ConnectionNoticeData } from "./ConnectionNotice";
import { connectionNotice, panelStatus, sendOutcome, visibleError } from "./connection.mjs";
import { DinosaurioPortrait } from "./DinosaurioPortrait";
import { PanelSettings } from "./PanelSettings";
import { RichMessage } from "./RichMessage";
import { PermissionCard } from "./PermissionCard";
import { approvalFolder, approvalsForMessage } from "./approval-view.mjs";
import { Welcome } from "./Welcome";
import { welcomeVisible } from "./first-run-help.mjs";
import { History } from "./HistoryPanel";
import { Icon } from "./icons";
import {
  continueBusyAfterNavigation,
  continueClickAllowed,
  continueInFlight,
  shouldApplyContinueOutcome,
} from "./continue-action.mjs";
import { contextText, displayed, leaveOptions, relativeTime, viewingHeaderStatus } from "./history.mjs";
import { attending, createSeenReporter, measureRows, repliesSeen, unreadBelow, unreadElsewhere } from "./read-tracking.mjs";
import type { ChatMessage, PanelTailLayout, PendingApproval } from "./types";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPanel;
const GREETING = "What can I help you with?";

function Panel() {
  const snapshot = useSnapshot(api);
  const [text, setText] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [navigationLabel, setNavigationLabel] = useState<string | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextConfirm, setContextConfirm] = useState<"general" | "project" | null>(null);
  const [removingQueuedId, setRemovingQueuedId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tail, setTail] = useState<PanelTailLayout | null>(null);
  // Set when the Quick Bubble shortcut kept the panel because of unsent text (Issue #33).
  const [draftKept, setDraftKept] = useState(false);
  // An unread reply of the conversation on screen ends below what is visible (Issue #26).
  const [newBelow, setNewBelow] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const contextTriggerRef = useRef<HTMLButtonElement>(null);
  const sendLock = useRef(false);
  const removingQueued = useRef(new Set<string>());
  const stickToBottom = useRef(true);
  /** A user gesture is scrolling; programmatic scroll events must not change follow intent. */
  const userScrollInProgress = useRef(false);
  /** Only a *new focus gesture* may keep a transcript control visible as content changes. */
  const preserveFocusedControl = useRef(false);
  /** Showing an approval can suspend bottom-following without losing the reader's intent. */
  const approvalFollowPause = useRef<{ requestId: string; conversationId: string; gesture: number } | null>(null);
  const userGestureVersion = useRef(0);
  const userScrollIdleTimer = useRef<number | null>(null);
  const navigationBusy = useRef(false);
  /**
   * Conversation id whose Continue IPC is in flight. Kept in state so the button can
   * disable truthfully. Cleared on navigation away (abandon) so returning can retry;
   * must not use navigationBusy — History has to stay able to leave a long session/load.
   * `continueAttempt` ignores finally from an abandoned request after a newer click.
   */
  const [continueBusyId, setContinueBusyId] = useState<string | null>(null);
  const continueAttempt = useRef(0);
  const historyOpenRef = useRef(false);
  historyOpenRef.current = historyOpen;
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsOpen;
  const contextOpenRef = useRef(false);
  contextOpenRef.current = contextMenuOpen;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  // Issue #26: a reply is read when its end is on screen in this conversation while the panel is
  // focused and visible and History or Settings is not covering it. Main checks the focus again.
  const reporter = useRef<ReturnType<typeof createSeenReporter> | null>(null);
  reporter.current ??= createSeenReporter({
    send: (conversationId: string, messageIds: string[]) => (api ? api.markSeen({ conversationId, messageIds }) : Promise.resolve(undefined)),
  });
  const checkSeen = useRef(() => {});
  const shownIdRef = useRef<string | null>(null);
  checkSeen.current = () => {
    const node = chatRef.current;
    const current = snapshotRef.current;
    if (!node || !current) {
      setNewBelow(false);
      return;
    }
    const onScreen = displayed(current);
    // Another conversation on screen is a new stretch of attention for the reporter.
    if (shownIdRef.current !== onScreen.id) {
      shownIdRef.current = onScreen.id;
      reporter.current?.reset();
    }
    const unreadIds = onScreen.readOnly ? (current.viewing?.unreadMessageIds ?? []) : (current.conversation.unreadMessageIds ?? []);
    const box = node.getBoundingClientRect();
    const rows = measureRows(node.querySelectorAll("[data-message-id]"));
    const viewport = { top: box.top, bottom: box.bottom };
    const looking = current.panelOpen && attending({
      hasFocus: document.hasFocus(),
      visibility: document.visibilityState,
      overlay: historyOpenRef.current || settingsOpenRef.current,
    });
    const seen = repliesSeen({ unreadIds, rows, viewport, attending: looking });
    if (seen.length > 0) reporter.current?.report(onScreen.id, seen);
    setNewBelow(unreadBelow({ unreadIds, rows, viewport }));
  };

  // Release the synchronous double-send guard after React commits new draft.
  useEffect(() => { sendLock.current = false; }, [text]);

  // Abandoning a restore (History selection) must release Continue busy and retire the
  // attempt so a late IPC cannot close History after return without a new Continue click.
  const shownConversationId = snapshot ? displayed(snapshot).id : null;
  useEffect(() => {
    setContinueBusyId((current) => {
      const { continueBusyId: next, abandoned } = continueBusyAfterNavigation(current, shownConversationId);
      if (abandoned) continueAttempt.current += 1;
      return next;
    });
  }, [shownConversationId]);

  // Tell main only whether unsent text is here, so the Quick Bubble shortcut never hides the
  // panel over it. While a saved conversation is shown the composer is replaced and the text
  // just waits in this window, so it does not hold the panel open.
  const hasDraft = text.trim() !== "";
  const holdsPanel = draftHoldsPanel(text, { readOnly: Boolean(snapshot && displayed(snapshot).readOnly) });
  useEffect(() => { api?.setDraftPresent(holdsPanel); }, [holdsPanel]);
  useEffect(() => { if (!hasDraft) setDraftKept(false); }, [hasDraft]);
  useEffect(() => { if (snapshot && !snapshot.panelOpen) setDraftKept(false); }, [snapshot?.panelOpen]);

  useEffect(() => {
    if (!contextMenuOpen) return undefined;
    const focus = requestAnimationFrame(() => contextMenuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
    const closeOutside = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && contextMenuRef.current?.contains(target)) return;
      if (target instanceof Node && contextTriggerRef.current?.contains(target)) return;
      setContextMenuOpen(false);
      setContextConfirm(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => {
      cancelAnimationFrame(focus);
      document.removeEventListener("pointerdown", closeOutside);
    };
  }, [contextMenuOpen]);

  useLayoutEffect(() => {
    if (composerRef.current) resizeComposer(composerRef.current);
  }, [text, historyOpen, settingsOpen, snapshot?.viewing?.id]);

  useLayoutEffect(() => {
    const node = chatRef.current;
    if (!node || !stickToBottom.current) return;
    node.scrollTop = node.scrollHeight;
  }, [snapshot?.messages, snapshot?.activity, snapshot?.viewing?.id, historyOpen, settingsOpen]);

  // After the scroll above, so a reply the reader follows is measured where it now is.
  useLayoutEffect(() => checkSeen.current(), [snapshot, historyOpen, settingsOpen]);

  // Coming back to the panel (focus, or the window shown again) can read what is on screen. A
  // report main declined while the panel was in the background may be sent again from here.
  useEffect(() => {
    const recheck = () => {
      reporter.current?.reset();
      checkSeen.current();
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);

  // Tool trails can expand after the initial bottom-scroll (their own passive effect).
  // Observe content as well as the scroller: following readers stay at the newest reply;
  // readers who manually scrolled up keep their position.
  useLayoutEffect(() => {
    const node = chatRef.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) {
        node.scrollTop = node.scrollHeight;
      } else if (!userScrollInProgress.current && preserveFocusedControl.current) {
        // Keyboard navigation can keep a Copy button focused while an expanding tool
        // trail pushes it out of the viewport. Preserve its visibility without
        // unconditionally dragging the reader to the bottom.
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && node.contains(focused)) {
          const viewport = node.getBoundingClientRect();
          const box = focused.getBoundingClientRect();
          if (box.bottom > viewport.bottom || box.top < viewport.top) {
            focused.scrollIntoView({ block: "nearest" });
          }
        }
      }
      // Layout-only changes can expose the end of an unread reply without a new snapshot.
      checkSeen.current();
    });
    const onScrollEnd = () => {
      if (userScrollInProgress.current) finishUserScroll();
    };
    node.addEventListener("scrollend", onScrollEnd);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => {
      node.removeEventListener("scrollend", onScrollEnd);
      observer.disconnect();
    };
  }, [historyOpen, settingsOpen, snapshot?.viewing?.id, snapshot?.messages]);

  useEffect(() => () => clearUserScrollTimer(), []);

  useEffect(() => {
    if (!api) return undefined;
    // Only the main process knows the authoritative position and screen work area.
    return api.onLayout((next) => {
      if ((next.edge === "left" || next.edge === "right") && Number.isFinite(next.top)) setTail(next);
    });
  }, []);

  // Issue #19: "Review" from the tray, the Quick Bubble or the desktop shows the waiting card,
  // so whatever covers the conversation closes. Nothing is answered.
  useEffect(() => {
    if (!api) return undefined;
    return api.onShowRequest(() => {
      setConfirmNew(false);
      setSettingsOpen(false);
      setHistoryOpen(false);
      setContextMenuOpen(false);
      setContextConfirm(null);
    });
  }, []);

  useEffect(() => {
    if (!api) return undefined;
    return api.onOpenHistory(() => {
      setConfirmNew(false);
      setSettingsOpen(false);
      setContextMenuOpen(false);
      setContextConfirm(null);
      setHistoryOpen(true);
    });
  }, []);

  useEffect(() => {
    if (!api) return undefined;
    // The shortcut wanted the Quick Bubble but this composer holds unsent text: show the text,
    // put the caret at its end, and say why the panel stayed.
    return api.onKeepDraft(() => {
      setConfirmNew(false);
      setSettingsOpen(false);
      setHistoryOpen(false);
      setContextMenuOpen(false);
      setContextConfirm(null);
      setDraftKept(true);
      requestAnimationFrame(() => {
        const box = composerRef.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    });
  }, []);

  useEffect(() => {
    if (!api) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSettingsOpen(false);
        setContextMenuOpen(false);
        setContextConfirm(null);
        setHistoryOpen(true);
        return;
      }
      if (event.key !== "Escape") return;
      if (contextOpenRef.current) {
        event.preventDefault();
        setContextMenuOpen(false);
        setContextConfirm(null);
        contextTriggerRef.current?.focus();
      } else if (settingsOpenRef.current) setSettingsOpen(false);
      else if (historyOpenRef.current) setHistoryOpen(false);
      else void api.closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Issue #19: a card that just appeared is scrolled into view (without moving focus), so a
  // request is never waiting below the fold. A request counts as revealed only once its card was
  // actually found and scrolled to: if Settings, History or a saved conversation covered it, the
  // reveal is tried again when the conversation shows (Codex on #46). Repeated snapshots of a
  // revealed request do nothing.
  const approvalKey = (snapshot?.approvals ?? []).map((approval) => approval.requestId).join(",");
  const revealedApprovals = useRef(new Set<string>());
  useLayoutEffect(() => {
    const ids = approvalKey ? approvalKey.split(",") : [];
    // When a revealed card disappears, restore following only if the same conversation
    // was following beforehand and there was no intervening user scroll or transcript focus.
    const paused = approvalFollowPause.current;
    if (paused && !ids.includes(paused.requestId)) {
      approvalFollowPause.current = null;
      if (ids.length === 0 && paused.conversationId === snapshot?.conversation.id
        && paused.gesture === userGestureVersion.current) {
        stickToBottom.current = true;
        const chat = chatRef.current;
        if (chat) chat.scrollTop = chat.scrollHeight;
      }
    }
    for (const id of [...revealedApprovals.current]) if (!ids.includes(id)) revealedApprovals.current.delete(id);
    const pending = ids.filter((id) => !revealedApprovals.current.has(id));
    if (pending.length === 0) return;
    const reveal = () => {
      const chat = chatRef.current;
      const node = chat?.querySelector(`[data-request-id="${pending[pending.length - 1]}"]`);
      if (!chat || !node) return;
      // The whole card when it fits, its buttons last; otherwise its top, so the command shows first.
      const fits = node.getBoundingClientRect().height <= chat.clientHeight;
      // A newly revealed approval outranks focus left on an older Copy button.
      preserveFocusedControl.current = false;
      // Following to the bottom must not hide this approval behind a queued message
      // rendered after it. Determine where the card would land after bottom-scrolling.
      const remainingScroll = Math.max(0, chat.scrollHeight - chat.clientHeight - chat.scrollTop);
      const hiddenAtBottom = node.getBoundingClientRect().top - remainingScroll < chat.getBoundingClientRect().top;
      const pauseFollowing = !fits || hiddenAtBottom;
      // Preserve the prior follow intent until the card disappears, provided the
      // reader does not deliberately scroll or focus elsewhere in the meantime.
      if (pauseFollowing && stickToBottom.current) {
        approvalFollowPause.current = {
          requestId: pending[pending.length - 1],
          conversationId: snapshot?.conversation.id ?? "",
          gesture: userGestureVersion.current,
        };
      }
      if (pauseFollowing) stickToBottom.current = false;
      node.scrollIntoView({ block: fits ? "end" : "start" });
      for (const id of pending) {
        if (chat.querySelector(`[data-request-id="${id}"]`)) revealedApprovals.current.add(id);
      }
    };
    reveal();
    // A panel that loads while a request waits lays out again once its fonts arrive.
    void document.fonts?.ready.then(reveal);
  }, [approvalKey, historyOpen, settingsOpen, snapshot?.viewing?.id]);

  // Architecture §10.3: tell main which approval cards are actually visible. No timestamp leaves
  // the panel. History, Settings and a saved view report an empty set so Allow once cannot arm.
  useEffect(() => {
    const conversationId = snapshot?.conversation.id;
    if (!api || !conversationId) return undefined;
    const covered = historyOpen || settingsOpen || Boolean(snapshot?.viewing);
    const chat = chatRef.current;
    if (covered || !chat || typeof IntersectionObserver === "undefined") {
      api.reportApprovalsPresented({ conversationId, requestIds: [] });
      return undefined;
    }
    const visible = new Set<string>();
    const send = () => api.reportApprovalsPresented({ conversationId, requestIds: [...visible].slice(0, 8) });
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.requestId;
        if (!id) continue;
        if (entry.isIntersecting) visible.add(id);
        else visible.delete(id);
      }
      send();
    }, { root: chat, threshold: 0.01 });
    const nodes = chat.querySelectorAll("[data-request-id]");
    nodes.forEach((node) => observer.observe(node));
    if (nodes.length === 0) send();
    return () => observer.disconnect();
  }, [approvalKey, historyOpen, settingsOpen, snapshot?.viewing?.id, snapshot?.conversation.id, snapshot?.panelOpen]);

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

  const { hasSession, ended, running, settingUp, started, canSend, sendLabel, canStartNew } = composerState(snapshot, text);
  const shown = displayed(snapshot);
  const leave = leaveOptions(snapshot);
  const notice = connectionNotice(snapshot) as ConnectionNoticeData | null;
  const status = panelStatus(snapshot, { checking });
  const resumeWaiting = continueInFlight({
    conversationId: shown.readOnly ? shown.id : null,
    resumeState: shown.resume?.state ?? null,
    continueBusyId,
  });
  const resuming = shown.readOnly && resumeWaiting;
  const viewingStatus = shown.readOnly
    ? (resuming && shown.resume?.state !== "resuming" && !snapshot.setup
      ? { text: "Restoring session…", tone: "setup" as const }
      : viewingHeaderStatus(snapshot, snapshot.viewing))
    : null;
  const statusLabel = navigationLabel ?? (viewingStatus?.text ?? status.text);
  const statusTone = navigationLabel ? "setup" : (viewingStatus?.tone ?? status.tone);
  const contextLabel = shown.readOnly ? shown.context.label : snapshot.context.label;
  const headerContext = contextLabel === "General chat" ? "General" : contextLabel;
  const shownError = visibleError(snapshot, actionError, notice);
  const statusError = snapshot.errorKind === "status" || !snapshot.cli.available || (snapshot.auth.checked && !snapshot.auth.authenticated);
  const showWelcome = welcomeVisible(snapshot, { readOnly: shown.readOnly, noticeVisible: Boolean(notice) });
  const placeholder = ended ? "Start a new conversation to keep talking"
    : running ? "Add another message…" : "Write to Dinosaurio…";
  const contextNotice = contextSwitchNotice(snapshot, Boolean(navigationLabel));
  // Unread replies in conversations other than the one on screen (Issue #26).
  const elsewhere = unreadElsewhere(snapshot.unread, shown.id);
  const contextBusy = Boolean(contextNotice);
  const shownIds = new Set(shown.messages.map((message: ChatMessage) => message.id));

  function clearUserScrollTimer() {
    if (userScrollIdleTimer.current !== null) {
      window.clearTimeout(userScrollIdleTimer.current);
      userScrollIdleTimer.current = null;
    }
  }

  function finishUserScroll() {
    if (!userScrollInProgress.current) return;
    userScrollInProgress.current = false;
    clearUserScrollTimer();
    const node = chatRef.current;
    if (node) stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
  }

  function armUserScrollIdle() {
    // Native scrollend fires when smooth keyboard motion or touch inertia *really* stops.
    // A bounded idle fallback covers gestures that produce no scroll event (e.g. at an edge).
    clearUserScrollTimer();
    userScrollIdleTimer.current = window.setTimeout(finishUserScroll, 350);
  }

  function beginUserScroll() {
    userGestureVersion.current += 1;
    userScrollInProgress.current = true;
    stickToBottom.current = false;
    // A user who scrolls away from an earlier focused Copy intentionally wants to read
    // elsewhere. Never let its retained DOM focus drag the viewport back on the next resize.
    preserveFocusedControl.current = false;
    armUserScrollIdle();
  }

  function onChatScroll() {
    // DOM updates and Chrome scroll anchoring also fire scroll events. They only affect
    // follow intent while the user has initiated a scroll, and only once it settles.
    if (userScrollInProgress.current) armUserScrollIdle();
    checkSeen.current();
  }

  /**
   * Issue #19: the answer to one card. Main decides whether it counts; a refusal (too soon, not
   * focused, no longer waiting) is shown like any other action error, and nothing is retried.
   */
  async function onAnswerPermission(approval: PendingApproval, decision: "allow" | "deny") {
    setActionError(null);
    try {
      const result = await api?.answerPermission({
        conversationId: approval.conversationId,
        requestId: approval.requestId,
        decision,
        fingerprint: approval.fingerprint,
      });
      if (result && !result.ok) setActionError(result.error ?? "DeskPet could not answer that request. Nothing was run.");
    } catch {
      setActionError("DeskPet could not answer that request. Nothing was run.");
    }
  }

  /** "New reply below": scroll to it; seeing it is what reads it. */
  function onJumpToNew() {
    const node = chatRef.current;
    if (!node) return;
    userScrollInProgress.current = false;
    clearUserScrollTimer();
    stickToBottom.current = true;
    node.scrollTop = node.scrollHeight;
  }

  /** Explicit "Mark as read" (Issue #26): no focus or scrolling needed. */
  async function onMarkRead(id: string): Promise<boolean> {
    setActionError(null);
    try {
      const result = await api?.markConversationRead(id);
      if (result && !result.ok) {
        setActionError(result.error ?? "Could not mark that reply as read.");
        return false;
      }
      return true;
    } catch {
      setActionError("Could not mark that reply as read.");
      return false;
    }
  }

  async function onMarkAllRead() {
    setActionError(null);
    try {
      const result = await api?.markAllRead();
      if (result && !result.ok) setActionError(result.error ?? "Could not mark every reply as read.");
    } catch {
      setActionError("Could not mark every reply as read.");
    }
  }

  function openHistory() {
    setConfirmNew(false);
    setSettingsOpen(false);
    setContextMenuOpen(false);
    setContextConfirm(null);
    setHistoryOpen(true);
  }

  async function onCheck() {
    setChecking(true);
    setActionError(null);
    try {
      const result = await api?.refreshStatus();
      if (result && !result.ok) setActionError(result.error ?? "Could not check Cursor.");
    } catch {
      setActionError("Could not check Cursor.");
    } finally {
      setChecking(false);
    }
  }

  async function onInstallGuide() {
    setActionError(null);
    try {
      const result = await api?.openInstallGuide();
      if (result && !result.ok) setActionError(result.error ?? "Could not open the install guide.");
    } catch {
      setActionError("Could not open the install guide.");
    }
  }

  /** Hiding the help changes nothing about chatting; a failed save only means it may show again. */
  async function onDismissWelcome() {
    try {
      await api?.dismissFirstRunHelp();
    } catch {
      // The main process owns this preference. The card closes on the next snapshot, or stays.
    }
  }

  /** Honest feedback during potentially slow IPC or native folder selection. */
  async function navigate(
    label: string,
    operation: () => Promise<{ ok: boolean; error?: string }> | undefined,
    failure: string,
  ): Promise<boolean> {
    if (navigationBusy.current) return false;
    navigationBusy.current = true;
    setNavigationLabel(label);
    setActionError(null);
    try {
      const result = await operation();
      if (!result?.ok) {
        setActionError(result?.error ?? failure);
        return false;
      }
      return true;
    } catch {
      setActionError(failure);
      return false;
    } finally {
      navigationBusy.current = false;
      setNavigationLabel(null);
    }
  }

  async function onPick() {
    if (await navigate("Choosing project…", () => api?.switchProjectContext(), "Could not choose or switch to that folder.")) {
      setContextMenuOpen(false);
      setContextConfirm(null);
    }
  }

  async function onGeneral() {
    if (await navigate("Switching to General…", () => api?.switchGeneralContext(), "Could not switch to General chat.")) {
      setContextMenuOpen(false);
      setContextConfirm(null);
    }
  }

  function requestContext(kind: "general" | "project") {
    if (contextBusy) return;
    if (kind === "general" && snapshot?.context.kind === "general") {
      setContextMenuOpen(false);
      return;
    }
    if (contextChangeNeedsConfirmation(snapshot)) {
      setContextConfirm(kind);
    } else if (kind === "project") void onPick();
    else void onGeneral();
  }

  function applyContextConfirmation() {
    const kind = contextConfirm;
    setContextConfirm(null);
    if (kind === "project") void onPick();
    else if (kind === "general") void onGeneral();
  }

  async function onNewConversation() {
    setConfirmNew(false);
    if (await navigate("Starting a new chat…", () => api?.newConversation(), "Could not start a new conversation.")) {
      setHistoryOpen(false);
      setSettingsOpen(false);
    }
  }

  /** One obvious way to an empty chat. Ending a started conversation asks first. */
  function onRequestNew() {
    setActionError(null);
    if (leave.newNeedsConfirm) setConfirmNew(true);
    else void onShow(null);
  }

  async function onShow(id: string | null) {
    setConfirmNew(false);
    const label = id === null ? "Returning to chat…" : "Loading conversation…";
    if (await navigate(label, () => api?.selectConversation(id), "Could not open that conversation.")) {
      stickToBottom.current = true;
      setHistoryOpen(false);
      setSettingsOpen(false);
    }
  }

  /**
   * Restore the original Cursor session (Issue #7 phase 3).
   * Progress comes from the snapshot header / waiting strip. Do not hold
   * `navigationBusy` for the whole `session/load` — History must stay able to
   * select another conversation and abandon the restore (can take tens of seconds).
   * Local busy is state (not a silent ref) and clears when selection leaves this id.
   */
  async function onContinue() {
    const id = shown.readOnly ? shown.id : null;
    if (!continueClickAllowed({
      available: Boolean(shown.resume?.available),
      resumeState: shown.resume?.state ?? null,
      continueBusyId,
      conversationId: id,
      navigationBusy: navigationBusy.current,
      running,
      settingUp,
    })) return;
    setConfirmNew(false);
    const attempt = ++continueAttempt.current;
    setContinueBusyId(id);
    setActionError(null);
    try {
      const result = await api?.continueConversation(id);
      // Drop abandoned IPC outcomes even when A is on screen again (A→B→A retry in flight).
      const apply = shouldApplyContinueOutcome({
        requestId: id,
        snapshot: snapshotRef.current,
        attempt,
        currentAttempt: continueAttempt.current,
      });
      if (!result?.ok) {
        if (apply) setActionError(result?.error ?? "Could not continue that conversation in Cursor.");
        return;
      }
      if (!apply) return;
      stickToBottom.current = true;
      setHistoryOpen(false);
      setSettingsOpen(false);
    } catch {
      if (shouldApplyContinueOutcome({
        requestId: id,
        snapshot: snapshotRef.current,
        attempt,
        currentAttempt: continueAttempt.current,
      })) {
        setActionError("Could not continue that conversation in Cursor.");
      }
    } finally {
      // Do not clear a newer Continue click (retry after A→B→A) when this request settles.
      if (continueAttempt.current === attempt) {
        setContinueBusyId((current) => (current === id ? null : current));
      }
    }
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
    if (sendLock.current || navigationBusy.current || contextConfirm || !canSend || !outgoing.trim()) return;
    sendLock.current = true;
    setText("");
    setActionError(null);
    setConfirmNew(false);
    stickToBottom.current = true;
    // Resolves when the whole Cursor turn ends, so nothing here may gate later sends.
    let outcome;
    try {
      outcome = sendOutcome(await api?.sendPrompt({ conversationId: snapshotRef.current?.conversation.id ?? "", text: outgoing }));
    } catch {
      outcome = sendOutcome(undefined, { threw: true });
    }
    if (outcome.restore) {
      // Text typed while the send was in flight stays, after the restored message.
      setText((current) => restoreDraft(current, outgoing));
      requestAnimationFrame(() => composerRef.current?.focus());
    }
    if (outcome.error) setActionError(outcome.error);
  }

  async function onRemoveQueued(id: string) {
    if (removingQueued.current.has(id)) return;
    removingQueued.current.add(id);
    setRemovingQueuedId(id);
    setActionError(null);
    try {
      const result = await api?.removeQueued({ conversationId: snapshotRef.current?.conversation.id ?? "", id });
      if (!result?.ok) setActionError(result?.error ?? "The message could not be removed from the queue.");
    } catch {
      setActionError("The message could not be removed from the queue.");
    } finally {
      removingQueued.current.delete(id);
      setRemovingQueuedId(null);
    }
  }

  async function onCancel() {
    setActionError(null);
    const result = await api?.cancel({ conversationId: snapshotRef.current?.conversation.id ?? "" });
    if (result && !result.ok) setActionError(result.error ?? "Could not cancel the turn.");
  }

  async function onCopy(message: ChatMessage) {
    if (await copyText(message.content)) setCopiedId(message.id);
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
      {statusError && !notice && !hasSession && !shown.readOnly && (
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
              setSettingsOpen(false);
              setContextMenuOpen(false);
              setContextConfirm(null);
              setHistoryOpen((open) => !open);
            }}
          >
            <Icon name="history" />
          </button>
          <button
            type="button"
            className="header-action"
            aria-label="Settings and diagnostics"
            aria-expanded={settingsOpen}
            aria-controls="panel-settings"
            title="Settings, Cursor diagnostics, and permission information"
            onClick={() => {
              setHistoryOpen(false);
              setContextMenuOpen(false);
              setContextConfirm(null);
              setSettingsOpen((open) => !open);
            }}
          >
            <Icon name="settings" />
          </button>
          <button type="button" className="header-action" aria-label="Close panel" onClick={() => void api?.closePanel()} title="Close panel (Esc). Dinosaurio stays.">
            <Icon name="close" />
          </button>
        </header>

        {settingsOpen ? (
          <div className="panel-scroll panel-settings-scroll">
            <PanelSettings
              snapshot={snapshot}
              checking={checking}
              onCheck={() => void onCheck()}
              onClose={() => setSettingsOpen(false)}
              onDesktopPreviews={(enabled) => void api?.setDesktopPreviews(enabled)}
            />
            {shownError && errorRow}
          </div>
        ) : historyOpen ? (
          <div className="panel-scroll">
            <History
              snapshot={snapshot}
              onOpen={(id) => void onShow(id)}
              onRename={onRename}
              onRemove={onRemove}
              onMarkRead={onMarkRead}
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
            {notice && !shown.readOnly && (
              <ConnectionNotice notice={notice} checking={checking} onCheck={() => void onCheck()} onInstallGuide={() => void onInstallGuide()} />
            )}
            {/* Issue #19: a saved conversation is on screen while the current one waits for an answer. */}
            <div className="needs-you-live" role="status">
              {shown.readOnly && (snapshot.needsYou?.count ?? 0) > 0 && (
                <div className="unread-strip needs-you-strip">
                  <Icon name="terminal" />
                  <span className="unread-strip-text"><strong>Needs you</strong> · Cursor is waiting for an answer in your current chat</span>
                  <span className="unread-strip-actions">
                    <button type="button" className="small" onClick={() => void onShow(null)}>Review</button>
                  </span>
                </div>
              )}
            </div>
            {/* Always mounted, so a new unread reply elsewhere is announced politely. */}
            <div className="unread-live" role="status">
              {elsewhere && (
                <div className="unread-strip">
                  <span className="unread-dot" aria-hidden="true" />
                  <span className="unread-strip-text" title={elsewhere.text}>{elsewhere.text}</span>
                  <span className="unread-strip-actions">
                    {elsewhere.kind === "one" ? (
                      <>
                        <button type="button" className="small" onClick={() => void onShow(elsewhere.current ? null : elsewhere.id)}>Open</button>
                        <button type="button" className="small quiet" onClick={() => void onMarkRead(elsewhere.id)}>Mark as read</button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="small" onClick={openHistory}>Show</button>
                        <button type="button" className="small quiet" onClick={() => void onMarkAllRead()}>Mark all as read</button>
                      </>
                    )}
                  </span>
                </div>
              )}
            </div>
            <div className="chat" ref={chatRef} onScroll={onChatScroll}
              onFocusCapture={(event) => {
                if (event.target instanceof Element && event.target.closest(".permission-card")) {
                  // Focusing Allow once/Deny is not a request to stop following the stream.
                  // A focused approval button must not resurrect an older transcript focus.
                  preserveFocusedControl.current = false;
                  return;
                }
                userGestureVersion.current += 1;
                stickToBottom.current = false;
                preserveFocusedControl.current = true;
              }}
              onWheelCapture={beginUserScroll}
              onTouchMoveCapture={beginUserScroll}
              onPointerDownCapture={(event) => {
                if (event.target === event.currentTarget) beginUserScroll();
              }}
              onPointerMoveCapture={(event) => {
                if (event.buttons === 1 && event.target === event.currentTarget) beginUserScroll();
              }}
              onKeyDownCapture={(event) => {
                // Space activates a focused button/summary; it is not a scroll gesture.
                // In particular, allowing or denying an approval must not clear follow intent.
                if (event.key === " " && event.target instanceof HTMLElement
                  && event.target.closest("button, summary, input, textarea, select, [role='button']")) return;
                if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) beginUserScroll();
              }}
              aria-live={shown.readOnly ? undefined : "polite"}>
              {shown.messages.length === 0 && !shown.readOnly && (
                <article className="bubble bubble-assistant bubble-greeting">
                  <p>{GREETING}</p>
                </article>
              )}
              {showWelcome && <Welcome onDismiss={() => void onDismissWelcome()} />}
              {shown.messages.map((message: ChatMessage) => (
                <Fragment key={message.id}>
                  <RichMessage
                    message={message}
                    copied={copiedId === message.id}
                    onCopy={(item) => void onCopy(item)}
                    onRemoveQueued={(id) => void onRemoveQueued(id)}
                    removingQueued={removingQueuedId === message.id}
                    waiting={!shown.readOnly && approvalsForMessage(snapshot.approvals, message.id, shownIds).length > 0}
                  />
                  {/* Issue #19: a command waiting for an answer sits under the reply that asked. */}
                  {!shown.readOnly && approvalsForMessage(snapshot.approvals, message.id, shownIds).map((approval: PendingApproval) => (
                    <PermissionCard key={approval.requestId} approval={approval} where={headerContext}
                      folder={approvalFolder(snapshot)} onAnswer={onAnswerPermission} />
                  ))}
                </Fragment>
              ))}
              {!shown.readOnly && approvalsForMessage(snapshot.approvals, null, shownIds).map((approval: PendingApproval) => (
                <PermissionCard key={approval.requestId} approval={approval} where={headerContext}
                  folder={approvalFolder(snapshot)} onAnswer={onAnswerPermission} />
              ))}
            </div>
            {newBelow && (
              <button type="button" className="small new-below" onClick={onJumpToNew}>
                New reply below
              </button>
            )}

            {snapshot.queueNote && !shown.readOnly && <p className="note">{snapshot.queueNote}</p>}
            {(shown.readOnly ? actionError : shownError) && errorRow}
          </div>
        )}

        {snapshot.storageNotice && <p className="note storage-note" role="status">{snapshot.storageNotice}</p>}

        {historyOpen || settingsOpen ? null : shown.readOnly ? (
          <section className={`composer readonly-bar${resuming ? " resume-waiting" : ""}`} aria-label={resuming ? "Restoring conversation" : "Saved conversation"}>
            {resuming ? (
              <p className="note readonly-note resume-waiting-note" role="status">
                {shown.resume?.state === "resuming"
                  ? shown.note
                  : "Restoring the original Cursor session. Your messages stay as they are."}
              </p>
            ) : (
              <>
                <p className="note readonly-note">{shown.note}</p>
                {(running || settingUp) && <p className="note">Your current conversation is still running. Viewing History does not interrupt it.</p>}
                {confirmRow}
                <div className="row">
                  {shown.resume?.available ? (
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void onContinue()}
                      disabled={!continueClickAllowed({
                        available: true,
                        resumeState: shown.resume.state,
                        continueBusyId,
                        conversationId: shown.id,
                        navigationBusy: Boolean(navigationLabel),
                        running,
                        settingUp,
                      })}
                      title={running || settingUp ? "Wait for the current reply to finish before continuing in Cursor." : undefined}
                    >
                      {shown.resume.state === "failed" ? "Try again" : "Continue in Cursor"}
                    </button>
                  ) : null}
                  {leave.back ? (
                    <>
                      <button type="button" className={shown.resume?.available ? undefined : "primary"} onClick={() => void onShow(null)}>
                        Back to current chat
                      </button>
                      <button type="button" onClick={onRequestNew} disabled={!leave.canStartNew} title={leave.busyReason ?? undefined}>
                        New conversation
                      </button>
                    </>
                  ) : (
                    <button type="button" className={shown.resume?.available ? undefined : "primary"} onClick={() => void onShow(null)}>
                      New chat
                    </button>
                  )}
                </div>
              </>
            )}
          </section>
        ) : (
          <form
            className="composer composer-compact"
            onSubmit={(event) => {
              event.preventDefault();
              void onSend();
            }}
          >
            {draftKept && (
              <p className="note draft-kept-note" role="status">
                Your unsent message is still here. Send or clear it to switch to the Quick Bubble.
              </p>
            )}
            <div className="composer-entry">
              <textarea
                ref={composerRef}
                rows={1}
                value={text}
                placeholder={placeholder}
                disabled={ended}
                autoFocus
                aria-label="Message"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (shouldSendOnKey(event)) {
                    event.preventDefault();
                    void onSend();
                  }
                }}
              />
            </div>
            <div className="composer-context">
              {contextMenuOpen && (
                <div className="context-menu" ref={contextMenuRef} id="context-menu" role="group" aria-label="Conversation context">
                  <p className="context-menu-heading">Conversation context</p>
                  {contextConfirm ? (
                    <div className="context-menu-confirm" role="alertdialog" aria-label="Confirm context change">
                      <p>Switching context starts a new conversation. Your previous conversation remains in local History.</p>
                      <div className="row">
                        <button type="button" className="primary small" onClick={applyContextConfirmation}>Start new chat</button>
                        <button type="button" className="small quiet" onClick={() => setContextConfirm(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : contextNotice ? (
                    <div className="context-menu-blocked" role="status" aria-label="Project switching unavailable">
                      <p className="context-menu-blocked-title">
                        <Icon name="warning" /> {contextNotice.title}
                      </p>
                      <p>{contextNotice.detail}</p>
                    </div>
                  ) : (
                    <>
                      <button type="button" className="context-option"
                        onClick={() => requestContext("general")} aria-current={snapshot.context.kind === "general" ? "true" : undefined}>
                        General <small>Quick questions, no selected project</small>
                      </button>
                      <button type="button" className="context-option"
                        onClick={() => requestContext("project")}>
                        <Icon name="folder" /> Open a project folder…
                      </button>
                      <p className="context-menu-note">Selecting a folder sets context, not a filesystem sandbox.</p>
                    </>
                  )}
                </div>
              )}
              <div className="composer-toolbar">
                <button
                  ref={contextTriggerRef}
                  type="button"
                  className={`context-chip context-${snapshot.context.kind} context-trigger`}
                  aria-label="Choose conversation context"
                  aria-expanded={contextMenuOpen}
                  aria-controls="context-menu"
                  title={snapshot.context.label}
                  onClick={() => { setContextConfirm(null); setContextMenuOpen((open) => !open); }}
                >
                  <span className="context-trigger-label">{contextText(snapshot.context)}</span>
                  <span className="context-trigger-chevron" aria-hidden="true">⌃</span>
                </button>
                <div className="composer-actions">
                  {running && (
                    <button type="button" className="composer-stop" onClick={() => void onCancel()} aria-label="Cancel current reply">
                      Stop
                    </button>
                  )}
                  <button type="submit" className="primary composer-send" disabled={!canSend || Boolean(navigationLabel) || Boolean(contextConfirm)}>{sendLabel}</button>
                </div>
              </div>
            </div>
            <div className="composer-meta">
              <span className="composer-hint">Enter sends · Shift+Enter adds a line</span>
              {started && (
                <button type="button" className="small quiet" onClick={() => setConfirmNew(true)} disabled={!canStartNew}>
                  New chat
                </button>
              )}
            </div>
            {confirmRow}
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
