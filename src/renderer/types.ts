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
  status: "streaming" | "complete" | "cancelled" | "error";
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
  panelOpen: boolean;
  petPosition: { x: number; y: number } | null;
}

export interface IpcResult {
  ok: boolean;
  snapshot?: Snapshot;
  error?: string;
}

export interface PetBridge {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  openPanel(): Promise<IpcResult>;
  movePet(position: { x: number; y: number }): Promise<IpcResult>;
  setPassthrough(passthrough: boolean): void;
}

export interface PanelBridge {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  refreshStatus(): Promise<IpcResult>;
  pickDirectory(): Promise<IpcResult>;
  createSession(): Promise<IpcResult>;
  sendPrompt(payload: { text: string }): Promise<IpcResult>;
  cancel(): Promise<IpcResult>;
  closePanel(): Promise<IpcResult>;
  setDesktopPreviews(enabled: boolean): Promise<IpcResult>;
  quit(): Promise<IpcResult>;
}
