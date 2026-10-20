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
  status: "in_progress" | "completed" | "denied" | "error" | "updated" | "cancelled";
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
}

/** A saved conversation shown read-only. It has no Cursor session. */
export interface ViewedConversation {
  id: string;
  title: string;
  context: ConversationContext;
  createdAt: number;
  updatedAt: number;
  status: ConversationStatus;
  readOnly: true;
  note: string;
  messages: ChatMessage[];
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
  queued: number;
  queueNote: string | null;
  error: string | null;
  /** `status` errors are about Cursor CLI or login; Check Cursor can clear them. */
  errorKind: "status" | "run" | null;
  panelOpen: boolean;
  /** Screen position of the cat's frame. The window is laid out around it. */
  petPosition: { x: number; y: number } | null;
  conversation: {
    id: string;
    title: string | null;
    status: ConversationStatus | null;
    live: boolean;
    saved: boolean;
  };
  viewing: ViewedConversation | null;
  selectedConversationId: string | null;
  history: { loaded: boolean; items: HistoryItem[] };
  /** A short, non-blocking note about local history (for example a failed save). */
  storageNotice: string | null;
}

/** Main-process-only layout of the panel's 14x24 decorative tail. */
export interface PanelTailLayout {
  edge: "left" | "right";
  top: number;
}

/** Sent by the main process when the speech bubble placement changes. */
export interface PetLayout {
  bubble: { placement: "above" | "below"; offsetX: number } | null;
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
  openPanel(): Promise<IpcResult>;
  movePet(position: { x: number; y: number }): Promise<IpcResult>;
  setPassthrough(passthrough: boolean): void;
}

export interface PanelBridge {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  /** Open existing local History after the global History shortcut summons the panel. */
  onOpenHistory(callback: () => void): () => void;
  onLayout(callback: (layout: PanelTailLayout) => void): () => void;
  refreshStatus(): Promise<IpcResult>;
  pickDirectory(): Promise<IpcResult>;
  useGeneralChat(): Promise<IpcResult>;
  switchProjectContext(): Promise<IpcResult>;
  switchGeneralContext(): Promise<IpcResult>;
  newConversation(): Promise<IpcResult>;
  listConversations(): Promise<IpcResult>;
  selectConversation(id: string | null): Promise<IpcResult>;
  renameConversation(id: string, title: string): Promise<IpcResult>;
  deleteConversation(id: string): Promise<IpcResult>;
  sendPrompt(payload: { text: string }): Promise<IpcResult>;
  cancel(): Promise<IpcResult>;
  removeQueued(id: string): Promise<IpcResult>;
  closePanel(): Promise<IpcResult>;
  setDesktopPreviews(enabled: boolean): Promise<IpcResult>;
  /** Hide the optional welcome help. It cannot bring it back or change anything else. */
  dismissFirstRunHelp(): Promise<IpcResult>;
  /** Open Cursor's CLI install guide in the browser. The address is fixed in the main process. */
  openInstallGuide(): Promise<IpcResult>;
  quit(): Promise<IpcResult>;
}
