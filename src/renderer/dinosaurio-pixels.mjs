/**
 * Temporary original pixel art for Dinosaurio.
 * Completely blond/golden. No white fur. Not the final sprite.
 */

export const PIXEL_WIDTH = 16;

const PALETTE = {
  d: "#a87420",
  l: "#f0cb6e",
  m: "#e0ae3e",
  e: "#2a2018",
  a: "#e8942a",
  n: "#a85b34",
};

export { PALETTE };

function frame(rows) {
  for (const row of rows) {
    if (row.length !== PIXEL_WIDTH) {
      throw new Error(`Dinosaurio row must be ${PIXEL_WIDTH} pixels, got ${row.length}: ${row}`);
    }
    for (const cell of row) {
      if (cell !== "." && !PALETTE[cell]) throw new Error(`Unknown pixel ${cell}`);
    }
  }
  return rows;
}

function withRows(base, patches) {
  const next = base.slice();
  for (const [index, row] of Object.entries(patches)) {
    if (row.length !== PIXEL_WIDTH) throw new Error(`Bad patch length: ${row}`);
    next[Number(index)] = row;
  }
  return frame(next);
}

const idle = frame([
  "...dd......dd...",
  "..dlll....llld..",
  "..dlll....llld..",
  "...dd......dd...",
  "......dddd......",
  "....mmmmmmmm....",
  "...mmmmmmmmmm...",
  "...meaammeaam...",
  "...meaammeaam...",
  "...mmmmnnmmmm...",
  "...mmmmmmmmmm...",
  "..ddmmmmmmmmdd..",
  ".dmmmmmmmmmmmmmd",
  ".dmmmmmmmmmmmmmd",
  "..dmmmmmmmmmmmdd",
  "...dd......dd...",
  "...mm......mm...",
  "............ddd.",
]);

export const FRAMES = {
  idle,
  working: withRows(idle, {
    12: ".dmmmmmmmmmmddm.",
    13: ".dmmmmmmmmmmd.dd",
    14: "..dmmmmmmmmmmdd.",
    15: "...dd..dd.......",
    16: "...mm......mm...",
  }),
  waiting: withRows(idle, {
    1: "..dlll....llld..",
    7: "...meee..eeeam..",
    8: "...meae..aeeam..",
  }),
  completed: withRows(idle, {
    7: "...mmmmdmmmdmm..",
    8: "...mmmmmmmmmmm..",
  }),
  error: withRows(idle, {
    0: "................",
    1: "..dd........dd..",
    2: "...dll....llld..",
    7: "...mmeeeeemmmm..",
    8: "...mmmeeeemmmm..",
  }),
};
