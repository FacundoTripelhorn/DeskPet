export type PetAnimation = "idle" | "working" | "waiting" | "completed" | "error";
export type PanelPhase = "idle" | "working" | "completed" | "cancelled" | "disconnected" | "error" | "stalled";

export interface SessionRecord {
  deskpetSessionId: string;
  providerSessionId: string;
  cwd: string;
  active: boolean;
}

export interface MessageStep {
  id: string;
  title: string;
  kind: string;
  status: "in_progress" | "completed" | "denied" | "error" | "updated" | "cancelled" | "allowed" | "expired";
}

/**
 * A command request waiting for the person (Issue #19). `command` is exactly what Cursor sent,
 * unredacted, so the card can show what would run; `details` are the request's other fields.
 */
export interface PendingApproval {
  requestId: string;
  conversationId: string;
  messageId: string;
  command: string;
  details: Array<[string, string]>;
  fingerprint: string;
  createdAt: number;
  expiresAt: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  createdAt: number;
  content: string;
  /**
   * User: `pending` waits for the session to start, `queued` waits for the
   * running turn, `unsent` never reached Cursor. Assistant: `interrupted`
   * means DeskPet stopped before the reply finished.
   */
  status: "pending" | "queued" | "unsent" | "streaming" | "complete" | "cancelled" | "error" | "interrupted";
  /** Minimal, redacted events bound to this assistant reply; no raw tool input. */
  steps?: MessageStep[];
}

export type ConversationStatus = "active" | "ended" | "interrupted";

export interface HistoryItem {
  id: string;
  title: string;
  context: ConversationContext;
  createdAt: number;
  updatedAt: number;
  status: ConversationStatus;
  messageCount: number;
  /** The conversation the composer talks to. */
  current: boolean;
  /** The current conversation and its Cursor session is open right now. */
  live: boolean;
  /** Finished replies in this conversation not seen yet (Issue #26). */
  unread: number;
}

/** Continue-in-Cursor eligibility for a saved conversation (Issue #7 phase 3). */
export type ResumeState = "idle" | "resuming" | "ready" | "unavailable" | "failed";

export interface ConversationResume {
  /** True when DeskPet can attempt a real `session/load` for this conversation. */
  available: boolean;
  state: ResumeState;
  reason: string | null;
  note: string;
}

/** A saved conversation shown read-only until Continue restores its Cursor session. */
export interface ViewedConversation {
  id: string;
  title: string;
  context: ConversationContext;
  createdAt: number;
  updatedAt: number;
  status: ConversationStatus;
  readOnly: true;
  note: string;
  /** Real provider resume, distinct from browsing local History. */
  resume?: ConversationResume;
  messages: ChatMessage[];
  /** Replies in this saved conversation not seen yet (Issue #26). */
  unreadMessageIds: string[];
}

/** One conversation with finished replies not seen yet (Issue #26). */
export interface UnreadConversation {
  id: string;
  title: string;
  count: number;
  /** The conversation the composer talks to. */
  current: boolean;
}

export type SetupStage = "connecting" | "starting";

export interface ConversationContext {
  kind: "general" | "project";
  /** "General chat", or the project folder name. Never a full path. */
  label: string;
}

export interface SpeechPreview {
  messageId: string;
  text: string;
  /** The conversation the preview belongs to, so a later notification can open it. */
  conversationId?: string | null;
}

/** A live conversation other than a full transcript (architecture §14). No prompts or tool input. */
export interface LiveConversation {
  conversationId: string;
  title: string;
  context: ConversationContext;
  status: string;
  focused: boolean;
  unread: number;
  queued: number;
  since: number;
}

export interface Snapshot {
  cli: { available: boolean; detail: string };
  auth: {
    checked: boolean;
    authenticated: boolean;
    method: string | null;
    reasonCode: string | null;
    reason: string | null;
  };
  projectDirectory: string | null;
  context: ConversationContext;
  setup: SetupStage | null;
  sessions: SessionRecord[];
  activeSessionId: string | null;
  phase: PanelPhase;
  pet: PetAnimation;
  messages: ChatMessage[];
  activity: string | null;
  speechPreview: SpeechPreview | null;
  desktopPreviews: boolean;
  /** Optional welcome help. Hidden once dismissed, and after a conversation really starts. */
  firstRun: { helpDismissed: boolean };
  tools: Array<{ id: string; title: string; kind: string; status: string }>;
  permissions: Array<{ title: string; kind: string; decision: string; explanation: string }>;
  approvals: PendingApproval[];
  /** Desktop attention for waiting requests: the "!" badge count and the "Needs you" bubble. */
  needsYou: { count: number; desktop: boolean };
  queued: number;
  queueNote: string | null;
  error: string | null;
  /** `status` errors are about Cursor CLI or login; Check Cursor can clear them. */
  errorKind: "status" | "run" | null;
  panelOpen: boolean;
  /** The pet window's Quick Bubble is showing. Never open together with the panel. */
  quickBubbleOpen: boolean;
  /** Screen position of the cat's frame. The window is laid out around it. */
  petPosition: { x: number; y: number } | null;
  conversation: {
    id: string;
    title: string | null;
    status: ConversationStatus | null;
    live: boolean;
    saved: boolean;
    /** Finished replies of the active conversation not seen yet (Issue #26). */
    unreadMessageIds: string[];
  };
  viewing: ViewedConversation | null;
  selectedConversationId: string | null;
  history: { loaded: boolean; items: HistoryItem[] };
  /**
   * Unread replies across every conversation, newest conversation first (Issue #26). Independent
   * of desktop previews: an expired or disabled preview never clears it.
   */
  unread: { total: number; conversations: UnreadConversation[] };
  /** A short, non-blocking note about local history (for example a failed save). */
  storageNotice: string | null;
  /** The conversation the composer talks to. */
  focusedConversationId: string;
  /** Live Cursor sessions in use, and the shipped limit. */
  capacity: { used: number; limit: number };
  /** Metadata for conversations that have a runtime. Not their transcripts. */
  live: LiveConversation[];
}

/** Main-process-only layout of the panel's 14x24 decorative tail. */
export interface PanelTailLayout {
  edge: "left" | "right";
  top: number;
}

/** Sent by the main process when the speech bubble placement changes. */
export interface PetLayout {
  bubble: { placement: "above" | "below"; offsetX: number } | null;
  /** Where the Quick Bubble sits in the pet window, from the main process. */
  quick: QuickLayout | null;
}

export interface QuickLayout {
  placement: "above" | "below";
  /** Bubble center relative to the window center, in DIP. */
  offsetX: number;
  /** Pointer tip, from the bubble's left edge. */
  pointerX: number;
  /** Distance from the window edge nearest the bubble's anchor to the bubble's edge. */
  inset: number;
  /** The tallest the bubble may be here without leaving the work area. */
  maxHeight: number;
}

export interface IpcResult {
  ok: boolean;
  snapshot?: Snapshot;
  error?: string;
  /** The message never reached Cursor, so the draft can go back in the composer. */
  unsent?: boolean;
}

export interface PetBridge {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  onLayout(callback: (layout: PetLayout) => void): () => void;
  /**
   * Main's request to focus the Quick Bubble composer, sent only after an explicit gesture
   * (the global Quick Bubble shortcut or the tray's Quick Chat), never for a snapshot change.
   */
  onFocusComposer(callback: () => void): () => void;
  openPanel(): Promise<IpcResult>;
  /** Close the panel (a click on Dinosaurio while it is open). It never stops running work. */
  closePanel(): Promise<IpcResult>;
  /** Show or hide the Quick Bubble. Hiding never stops running work. */
  setQuickBubble(open: boolean): Promise<IpcResult>;
  /** Send into the conversation the bubble is showing. Same validation and queue as the panel. */
  sendPrompt(payload: { conversationId: string; text: string }): Promise<IpcResult>;
  /** The explicit Stop action for that conversation. Esc and outside clicks never call it. */
  cancel(payload: { conversationId: string }): Promise<IpcResult>;
  /**
   * The open bubble shows these whole replies (Issue #26). Main marks them read only if the pet
   * window is focused and the bubble shows that conversation.
   */
  markSeen(payload: { conversationId: string; messageIds: string[] }): Promise<IpcResult>;
  /** Open the panel on the newest conversation with an unread reply. It reads nothing. */
  openUnread(): Promise<IpcResult>;
  /** Open the panel on a waiting command request (Issue #19). The pet window cannot answer it. */
  reviewRequest(): Promise<IpcResult>;
  movePet(position: { x: number; y: number }): Promise<IpcResult>;
  setPassthrough(passthrough: boolean): void;
}

export interface PanelBridge {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  /** Open existing local History after the global History shortcut summons the panel. */
  onOpenHistory(callback: () => void): () => void;
  /** The Quick Bubble shortcut kept the panel open because its composer holds unsent text. */
  onKeepDraft(callback: () => void): () => void;
  /** "Review" asked the panel to show a waiting command card (Issue #19): close overlays. */
  onShowRequest(callback: () => void): () => void;
  /** Report whether the composer holds unsent text. Only the boolean leaves the panel. */
  setDraftPresent(present: boolean): void;
  onLayout(callback: (layout: PanelTailLayout) => void): () => void;
  refreshStatus(): Promise<IpcResult>;
  pickDirectory(): Promise<IpcResult>;
  useGeneralChat(): Promise<IpcResult>;
  switchProjectContext(): Promise<IpcResult>;
  switchGeneralContext(): Promise<IpcResult>;
  newConversation(): Promise<IpcResult>;
  listConversations(): Promise<IpcResult>;
  selectConversation(id: string | null): Promise<IpcResult>;
  /** Restore the original Cursor session for a saved conversation (`session/load`). */
  continueConversation(id: string): Promise<IpcResult>;
  renameConversation(id: string, title: string): Promise<IpcResult>;
  deleteConversation(id: string): Promise<IpcResult>;
  sendPrompt(payload: { conversationId: string; text: string }): Promise<IpcResult>;
  cancel(payload: { conversationId: string }): Promise<IpcResult>;
  removeQueued(payload: { conversationId: string; id: string }): Promise<IpcResult>;
  /**
   * End the shown conversation's runtime. Phase 5's confirmation UI calls this; the panel does not
   * offer it yet. `sessionId` is DeskPet's runtime instance id from the snapshot.
   */
  endSession(payload: { conversationId: string; sessionId: string; stopRunning: boolean }): Promise<IpcResult>;
  /** Which approval cards are on screen. Ids only; main stamps the time. */
  reportApprovalsPresented(payload: { conversationId: string; requestIds: string[] }): void;
  closePanel(): Promise<IpcResult>;
  setDesktopPreviews(enabled: boolean): Promise<IpcResult>;
  /**
   * The end of these replies is on screen (Issue #26). Main marks them read only if the panel is
   * visible and focused and shows that conversation.
   */
  markSeen(payload: { conversationId: string; messageIds: string[] }): Promise<IpcResult>;
  /**
   * Answer one waiting command request (Issue #19). Main allows it once only if the panel is
   * focused, has been for a moment, and the request still waits with this fingerprint.
   */
  answerPermission(payload: { conversationId: string; requestId: string; decision: "allow" | "deny"; fingerprint: string }): Promise<IpcResult>;
  /** Explicit "Mark as read" for one conversation. */
  markConversationRead(id: string): Promise<IpcResult>;
  /** Explicit "Mark all as read". */
  markAllRead(): Promise<IpcResult>;
  /** Hide the optional welcome help. It cannot bring it back or change anything else. */
  dismissFirstRunHelp(): Promise<IpcResult>;
  /** Open Cursor's CLI install guide in the browser. The address is fixed in the main process. */
  openInstallGuide(): Promise<IpcResult>;
  quit(): Promise<IpcResult>;
}
