export type PetAnimation = "idle" | "working" | "waiting" | "completed" | "error";
export type PanelPhase = "idle" | "working" | "completed" | "cancelled" | "disconnected" | "error" | "stalled";

export interface SessionRecord {
  deskpetSessionId: string;
  providerSessionId: string;
  cwd: string;
  active: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  createdAt: number;
  content: string;
  /** `pending` means the message is waiting for its conversation's Cursor session to start. */
  status: "pending" | "streaming" | "complete" | "cancelled" | "error";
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
  refreshStatus(): Promise<IpcResult>;
  pickDirectory(): Promise<IpcResult>;
  useGeneralChat(): Promise<IpcResult>;
  newConversation(): Promise<IpcResult>;
  sendPrompt(payload: { text: string }): Promise<IpcResult>;
  cancel(): Promise<IpcResult>;
  closePanel(): Promise<IpcResult>;
  setDesktopPreviews(enabled: boolean): Promise<IpcResult>;
  quit(): Promise<IpcResult>;
}
