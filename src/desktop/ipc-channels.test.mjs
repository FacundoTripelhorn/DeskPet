import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readRouteTable, withIpcLiterals } from "../../tests/support/ipc-routes.mjs";
import { IpcChannel } from "./ipc-channels.mjs";

const read = (/** @type {string} */ name) => readFileSync(new URL(name, import.meta.url), "utf8");

/**
 * @param {string} source
 * @returns {string} the code without its comments, so prose can neither satisfy nor trip a check
 */
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const main = code(read("../main/index.ts"));
const preloads = { panel: code(read("../preload/panel.ts")), pet: code(read("../preload/pet.ts")) };

/**
 * Test data: the channel strings the production app has always used, by direction. Naming them
 * must not change one of them.
 */
const PINNED = Object.freeze({
  invoke: [
    "deskpet:get-snapshot", "deskpet:refresh-status", "deskpet:pick-directory", "deskpet:use-general-chat",
    "deskpet:switch-project-context", "deskpet:switch-general-context", "deskpet:new-conversation",
    "deskpet:list-conversations", "deskpet:select-conversation", "deskpet:continue-conversation",
    "deskpet:rename-conversation", "deskpet:delete-conversation", "deskpet:send-prompt", "deskpet:cancel",
    "deskpet:remove-queued", "deskpet:dismiss-failed-start", "deskpet:end-session", "deskpet:close-panel", "deskpet:set-panel-docked",
    "deskpet:update-settings", "deskpet:change-shortcut", "deskpet:set-shortcut-recording", "deskpet:mark-seen", "deskpet:answer-permission", "deskpet:mark-read",
    "deskpet:mark-all-read", "deskpet:dismiss-first-run-help", "deskpet:open-install-guide", "deskpet:open-panel",
    "deskpet:pet-close-panel", "deskpet:set-quick-bubble", "deskpet:quick-send", "deskpet:quick-cancel",
    "deskpet:quick-mark-seen", "deskpet:open-unread", "deskpet:review-request", "deskpet:open-problem", "deskpet:move-pet", "deskpet:quit",
  ],
  oneWay: ["deskpet:set-passthrough", "deskpet:panel-draft", "deskpet:approval-presented"],
  toPages: [
    "deskpet:snapshot", "deskpet:pet-layout", "deskpet:panel-layout", "deskpet:focus-quick-composer",
    "deskpet:keep-panel-draft", "deskpet:show-request", "deskpet:open-view",
  ],
});

/**
 * Every channel a source names in calls of one kind, read after the shared names are resolved.
 * Fails unless each such call was read, so a call written another way cannot be skipped.
 * @param {string} source code that names channels only as `IpcChannel.X`
 * @param {string} call the call before its channel argument, as a regular expression
 * @returns {string[]} the channels, in source order
 */
function channelsOf(source, call) {
  const found = [...withIpcLiterals(source).matchAll(new RegExp(`${call}\\("(deskpet:[a-z-]+)"`, "g"))].map((match) => match[1]);
  assert.equal(found.length, [...source.matchAll(new RegExp(`${call}\\(`, "g"))].length, `every ${call} call was read`);
  return found;
}

/**
 * @param {string} channel
 * @returns {string[]} the `IpcChannel` keys whose value is this channel
 */
const keysOf = (channel) => Object.entries(IpcChannel).filter(([, value]) => value === channel).map(([key]) => key);

test("the shared channel names are frozen DeskPet channels, each defined once under its own name", () => {
  assert.ok(Object.isFrozen(IpcChannel));
  const names = Object.values(IpcChannel);
  for (const name of names) assert.match(name, /^deskpet:[a-z-]+$/);
  assert.equal(new Set(names).size, names.length);
  for (const [key, channel] of Object.entries(IpcChannel)) {
    assert.equal(key, channel.slice("deskpet:".length).toUpperCase().replaceAll("-", "_"), channel);
  }
});

test("the shared names keep exactly the channel strings the production app has always used", () => {
  const expected = [...PINNED.invoke, ...PINNED.oneWay, ...PINNED.toPages];
  assert.deepEqual([...Object.values(IpcChannel)].sort(), expected.sort());
});

test("the module is pure, so the sandboxed preloads can bundle it", () => {
  const source = code(read("./ipc-channels.mjs"));
  assert.doesNotMatch(source, /\bimport\b|\brequire\(|\bprocess\b|\belectron\b|\bnode:/i);
});

test("main and the preloads name every channel through IpcChannel, never as a literal", () => {
  for (const [file, source] of Object.entries({ main, ...preloads })) {
    assert.doesNotMatch(source, /["'`]deskpet:/, `${file} repeats no channel string`);
  }
  for (const preload of Object.values(preloads)) {
    assert.match(preload, /^import \{ IpcChannel \} from "\.\.\/desktop\/ipc-channels\.mjs";$/m);
  }
  assert.match(main, /^import \{ IpcChannel \} from "\.\.\/desktop\/ipc-channels\.mjs";$/m);
});

test("every channel main registers or sends has exactly one IpcChannel entry", () => {
  const invoke = [...readRouteTable(main).keys()];
  const oneWay = channelsOf(main, "ipcMain\\.on");
  const toPages = channelsOf(main, "webContents\\.send");
  assert.deepEqual(invoke.toSorted(), PINNED.invoke.toSorted(), "main answers the same channels");
  assert.deepEqual(oneWay.toSorted(), PINNED.oneWay.toSorted(), "main handles the same one-way channels");
  assert.deepEqual([...new Set(toPages)].sort(), PINNED.toPages.toSorted(), "main sends the same channels to pages");
  for (const channel of [...invoke, ...oneWay, ...toPages]) {
    assert.equal(keysOf(channel).length, 1, `${channel} has one IpcChannel entry`);
  }
  // No entry is left over: each name is a channel main registers or sends.
  assert.deepEqual(new Set([...invoke, ...oneWay, ...toPages]), new Set(Object.values(IpcChannel)));
});

test("each preload uses only channels main answers or sends, so no button can call a dead channel", () => {
  const invoke = new Set(readRouteTable(main).keys());
  const oneWay = new Set(channelsOf(main, "ipcMain\\.on"));
  const toPages = new Set(channelsOf(main, "webContents\\.send"));
  /** @type {Set<string>} */
  const used = new Set();
  for (const [page, source] of Object.entries(preloads)) {
    for (const channel of channelsOf(source, "ipcRenderer\\.invoke")) {
      assert.ok(invoke.has(channel), `${page} invokes ${channel}, which main routes`);
      used.add(channel);
    }
    for (const channel of channelsOf(source, "ipcRenderer\\.send")) {
      assert.ok(oneWay.has(channel), `${page} sends ${channel}, which main handles`);
      used.add(channel);
    }
    for (const channel of [...channelsOf(source, "ipcRenderer\\.on"), ...channelsOf(source, "ipcRenderer\\.removeListener")]) {
      assert.ok(toPages.has(channel), `${page} listens on ${channel}, which main sends`);
      used.add(channel);
    }
  }
  assert.deepEqual(used, new Set(Object.values(IpcChannel)), "every shared channel is used by a preload");
});

test("the resolver refuses a name the shared enums do not define", () => {
  assert.equal(withIpcLiterals("send(IpcChannel.SNAPSHOT)"), 'send("deskpet:snapshot")');
  assert.throws(() => withIpcLiterals("send(IpcChannel.SNAPSHOTS)"), /IpcChannel\.SNAPSHOTS is defined/);
  assert.throws(() => withIpcLiterals("dispatchIpc(controller, IpcAction.CANCELL)"), /IpcAction\.CANCELL is defined/);
  const table = (/** @type {string} */ channel) => `\nfunction installHandlers() {\n  { channel: ${channel}, windows: () => [panelWindow] },\n}\nfor (const route of routes)`;
  assert.deepEqual(readRouteTable(table("IpcChannel.CANCEL")), new Map([["deskpet:cancel", ["panelWindow"]]]));
  assert.throws(() => readRouteTable(table("IpcChannel.NOPE")), /IpcChannel\.NOPE is defined/);
  assert.throws(() => readRouteTable(table("CANCEL_CHANNEL")), /every route was read/);
});
