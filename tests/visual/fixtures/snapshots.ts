/**
 * Deterministic `Snapshot` fixtures for the visual suite.
 *
 * Everything here is invented: a fictional project ("harbor-notes"), a fictional account folder
 * and fixed ids and times. Nothing is copied from a real conversation, path, prompt or login.
 * The builders return plain data typed as DeskPet's own `Snapshot`, so `npm run typecheck` fails
 * when the snapshot shape changes and a fixture no longer matches it.
 */
import type {
  ChatMessage,
  ConversationContext,
  HistoryItem,
  MessageStep,
  PendingApproval,
  SessionRecord,
} from "../../../src/renderer/types";
import { DEFAULT_SETTINGS } from "../../../src/app/settings.mjs";
import { LiveStatus, type FixtureSnapshot } from "./live-rows";

/** The clock every test page shows: Thursday 12 March 2026, 15:00 UTC. */
export const FIXED_NOW = Date.UTC(2026, 2, 12, 15, 0, 0);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A fixed, well-formed version 4 UUID: the same input always gives the same id. */
function uuid(group: number, index: number): string {
  return `${group.toString(16).padStart(8, "0")}-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

export const conversationId = (index: number) => uuid(0xc0de0000, index);
export const messageId = (index: number) => uuid(0x5eed0000, index);
export const sessionId = (index: number) => uuid(0x5e550000, index);
const requestId = (index: number) => uuid(0xa5c00000, index);

export const GENERAL: ConversationContext = { kind: "general", label: "General chat" };
export const PROJECT: ConversationContext = { kind: "project", label: "harbor-notes" };
export const PROJECT_DIRECTORY = "C:\\Users\\sample\\code\\harbor-notes";

export function userMessage(index: number, content: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: messageId(index), role: "user", createdAt: FIXED_NOW - 20 * MINUTE + index * MINUTE, content, status: "complete", ...overrides };
}

export function assistantMessage(index: number, content: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: messageId(index), role: "assistant", createdAt: FIXED_NOW - 20 * MINUTE + index * MINUTE, content, status: "complete", ...overrides };
}

export function step(index: number, title: string, kind: string, status: MessageStep["status"] = "completed"): MessageStep {
  return { id: `tool-${index}`, title, kind, status };
}

function liveSession(cwd: string): SessionRecord {
  return { deskpetSessionId: sessionId(1), providerSessionId: sessionId(2), cwd, active: true };
}

/**
 * An idle DeskPet with nothing started: the state a fresh panel opens in. Login is not checked
 * until a first message, exactly as in the app.
 */
export function snapshot(overrides: Partial<FixtureSnapshot> = {}): FixtureSnapshot {
  const id = overrides.conversation?.id ?? conversationId(1);
  return {
    cli: { available: true, detail: "Cursor CLI is available (2026.03.04)." },
    auth: { checked: false, authenticated: false, method: null, reasonCode: null, reason: null },
    projectDirectory: null,
    context: GENERAL,
    setup: null,
    sessions: [],
    activeSessionId: null,
    phase: "idle",
    pet: "idle",
    messages: [],
    activity: null,
    speechPreview: null,
    settings: { ...DEFAULT_SETTINGS, notice: null },
    firstRun: { helpDismissed: true },
    tools: [],
    permissions: [],
    approvals: [],
    needsYou: { count: 0, desktop: false },
    queued: 0,
    queueNote: null,
    error: null,
    errorKind: null,
    panelOpen: true,
    quickBubbleOpen: false,
    petPosition: { x: 1660, y: 880 },
    conversation: { id, title: null, status: null, live: false, saved: false, unreadMessageIds: [] },
    viewing: null,
    selectedConversationId: null,
    history: { loaded: true, items: [] },
    unread: { total: 0, conversations: [] },
    storageNotice: null,
    focusedConversationId: id,
    capacity: { used: 0, limit: 2 }, capacityRefused: false,
    live: [],
    ...overrides,
  };
}

/** A project conversation with an open Cursor session, on top of `snapshot()`. */
function projectConversation(title: string, messages: ChatMessage[], overrides: Partial<FixtureSnapshot> = {}): FixtureSnapshot {
  const id = conversationId(1);
  const session = liveSession(PROJECT_DIRECTORY);
  return snapshot({
    auth: { checked: true, authenticated: true, method: null, reasonCode: null, reason: null },
    projectDirectory: PROJECT_DIRECTORY,
    context: PROJECT,
    sessions: [session],
    activeSessionId: session.deskpetSessionId,
    messages,
    conversation: { id, title, status: "active", live: true, saved: true, unreadMessageIds: [] },
    capacity: { used: 1, limit: 2 },
    live: [{ conversationId: id, title, context: PROJECT, status: LiveStatus.READY, focused: true, unread: 0, queued: 0, since: FIXED_NOW - 20 * MINUTE }],
    ...overrides,
  });
}

/** Scenario A: an empty conversation, nothing started. */
export function emptyPanel(): FixtureSnapshot {
  return snapshot();
}

/** Scenario A, first run: the optional welcome card is still showing. */
export function firstRunPanel(): FixtureSnapshot {
  return snapshot({ firstRun: { helpDismissed: false } });
}

const CACHE_REPLY = [
  "The tide table is rebuilt on every cold start. `loadTides()` reads the whole year from disk, then sorts it again, before the first screen can draw.",
  "",
  "Three things stand out:",
  "",
  "- `TideCache` never writes its sorted result back, so the sort runs each morning.",
  "- The TTL is **24 hours** but is checked against local midnight, not the fetch time.",
  "- Station ids are compared as strings, so `\"0042\"` and `\"42\"` miss each other.",
  "",
  "```ts cache.ts",
  "export async function loadTides(stationId: string): Promise<TideTable> {",
  "  const cached = await readCache(stationId);",
  "  if (cached && Date.now() - cached.fetchedAt < TIDE_TTL_MS) return cached.table;",
  "  return refreshTides(stationId, { reason: \"expired\", keepPreviousTableUntilTheNewOneIsSorted: true });",
  "}",
  "```",
].join("\n");

const PLAN_REPLY = [
  "### Plan",
  "",
  "1. Store the sorted table next to the raw file, keyed by station and year.",
  "2. Compare the TTL with `fetchedAt`, so a table fetched at 23:50 is still fresh at 00:10.",
  "3. Normalise station ids once, where they enter `TideCache`.",
  "",
  "| Step | File | Risk |",
  "| --- | --- | --- |",
  "| Sorted cache | `src/tides/cache.ts` | Low |",
  "| TTL check | `src/tides/ttl.ts` | Low |",
  "| Station ids | `src/tides/stations.ts` | Medium |",
  "",
  "> Nothing is written until you ask. I only read `src/tides` so far.",
  "",
  "The first load should drop from roughly two seconds to well under half a second on the sample data, because the sort is the slow part and it would then happen once per fetch instead of once per start.",
].join("\n");

const LONG_QUESTION = "That matches what I see. Before changing anything, can you write down a short plan? "
  + "The station list comes from https://example.test/harbor/api/v2/stations/north-quay/tide-tables/2026/annual-predictions.json?format=compact&datum=chart "
  + "and I do not want the cache key to depend on that whole address.";

const CONVERSATION_MESSAGES: ChatMessage[] = [
  userMessage(1, "Can you look at how the tide table is cached? The first load feels slow every morning."),
  assistantMessage(2, CACHE_REPLY, {
    steps: [
      step(1, "Read src/tides/cache.ts", "read"),
      step(2, "Read src/tides/ttl.ts", "read"),
      step(3, "Search \"fetchedAt\" in src/tides", "search"),
    ],
  }),
  userMessage(3, LONG_QUESTION),
  assistantMessage(4, PLAN_REPLY),
];

/** Scenario B: several finished messages, with rich text, a wide code block, a table and tool steps. */
export function conversation(): FixtureSnapshot {
  return projectConversation("Tide table cache feels slow", CONVERSATION_MESSAGES, { phase: "completed", pet: "completed" });
}

/** Scenario B, working: a long reply still streaming, tool steps running, and a queued follow-up. */
export function workingConversation(): FixtureSnapshot {
  const streaming = assistantMessage(6, [
    "I am adding the sorted cache now. The write goes through a temporary file and a rename, so a crash half way cannot leave a broken table behind.",
    "",
    "Next I will run the existing tide tests to check that the stored table and a freshly sorted one are identical for every station in the fixtures.",
  ].join("\n"), {
    status: "streaming",
    steps: [
      step(4, "Read src/tides/cache.test.ts", "read"),
      step(5, "Edit src/tides/cache.ts · DeskPet only asks about commands", "edit", "denied"),
      step(6, "Search \"sortTable\" in src", "search"),
      step(7, "Read src/tides/stations.ts", "read", "in_progress"),
    ],
  });
  const messages = [
    ...CONVERSATION_MESSAGES,
    userMessage(5, "Go ahead with step one, and keep the old table until the new one is ready."),
    streaming,
    userMessage(7, "After that, add a test for the station id case.", { status: "queued" }),
  ];
  const base = projectConversation("Tide table cache feels slow", messages);
  return {
    ...base,
    phase: "working",
    pet: "working",
    activity: "Reading files",
    queued: 1,
    queueNote: "Waiting to send. Mid-turn steering is not available.",
    tools: [
      { id: "tool-4", title: "Read src/tides/cache.test.ts", kind: "read", status: "completed" },
      { id: "tool-6", title: "Search \"sortTable\" in src", kind: "search", status: "completed" },
      { id: "tool-7", title: "Read src/tides/stations.ts", kind: "read", status: "in_progress" },
    ],
    live: base.live.map((row) => ({ ...row, status: LiveStatus.WORKING, queued: 1 })),
  };
}

const LONG_COMMAND = "npm run test -- --runInBand --reporter=verbose src/tides/cache.test.ts src/tides/ttl.test.ts src/tides/stations.test.ts"
  + " && node scripts/report-coverage.mjs --input coverage/coverage-final.json --output reports/tide-cache-coverage.html --label \"tide\u00a0cache\" --threshold 85";

/** Scenario C: Cursor asked to run a long command and waits for Allow once or Deny. */
export function pendingApproval(): FixtureSnapshot {
  const asking = assistantMessage(6, "The sorted cache is in place. I would like to run the tide tests to confirm nothing else changed.", {
    status: "streaming",
    steps: [
      step(4, "Read src/tides/cache.test.ts", "read"),
      step(5, "Read package.json", "read"),
    ],
  });
  const messages = [
    userMessage(1, "Can you look at how the tide table is cached? The first load feels slow every morning."),
    assistantMessage(2, "The table is sorted again on every cold start. I can store the sorted result so that only happens once per fetch."),
    userMessage(5, "Go ahead, and run the tests when you are done."),
    asking,
  ];
  const approval: PendingApproval = {
    requestId: requestId(1),
    conversationId: conversationId(1),
    messageId: asking.id,
    command: LONG_COMMAND,
    details: [
      ["description", "Run the tide cache tests and write a coverage report"],
      ["timeout", "120000"],
    ],
    fingerprint: "3f1c9a7e5b2d4f60819a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70",
    createdAt: FIXED_NOW - 30_000,
    expiresAt: FIXED_NOW + 9 * MINUTE + 30_000,
  };
  const base = projectConversation("Tide table cache feels slow", messages);
  return {
    ...base,
    phase: "working",
    pet: "waiting",
    activity: "Waiting for permission",
    approvals: [approval],
    needsYou: { count: 1, desktop: false },
    live: base.live.map((row) => ({ ...row, status: LiveStatus.NEEDS_YOU })),
  };
}

export function historyItem(index: number, title: string, age: number, overrides: Partial<HistoryItem> = {}): HistoryItem {
  return {
    id: conversationId(index),
    title,
    context: GENERAL,
    createdAt: FIXED_NOW - age - HOUR,
    updatedAt: FIXED_NOW - age,
    status: "ended",
    messageCount: 6,
    current: false,
    live: false,
    unread: 0,
    ...overrides,
  };
}

const HISTORY_ITEMS: HistoryItem[] = [
  historyItem(1, "Tide table cache feels slow", 2 * MINUTE, { context: PROJECT, status: "active", messageCount: 4, current: true, live: true }),
  historyItem(2, "Draft the release notes for the spring ferry timetable, including the two cancelled Sunday sailings", 47 * MINUTE, {
    context: { kind: "project", label: "ferry-timetable-generator-and-print-layouts" },
    messageCount: 18,
    unread: 1,
  }),
  historyItem(3, "Why does the lighthouse log rotate at noon?", 3 * HOUR, { messageCount: 9 }),
  historyItem(4, "Rename the mooring fields without breaking the import", 26 * HOUR, { context: PROJECT, status: "interrupted", messageCount: 12 }),
  historyItem(5, "Regex for berth numbers like B-12a", 3 * DAY, { messageCount: 3 }),
  historyItem(6, "Compare two ways to store sounding depths", 5 * DAY, { context: { kind: "project", label: "depth-survey" }, messageCount: 27, unread: 2 }),
  historyItem(7, "Explain the harbour master's cron expression", 20 * DAY, { messageCount: 5 }),
  historyItem(8, "Checklist for the winter haul-out", 96 * DAY, { messageCount: 14 }),
];

/** Scenario D: a History list with long titles, every badge, unread replies and old dates. */
export function populatedHistory(): FixtureSnapshot {
  return {
    ...conversation(),
    history: { loaded: true, items: HISTORY_ITEMS },
    unread: {
      total: 3,
      conversations: [
        { id: conversationId(2), title: HISTORY_ITEMS[1].title, count: 1, current: false },
        { id: conversationId(6), title: HISTORY_ITEMS[5].title, count: 2, current: false },
      ],
    },
  };
}

/** Scenario D: Settings with every diagnostics section filled in, long values included. */
export function settingsDiagnostics(): FixtureSnapshot {
  return {
    ...conversation(),
    projectDirectory: "C:\\Users\\sample\\code\\clients\\north-quay-harbour-authority\\harbor-notes",
    tools: [
      { id: "tool-1", title: "Read src/tides/cache.ts", kind: "read", status: "completed" },
      { id: "tool-2", title: "Read src/tides/ttl.ts", kind: "read", status: "completed" },
      { id: "tool-3", title: "Search \"fetchedAt\" in src/tides", kind: "search", status: "completed" },
      { id: "tool-8", title: "npm run test -- --runInBand src/tides/cache.test.ts", kind: "execute", status: "completed" },
    ],
    permissions: [
      {
        title: "npm run test -- --runInBand src/tides/cache.test.ts",
        kind: "execute",
        decision: "allow-once",
        explanation: "You allowed this command once. DeskPet sent Cursor's one-time option; a new request asks again. The selected folder is not a confinement boundary.",
      },
      {
        title: "Edit src/tides/cache.ts",
        kind: "edit",
        decision: "reject",
        explanation: "DeskPet rejected this without asking: DeskPet only asks about commands. Only commands Cursor describes exactly can be allowed once. Some agent reads and searches still run without asking, so the selected folder is not a confinement boundary.",
      },
    ],
  };
}

/** Where the pet sits on the synthetic display in the Quick Bubble scenarios. */
export const QUICK = { panelOpen: false, quickBubbleOpen: true } as const;

/** Scenario E: the Quick Bubble with a short finished exchange and a reply waiting elsewhere. */
export function quickBubbleChat(): FixtureSnapshot {
  const base = conversation();
  return {
    ...base,
    ...QUICK,
    phase: "idle",
    pet: "idle",
    messages: [
      userMessage(1, "What is the keyboard shortcut to open History in the panel?"),
      assistantMessage(2, "Press Ctrl+K while the panel is focused. From any other app, Ctrl+Alt+Shift+H brings me forward and opens History."),
    ],
    unread: { total: 1, conversations: [{ id: conversationId(2), title: HISTORY_ITEMS[1].title, count: 1, current: false }] },
  };
}

/** Scenario E, working: a long streaming reply that scrolls, with Stop and a running step. */
export function quickBubbleWorking(): FixtureSnapshot {
  const base = conversation();
  return {
    ...base,
    ...QUICK,
    phase: "working",
    pet: "working",
    activity: "Reading files",
    messages: [
      userMessage(1, "Summarise what changed in the tide cache this week, with anything I should double-check before the release on Friday."),
      assistantMessage(2, [
        "Three changes landed in the tide cache this week.",
        "",
        "First, the sorted table is now stored beside the raw file, so the morning start no longer sorts a year of predictions. Second, the TTL is measured from the fetch time instead of local midnight, which fixes the stale table people saw just after twelve. Third, station ids are normalised once on the way in.",
        "",
        "Before Friday, check that an old cache folder from last week is still read correctly, because the stored format gained a version field and",
      ].join("\n"), { status: "streaming", steps: [step(1, "Read src/tides/cache.ts", "read", "in_progress")] }),
    ],
    live: base.live.map((row) => ({ ...row, status: LiveStatus.WORKING })),
  };
}
