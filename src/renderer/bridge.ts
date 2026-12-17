import type { PanelShellLayout, PetLayout, SettingsPatch, ShortcutRequest, Snapshot } from "./types";
import type { OpenableView } from "./panel-view.mjs";

/**
 * The fixed IPC surface each window's sandboxed preload exposes (`src/preload/`), and what its
 * calls return. Pages name conversations by DeskPet id only; never a path, command or process.
 */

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
   * The open bubble shows these whole replies. Main marks them read only if the pet
   * window is focused and the bubble shows that conversation.
   */
  markSeen(payload: { conversationId: string; messageIds: string[] }): Promise<IpcResult>;
  /** Open the panel on the newest conversation with an unread reply. It reads nothing. */
  openUnread(): Promise<IpcResult>;
  /** Open the panel on a waiting command request. The pet window cannot answer it. */
  reviewRequest(): Promise<IpcResult>;
  /** Open the panel's chat on the focused conversation's problem. It reconnects nothing. */
  openProblem(): Promise<IpcResult>;
  movePet(position: { x: number; y: number }): Promise<IpcResult>;
  setPassthrough(passthrough: boolean): void;
}

export interface PanelBridge {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  /** Open History (global History shortcut) or Settings (the tray) after main shows the panel. */
  onOpenView(callback: (view: OpenableView) => void): () => void;
  /** The Quick Bubble shortcut kept the panel open because its composer holds unsent text. */
  onKeepDraft(callback: () => void): () => void;
  /** "Review" asked the panel to show a waiting command card: close overlays. */
  onShowRequest(callback: () => void): () => void;
  /** Report whether the composer holds unsent text. Only the boolean leaves the panel. */
  setDraftPresent(present: boolean): void;
  onLayout(callback: (layout: PanelShellLayout) => void): () => void;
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
   * Dismiss the Couldn't start conversation the panel shows, without retrying it. Main accepts it
   * only for the shown conversation; it ends and cancels nothing.
   */
  dismissFailedStart(payload: { conversationId: string }): Promise<IpcResult>;
  /**
   * End the shown conversation's runtime, after the panel's End session confirmation.
   * `sessionId` is DeskPet's runtime instance id from the snapshot.
   */
  endSession(payload: { conversationId: string; sessionId: string; stopRunning: boolean }): Promise<IpcResult>;
  /** Which approval cards are on screen. Ids only; main stamps the time. */
  reportApprovalsPresented(payload: { conversationId: string; requestIds: string[] }): void;
  closePanel(): Promise<IpcResult>;
  /** Dock the panel to the screen edge nearest Dinosaurio, or float it beside him again. */
  setDocked(docked: boolean): Promise<IpcResult>;
  /** Change one or more preferences. Main validates each and applies it to every window. */
  updateSettings(patch: SettingsPatch): Promise<IpcResult>;
  /** Change, turn off or reset one global shortcut. Main checks and registers it. */
  changeShortcut(request: ShortcutRequest): Promise<IpcResult>;
  /** Hold the global shortcuts off while recording, so the chord reaches the panel. */
  setShortcutRecording(recording: boolean): Promise<IpcResult>;
  /**
   * The end of these replies is on screen. Main marks them read only if the panel is
   * visible and focused and shows that conversation.
   */
  markSeen(payload: { conversationId: string; messageIds: string[] }): Promise<IpcResult>;
  /**
   * Answer one waiting command request. Main allows it once only if the panel is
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
