import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { IpcChannel } from "./ipc-channels.mjs";

const read = (/** @type {string} */ name) => readFileSync(new URL(name, import.meta.url), "utf8");

test("the shared channel names are frozen DeskPet channels, each defined once", () => {
  assert.ok(Object.isFrozen(IpcChannel));
  const names = Object.values(IpcChannel);
  for (const name of names) assert.match(name, /^deskpet:[a-z-]+$/);
  assert.equal(new Set(names).size, names.length);
});

test("the module is pure, so the sandboxed preload can bundle it", () => {
  const code = read("./ipc-channels.mjs").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /\bimport\b|\brequire\(|\bprocess\b|\belectron\b|\bnode:/i);
});

test("the preload and main use the shared names, never a second copy of the channel", () => {
  const preload = read("../preload/panel.ts");
  const main = read("../main/index.ts");
  for (const [key, channel] of Object.entries(IpcChannel)) {
    assert.ok(preload.includes(`ipcRenderer.invoke(IpcChannel.${key}, `), `the panel preload sends on IpcChannel.${key}`);
    assert.ok(main.includes(`channel: IpcChannel.${key}, `), `main routes IpcChannel.${key}`);
    assert.equal(preload.includes(`"${channel}"`) || main.includes(`"${channel}"`), false, `${channel} is not repeated as a literal`);
  }
});
