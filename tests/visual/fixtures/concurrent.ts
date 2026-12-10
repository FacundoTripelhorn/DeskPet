/**
 * Deterministic fixtures for two live conversations at once, on top of `snapshots.ts`. Everything
 * here is invented, like the rest of the fixtures.
 */
import { DIAGNOSTIC } from "../../../src/app/conversation-runtime.mjs";
import { SAVED_READ_ONLY } from "../../../src/app/controller-messages.mjs";
import { capacityMessage } from "../../../src/app/session-limits.mjs";
import type { ChatMessage, ConversationContext, ConversationResume, SessionRecord } from "../../../src/renderer/types";
import { LiveStatus, type FixtureLiveRow, type FixtureSnapshot, type LiveStatusValue } from "./live-rows";
import {
  FIXED_NOW,
  PROJECT,
  QUICK,
  assistantMessage,
  conversationId,
  historyItem,
  sessionId,
  snapshot,
  step,
  userMessage,
  workingConversation,
} from "./snapshots";

const MINUTE = 60_000;

/*
 * Two concurrent project conversations. A is the tide cache work above, still
 * streaming; B is a second, fictional project with its own transcript. Each fixture is what main
 * would publish with that conversation focused: full content for it, a summary row for the other.
 */

export const SECOND_PROJECT: ConversationContext = { kind: "project", label: "ferry-timetable" };
const SECOND_DIRECTORY = "C:\\Users\\sample\\code\\ferry-timetable";
export const CONVERSATION_A = conversationId(1);
export const CONVERSATION_B = conversationId(2);
export const SESSION_A = sessionId(1);
export const SESSION_B = sessionId(11);
const TITLE_A = "Tide table cache feels slow";
export const TITLE_B = "Draft the spring ferry release notes";

const B_MESSAGES: ChatMessage[] = [
  userMessage(21, "Draft release notes for the spring ferry timetable. Mention the two cancelled Sunday sailings."),
  assistantMessage(22, "Here is a first draft. The **Sunday 07:40** and **Sunday 19:15** sailings are cancelled from 6 April; every other departure keeps its time.", {
    steps: [step(21, "Read timetables/spring-2026.csv", "read")],
  }),
];

function liveRowFor(which: "a" | "b", status: LiveStatusValue, focused: boolean, extra: { unread?: number; queued?: number } = {}): FixtureLiveRow {
  return {
    conversationId: which === "a" ? CONVERSATION_A : CONVERSATION_B,
    title: which === "a" ? TITLE_A : TITLE_B,
    context: which === "a" ? PROJECT : SECOND_PROJECT,
    status,
    focused,
    unread: extra.unread ?? 0,
    queued: extra.queued ?? 0,
    since: FIXED_NOW - (which === "a" ? 20 : 12) * MINUTE,
  };
}

/** A is on screen and working; B runs in the background with the given status. */
export function activeA(options: { bStatus?: LiveStatusValue; extraA?: string } = {}): FixtureSnapshot {
  const base = workingConversation();
  const bStatus = options.bStatus ?? LiveStatus.COMPLETED;
  const messages = options.extraA
    ? base.messages.map((message) => (message.status === "streaming" ? { ...message, content: `${message.content}\n\n${options.extraA}` } : message))
    : base.messages;
  return {
    ...base,
    messages,
    capacity: { used: 2, limit: 2 },
    live: [liveRowFor("a", LiveStatus.WORKING, true, { queued: 1 }), liveRowFor("b", bStatus, false, { unread: bStatus === LiveStatus.COMPLETED ? 1 : 0 })],
    needsYou: { count: bStatus === LiveStatus.NEEDS_YOU ? 1 : 0, desktop: false },
    unread: bStatus === LiveStatus.COMPLETED
      ? { total: 1, conversations: [{ id: CONVERSATION_B, title: TITLE_B, count: 1, current: false }] }
      : { total: 0, conversations: [] },
  };
}

/** B is on screen (its own messages, idle); A keeps working in the background. */
export function activeB(): FixtureSnapshot {
  const session: SessionRecord = { deskpetSessionId: SESSION_B, providerSessionId: sessionId(12), cwd: SECOND_DIRECTORY, active: true };
  return snapshot({
    auth: { checked: true, authenticated: true, method: null, reasonCode: null, reason: null },
    projectDirectory: SECOND_DIRECTORY,
    context: SECOND_PROJECT,
    sessions: [session],
    activeSessionId: session.deskpetSessionId,
    phase: "completed",
    pet: "working",
    messages: B_MESSAGES,
    conversation: { id: CONVERSATION_B, title: TITLE_B, status: "active", live: true, saved: true, unreadMessageIds: [] },
    focusedConversationId: CONVERSATION_B,
    capacity: { used: 2, limit: 2 },
    live: [liveRowFor("a", LiveStatus.WORKING, false, { queued: 1 }), liveRowFor("b", LiveStatus.READY, true)],
  });
}

/** `activeA` with History holding both live conversations and an older saved one. */
export function activeAWithHistory(): FixtureSnapshot {
  return {
    ...activeA(),
    history: {
      loaded: true,
      items: [
        historyItem(1, TITLE_A, 2 * MINUTE, { context: PROJECT, status: "active", messageCount: 4, current: true, live: true }),
        historyItem(2, TITLE_B, 12 * MINUTE, { context: SECOND_PROJECT, status: "active", messageCount: 2, live: true, unread: 1 }),
        historyItem(3, "Why does the lighthouse log rotate at noon?", 180 * MINUTE, { messageCount: 9 }),
      ],
    },
  };
}

/** An empty draft on screen while A works behind it: one of two slots in use. */
export function draftWhileAWorks(): FixtureSnapshot {
  const id = conversationId(3);
  return snapshot({
    auth: { checked: true, authenticated: true, method: null, reasonCode: null, reason: null },
    conversation: { id, title: null, status: null, live: false, saved: false, unreadMessageIds: [] },
    focusedConversationId: id,
    pet: "working",
    capacity: { used: 1, limit: 2 },
    live: [liveRowFor("a", LiveStatus.WORKING, false, { queued: 1 })],
  });
}

/** The same snapshot with the panel closed and the Quick Bubble open, as the pet window sees it. */
export function withQuickBubble(base: FixtureSnapshot): FixtureSnapshot {
  return { ...base, ...QUICK };
}

/**
 * B waits for an answer while A is focused. `approvals` carries only A's (none);
 * `needsYou` counts B's. With the panel and the Quick Bubble closed, the desktop bubble shows.
 */
export function backgroundRequestClosedPet(): FixtureSnapshot {
  return { ...activeA({ bStatus: LiveStatus.NEEDS_YOU }), panelOpen: false, quickBubbleOpen: false, needsYou: { count: 1, desktop: true } };
}

/**
 * A draft on screen was refused a start because A and B hold both slots. Main kept the draft
 * (it never started, so it is not in `live`) and flags the refusal for the note under the header.
 */
export function capacityRefusedDraft(): FixtureSnapshot {
  const id = conversationId(3);
  return snapshot({
    auth: { checked: true, authenticated: true, method: null, reasonCode: null, reason: null },
    conversation: { id, title: null, status: null, live: false, saved: false, unreadMessageIds: [] },
    focusedConversationId: id,
    pet: "working",
    error: capacityMessage(2),
    errorKind: "run",
    capacity: { used: 2, limit: 2 },
    capacityRefused: true,
    live: [liveRowFor("a", LiveStatus.WORKING, false, { queued: 1 }), liveRowFor("b", LiveStatus.READY, false)],
  });
}

export const CONVERSATION_C = conversationId(4);
export const TITLE_C = "Sketch the harbour tide alerts";
const THIRD_PROJECT: ConversationContext = { kind: "project", label: "harbour-alerts" };

/** A conversation in a third folder with the given status; not focused unless asked. */
function thirdRow(status: LiveStatusValue, focused = false): FixtureLiveRow {
  return { conversationId: CONVERSATION_C, title: TITLE_C, context: THIRD_PROJECT, status, focused, unread: 0, queued: 0, since: FIXED_NOW - 5 * MINUTE };
}

/** A works on screen while B's turn failed and C's process exited: two problems behind it. */
export function severalNeedAttention(): FixtureSnapshot {
  const base = activeA({ bStatus: LiveStatus.FAILED });
  return { ...base, live: [...base.live, thirdRow(LiveStatus.DISCONNECTED)] };
}

/**
 * C is on screen and could not start (its first `session/new` failed, so it holds nothing); A
 * keeps working behind it in the one slot in use.
 */
export function startFailedOnScreen(): FixtureSnapshot {
  return snapshot({
    auth: { checked: true, authenticated: true, method: null, reasonCode: null, reason: null },
    projectDirectory: "C:\\Users\\sample\\code\\harbour-alerts",
    context: THIRD_PROJECT,
    conversation: { id: CONVERSATION_C, title: TITLE_C, status: null, live: false, saved: false, unreadMessageIds: [] },
    focusedConversationId: CONVERSATION_C,
    pet: "working",
    error: DIAGNOSTIC.sessionStart,
    errorKind: "run",
    capacity: { used: 1, limit: 2 },
    live: [liveRowFor("a", LiveStatus.WORKING, false, { queued: 1 }), thirdRow(LiveStatus.START_FAILED, true)],
  });
}

export const SAVED_ID = conversationId(5);
export const SAVED_TITLE = "Count the lighthouse log rotations";
/** What main publishes for a saved conversation that Continue in Cursor can restore. */
export const RESTORABLE: ConversationResume = { available: true, state: "idle", reason: null, note: SAVED_READ_ONLY };

/**
 * A saved conversation from a third folder, read-only on screen, while A works behind it. With
 * `limit` 2 A holds one of two slots; with 1 it holds the only one. `resume` is what main says
 * about restoring it.
 */
export function savedWhileAWorks(resume: ConversationResume = RESTORABLE, limit = 2): FixtureSnapshot {
  const base = workingConversation();
  return {
    ...base,
    capacity: { used: 1, limit },
    viewing: {
      id: SAVED_ID,
      title: SAVED_TITLE,
      context: THIRD_PROJECT,
      createdAt: FIXED_NOW - 30 * MINUTE,
      updatedAt: FIXED_NOW - 25 * MINUTE,
      status: "ended",
      readOnly: true,
      note: resume.note,
      resume,
      messages: [
        userMessage(31, "How often does the lighthouse log rotate?"),
        assistantMessage(32, "Once a day, at noon UTC, and it keeps the last seven files."),
      ],
      unreadMessageIds: [],
    },
    selectedConversationId: SAVED_ID,
  };
}
