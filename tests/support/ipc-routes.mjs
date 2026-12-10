/**
 * The production main process's IPC route table, read from its source without starting Electron,
 * for the tests that check who may call each route. A route names its channel as a `"deskpet:…"`
 * literal or as a shared `IpcChannel` constant. Every route must be read, once: a constant that
 * `IpcChannel` does not define, or a route written any other way, fails instead of being skipped.
 */
import assert from "node:assert/strict";
import { IpcChannel } from "../../src/desktop/ipc-channels.mjs";

const ROUTE = /channel: (?:"(deskpet:[a-z-]+)"|IpcChannel\.(\w+)),\s*windows: \(\) => \[([^\]]*)\]/g;
/** Every `channel:` in the table except the one in the route type. */
const ANY_CHANNEL = /\bchannel: (?!string;)/g;

/**
 * @param {string} main the source of `src/main/index.ts`
 * @returns {Map<string, string[]>} each channel → the window variables it allows, in table order
 */
export function readRouteTable(main) {
  const start = main.indexOf("function installHandlers()");
  assert.ok(start > 0, "main has its route table");
  const table = main.slice(start, main.indexOf("for (const route of routes)", start));
  /** @type {Map<string, string[]>} */
  const routes = new Map();
  for (const match of table.matchAll(ROUTE)) {
    const key = /** @type {keyof typeof IpcChannel} */ (match[2]);
    const channel = match[1] ?? (Object.hasOwn(IpcChannel, key) ? IpcChannel[key] : "");
    assert.match(channel, /^deskpet:[a-z-]+$/, `${match[0]} names a known channel`);
    assert.equal(routes.has(channel), false, `${channel} is routed once`);
    routes.set(channel, match[3].split(",").map((name) => name.trim()));
  }
  assert.equal(routes.size, [...table.matchAll(ANY_CHANNEL)].length, "every route was read");
  return routes;
}
