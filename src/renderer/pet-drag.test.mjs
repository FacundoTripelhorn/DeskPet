import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/* Dragging Dinosaurio, checked at the pet page's pointer handlers. */

const here = path.dirname(fileURLToPath(import.meta.url));
const petMain = readFileSync(path.join(here, "pet-main.tsx"), "utf8");
const main = readFileSync(path.join(here, "..", "main", "index.ts"), "utf8");

test("a drag starts from where he is when it starts, not where the press began", () => {
  // A walk can move him while the button is held: the origin is taken again at the threshold,
  // just before the first move is sent.
  const move = petMain.slice(petMain.indexOf("function onPointerMove"), petMain.indexOf("function onPointerUp"));
  assert.match(move, /if \(!current\.moved && snapshot\?\.petPosition\) Object\.assign\(current, snapshot\.petPosition\);\s+current\.moved = true;\s+void api\?\.movePet/);
  // The first move also ends the walk before placing him.
  assert.match(main, /placePet: \(position: \{ x: number; y: number \}\) => \(presence \? \(petWalk\?\.interrupt\(\), presence\.moveTo\(position\)\)/);
});
