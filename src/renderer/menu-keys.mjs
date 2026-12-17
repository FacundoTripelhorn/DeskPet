// @ts-check

/**
 * Keyboard rules of the panel header's menu button (WAI-ARIA menu button pattern), as plain data
 * so they can be tested without a page.
 */

/** The keys the menus, the History palette and the composer react to, as `KeyboardEvent.key` names them. */
export const MenuKey = Object.freeze({
  ENTER: "Enter",
  ESCAPE: "Escape",
  TAB: "Tab",
  DOWN: "ArrowDown",
  UP: "ArrowUp",
  HOME: "Home",
  END: "End",
});

/** @type {ReadonlySet<string>} */
const MOVES = new Set([MenuKey.DOWN, MenuKey.UP, MenuKey.HOME, MenuKey.END]);

/**
 * Whether the key moves focus between the open menu's items.
 * @param {string} key
 */
export function movesInMenu(key) {
  return MOVES.has(key);
}

/**
 * Whether the key, on the closed menu button, opens the menu.
 * @param {string} key
 */
export function opensMenu(key) {
  return key === MenuKey.DOWN || key === MenuKey.UP;
}

/**
 * The item that takes focus next, wrapping at either end. `current` is -1 when no item has focus.
 * @param {number} current
 * @param {number} count
 * @param {string} key
 * @returns {number} -1 when the menu has no items
 */
export function nextMenuIndex(current, count, key) {
  if (count <= 0) return -1;
  const last = count - 1;
  if (key === MenuKey.HOME) return 0;
  if (key === MenuKey.END) return last;
  if (key === MenuKey.DOWN) return current >= last ? 0 : current + 1;
  if (key === MenuKey.UP) return current <= 0 ? last : current - 1;
  return current;
}
