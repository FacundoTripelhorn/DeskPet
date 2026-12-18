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
