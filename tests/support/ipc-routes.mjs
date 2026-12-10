/**
 * The production IPC surface, read from source without starting Electron, for the tests that
 * check who may call each route and what each preload can reach. Main and the preloads name every
 * channel as an `IpcChannel` constant and main names every action as an `IpcAction` constant;
 * `withIpcLiterals` writes each one back as the string it stands for, so a test can check the
 * values that cross the boundary. A name neither enum defines fails instead of being skipped.
 */
import assert from "node:assert/strict";
import { IpcAction } from "../../src/app/ipc.mjs";
import { IpcChannel } from "../../src/desktop/ipc-channels.mjs";

/** @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */
const ENUMS = Object.freeze({ IpcChannel, IpcAction });
const NAMED = /\b(IpcChannel|IpcAction)\.(\w+)/g;
const ROUTE = /channel: "(deskpet:[a-z-]+)",\s*windows: \(\) => \[([^\]]*)\]/g;
/** Every `channel:` in the table except the one in the route type. */
const ANY_CHANNEL = /\bchannel: (?!string;)/g;

/**
 * @param {string} source a file that names channels or actions through the shared enums
 * @returns {string} the same source with each `IpcChannel.X` and `IpcAction.X` as its quoted value
 */
export function withIpcLiterals(source) {
  return source.replace(NAMED, (whole, /** @type {string} */ kind, /** @type {string} */ key) => {
    const names = ENUMS[kind];
    assert.ok(Object.hasOwn(names, key), `${whole} is defined`);
    return JSON.stringify(names[key]);
  });
}

/**
 * @param {string} main the source of `src/main/index.ts`
 * @returns {Map<string, string[]>} each channel → the window variables it allows, in table order
 */
export function readRouteTable(main) {
  const start = main.indexOf("function installHandlers()");
  assert.ok(start > 0, "main has its route table");
  const table = withIpcLiterals(main.slice(start, main.indexOf("for (const route of routes)", start)));
  /** @type {Map<string, string[]>} */
  const routes = new Map();
  for (const match of table.matchAll(ROUTE)) {
    const channel = match[1];
    assert.equal(routes.has(channel), false, `${channel} is routed once`);
    routes.set(channel, match[2].split(",").map((name) => name.trim()));
  }
  assert.equal(routes.size, [...table.matchAll(ANY_CHANNEL)].length, "every route was read");
  return routes;
}
