import type { FacingValue } from "../pet/catalog.mjs";
import type { LiveStatusValue } from "../app/live-status.mjs";
import type { Settings, SettingsNotice } from "../app/settings.mjs";
import type { ShortcutView } from "../desktop/shortcut-registry.mjs";
import type { ShortcutChange } from "../desktop/accelerator.mjs";

/** The preferences in the snapshot, and why a change may apply only until DeskPet closes. */
export interface SettingsState extends Omit<Settings, "shortcuts"> {
  notice: typeof SettingsNotice[keyof typeof SettingsNotice] | null;
}
/** A change the panel asks main to apply and save. */
export type SettingsPatch = Partial<Omit<Settings, "shortcuts">>;

/** Each global shortcut as it really is, and why the last change was refused. */
export interface ShortcutsState {
  items: ShortcutView[];
  /** Main holds the shortcuts off for the recorder. False again once they are back on. */
  recording: boolean;
  notice: { action: string; problem: string } | null;
}
/** One key press from the recorder, as physical key and modifiers. Main builds the chord. */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}
/** A change to one shortcut: a recorded press, off, or back to the default. */
export interface ShortcutRequest {
  action: ShortcutView["action"];
  change: typeof ShortcutChange[keyof typeof ShortcutChange];
  press?: KeyPress;
}

export type PetAnimation =
  | "idle" | "attentive" | "history" | "walking" | "running" | "connecting" | "folder" | "working" | "waiting" | "completed" | "stalled" | "disconnected"
  | "error";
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
 * A command request waiting for the person. `command` is exactly what Cursor sent,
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
  /** Finished replies in this conversation not seen yet. */
  unread: number;
}

/** Continue-in-Cursor eligibility for a saved conversation. */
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
  /** Replies in this saved conversation not seen yet. */
  unreadMessageIds: string[];
}

/** One conversation with finished replies not seen yet. */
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

/** A live conversation other than a full transcript (`docs/design.md`, "Focus and the snapshot"). No prompts or tool input. */
export interface LiveConversation {
  conversationId: string;
  title: string;
  context: ConversationContext;
  /** One of `LiveStatus`'s values, the names the main process publishes. */
  status: LiveStatusValue;
  focused: boolean;
  unread: number;
  queued: number;
  since: number;
}

export interface Snapshot {
  checkingCursor?: boolean;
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
  /** Which way he walks while `pet` is walking or running; the walk frames face right. */
  petFacing?: FacingValue | null;
  messages: ChatMessage[];
  activity: string | null;
  speechPreview: SpeechPreview | null;
  /** The person's preferences, and why a change may apply only until DeskPet closes. */
  settings: SettingsState;
  shortcuts: ShortcutsState;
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
    /** Finished replies of the active conversation not seen yet. */
    unreadMessageIds: string[];
  };
  viewing: ViewedConversation | null;
  selectedConversationId: string | null;
  history: { loaded: boolean; items: HistoryItem[] };
  /**
   * Unread replies across every conversation, newest conversation first. Independent
   * of desktop previews: an expired or disabled preview never clears it.
   */
  unread: { total: number; conversations: UnreadConversation[] };
  /** A short, non-blocking note about local history (for example a failed save). */
  storageNotice: string | null;
  /** The conversation the composer talks to. */
  focusedConversationId: string;
  /** Live Cursor sessions in use, and the session limit. */
  capacity: { used: number; limit: number };
  /**
   * The conversation on screen is one whose start was refused because every session slot is taken,
   * and they still all are: the panel's at-capacity note. False for a saved view.
   */
  capacityRefused: boolean;
  /** Metadata for conversations that have a runtime. Not their transcripts. */
  live: LiveConversation[];
}

/** Main-process-only layout of the panel's 14x24 decorative tail. */
export interface PanelTailLayout {
  edge: "left" | "right";
  top: number;
}

/** How the panel draws its shell: floating with a tail on Dinosaurio, or docked to a screen edge. */
export interface PanelShellLayout {
  tail: PanelTailLayout | null;
  docked: "left" | "right" | null;
}

/** Sent by the main process when the speech bubble placement changes. */
export interface PetLayout {
  /** Where a desktop bubble sits: placed like the Quick Bubble, without its height limit. */
  bubble: BubblePlace | null;
  /** Where the Quick Bubble sits in the pet window, from the main process. */
  quick: QuickLayout | null;
}

/** Where a bubble with a pointer sits beside Dinosaurio's body (the Quick Bubble and the desktop bubbles). */
export interface BubblePlace {
  placement: "above" | "below";
  /** Bubble center relative to the window center, in DIP. */
  offsetX: number;
  /** Pointer tip, from the bubble's left edge. */
  pointerX: number;
  /** Distance from the cat frame's edge nearest the bubble to the bubble's edge. */
  inset: number;
}

export interface QuickLayout extends BubblePlace {
  /** The tallest the bubble may be here without leaving the work area. */
  maxHeight: number;
}

/** The preload bridges and their results live in `bridge.ts`; they are re-exported here. */
export type { IpcResult, PanelBridge, PetBridge } from "./bridge";
export type { LiveStatusValue };
