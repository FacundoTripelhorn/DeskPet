import assert from "node:assert/strict";
import test from "node:test";
import { LEFT, PRIMARY, harness } from "../../tests/support/presence-fakes.mjs";
import { DockEdge } from "./dock-layout.mjs";
import { dockPet, forgetDock, undockPet, wantsDock } from "./pet-dock.mjs";

const SAVED = { version: 1, cat: { x: 1400, y: 300 }, displayId: PRIMARY.id, relative: { x: 0.7, y: 0.3 }, hidden: false };
const REASON = "test";

function docked(displays = [PRIMARY]) {
  const run = harness({ displays, record: SAVED });
  const layout = dockPet(run.presence);
  assert.ok(layout);
  return { ...run, layout };
}

test("docking moves him to the panel's corner without saving that spot", () => {
  const { presence, state, layout } = docked();
  assert.equal(layout.edge, DockEdge.RIGHT);
  assert.deepEqual(presence.catPosition(), layout.cat);
  assert.deepEqual(presence.intent.cat, SAVED.cat, "his remembered placement is untouched");
  assert.equal(state.saves.length, 0, "nothing is written to disk");
  assert.deepEqual(state.moved.at(-1), layout.cat);
});

test("undocking puts him back where the person left him", () => {
  const { presence } = docked();
  assert.equal(undockPet(presence, REASON), true);
  assert.equal(presence.docked, null);
  assert.deepEqual(presence.catPosition(), SAVED.cat);
  assert.equal(undockPet(presence, REASON), false, "undocking twice does nothing");
});

test("dragging him while docked does nothing", () => {
  const { presence, layout, state } = docked();
  assert.deepEqual(presence.moveTo({ x: 200, y: 200 }), layout.cat);
  assert.deepEqual(presence.catPosition(), layout.cat);
  assert.equal(state.saves.length, 0);
});

test("hiding him undocks first, and the saved placement is the original one", () => {
  const { presence, state } = docked();
  presence.hide({ source: REASON });
  assert.equal(presence.docked, null);
  assert.deepEqual(presence.catPosition(), SAVED.cat);
  assert.deepEqual(state.saves.at(-1).cat, SAVED.cat);
  assert.equal(dockPet(presence), null, "a hidden Dinosaurio cannot dock");
});

test("a display change undocks and resolves his remembered placement", () => {
  const { presence, screen } = docked([PRIMARY, LEFT]);
  screen.displays = [PRIMARY];
  presence.reconcile("display-removed");
  assert.equal(presence.docked, null);
  assert.deepEqual(presence.catPosition(), SAVED.cat);
});

test("resetting his position undocks", () => {
  const { presence } = docked();
  presence.reset();
  assert.equal(presence.docked, null);
});

test("the dock is wanted from docking until the person undocks, and closing keeps it", () => {
  const { presence } = docked();
  assert.equal(wantsDock(presence), true);
  undockPet(presence, REASON);
  assert.equal(wantsDock(presence), true, "closing the panel undocks but keeps the wish");
  forgetDock(presence);
  assert.equal(wantsDock(presence), false, "the person's undock forgets it");
  assert.equal(wantsDock(harness({ displays: [PRIMARY], record: SAVED }).presence), false, "nothing is wanted at start");
});
