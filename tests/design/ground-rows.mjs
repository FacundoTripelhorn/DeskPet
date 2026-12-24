/**
 * Lowest opaque row of the approved 2× drawings. A bound leaves the ground twice.
 * In a scene the lowest pixel can belong to a prop, including the loose cable.
 * Keep the original baseline strict for every other drawing.
 */
const LOWEST_ROWS = new Map();

/** @param {string} pose @param {number[]} rows */
function record(pose, rows) {
  rows.forEach((row, index) => LOWEST_ROWS.set(`${pose}-${index + 1}`, row));
}

record("wash", [208, 208, 208, 208, 208, 208, 209, 208]);
record("knead", [207, 207, 207, 207]);
record("yawn", [207, 207, 206, 207]);
record("hello", [207, 206, 207, 207]);
record("think", [207, 207, 207, 207]);
record("inspect", [207, 207, 207, 207]);
record("key", [207, 207, 201, 201]);
record("stop", [207, 207, 207, 207]);
record("meal", [207, 206, 206, 207, 207, 207, 207, 207]);
record("nap", [207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207]);
record("rug", [207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207, 207]);
record("bed", [207, 206, 206, 206, 207, 207, 207, 207, 207, 207, 207, 206, 207, 207, 206, 207]);
LOWEST_ROWS.set("laptop-2", 207);
LOWEST_ROWS.set("laptop-3", 206);
LOWEST_ROWS.set("laptop-4", 207);
LOWEST_ROWS.set("laptop-5", 207);
LOWEST_ROWS.set("laptop-6", 207);
LOWEST_ROWS.set("laptop-7", 207);
LOWEST_ROWS.set("laptop-8", 207);
LOWEST_ROWS.set("laptop-9", 207);
LOWEST_ROWS.set("laptop-10", 206);
LOWEST_ROWS.set("laptop-11", 207);
LOWEST_ROWS.set("laptop-12", 207);
LOWEST_ROWS.set("laptop-13", 207);
LOWEST_ROWS.set("laptop-14", 207);
LOWEST_ROWS.set("laptop-15", 207);
LOWEST_ROWS.set("laptop-16", 207);
record("yarn", [205, 205, 205, 207, 207, 207, 206, 206, 206, 207, 206, 207, 207, 205, 205, 205]);
LOWEST_ROWS.set("yarn-in-0", 205);
LOWEST_ROWS.set("yarn-in-1", 205);
LOWEST_ROWS.set("yarn-in-2", 205);
LOWEST_ROWS.set("yarn-in-3", 205);
LOWEST_ROWS.set("yarn-in-4", 205);
LOWEST_ROWS.set("yarn-in-5", 205);
LOWEST_ROWS.set("yarn-in-6", 205);
LOWEST_ROWS.set("yarn-out-0", 207);
LOWEST_ROWS.set("yarn-out-1", 206);
LOWEST_ROWS.set("yarn-out-2", 206);
LOWEST_ROWS.set("yarn-out-3", 206);
record("archive", [207, 207, 207, 207, 207, 207, 207, 207]);
record("sprint", [207, 207, 206, 184, 200, 207, 207, 207, 207, 187, 207, 207]);
record("cable", [
  204, 204, 203, 203, 203, 203, 203, 203, 203, 203,
  203, 203, 203, 203, 209, 206, 206, 207, 207, 207,
]);
record("search", [
  209, 209, 209, 209, 209, 209, 209, 209, 209, 209,
  209, 209, 209, 209, 209, 209, 209, 209, 208, 208,
  209, 208, 208, 208, 209, 209, 209, 208, 209, 209,
  209, 209, 209, 209, 209, 209, 208,
]);

/** @param {string} name @param {number} baseline */
export function expectedRow(name, baseline) {
  return LOWEST_ROWS.get(name) ?? baseline;
}
