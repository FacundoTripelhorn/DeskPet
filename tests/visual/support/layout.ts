/**
 * Geometry assertions for the visual suite. A screenshot says "something changed"; these say
 * what is wrong: an element cut off by its container, content wider than its box, two controls
 * on top of each other, a dialog outside the window, a focus ring that is missing or cut off.
 *
 * All measurements are taken in the page, in CSS pixels, from the real layout.
 */
import { expect, type Locator, type Page } from "@playwright/test";

/** Sub-pixel layout can leave edges up to this far apart without anything being visibly wrong. */
const EPSILON = 0.5;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
  });
}

/**
 * What of an element's box (grown by `grow` on every side) can actually be painted: the box cut
 * down by every ancestor that clips it and by the window. `covered` names whatever sits on top
 * of the element's centre, if it is not the element itself.
 */
async function visibility(locator: Locator, grow = 0) {
  return locator.evaluate((element, extra) => {
    const describe = (node: Element) => {
      const name = node.tagName.toLowerCase();
      const classes = typeof node.className === "string" && node.className ? `.${node.className.trim().split(/\s+/).join(".")}` : "";
      return `${name}${classes}`;
    };
    const rect = element.getBoundingClientRect();
    const own = { left: rect.left - extra, top: rect.top - extra, right: rect.right + extra, bottom: rect.bottom + extra };
    const visible = { ...own };
    const clippedBy: string[] = [];
    const cut = (edges: { left?: number; top?: number; right?: number; bottom?: number }, by: string) => {
      let changed = false;
      if (edges.left !== undefined && edges.left > visible.left + 0.5) { visible.left = edges.left; changed = true; }
      if (edges.top !== undefined && edges.top > visible.top + 0.5) { visible.top = edges.top; changed = true; }
      if (edges.right !== undefined && edges.right < visible.right - 0.5) { visible.right = edges.right; changed = true; }
      if (edges.bottom !== undefined && edges.bottom < visible.bottom - 0.5) { visible.bottom = edges.bottom; changed = true; }
      if (changed) clippedBy.push(by);
    };
    // Only the containing-block chain can clip: an absolutely positioned element is not cut by a
    // static ancestor, and a fixed one only by the window.
    let position = getComputedStyle(element).position;
    for (let node = element.parentElement; node && position !== "fixed"; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "contents") continue;
      if (position === "absolute" && style.position === "static") continue;
      position = style.position;
      const clipsX = style.overflowX !== "visible";
      const clipsY = style.overflowY !== "visible";
      if (!clipsX && !clipsY) continue;
      const outer = node.getBoundingClientRect();
      const left = outer.left + node.clientLeft;
      const top = outer.top + node.clientTop;
      cut({
        left: clipsX ? left : undefined,
        right: clipsX ? left + node.clientWidth : undefined,
        top: clipsY ? top : undefined,
        bottom: clipsY ? top + node.clientHeight : undefined,
      }, describe(node));
    }
    cut({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }, "window");
    const centre = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
    const hit = document.elementFromPoint(centre.x, centre.y);
    const covered = hit && hit !== element && !element.contains(hit) && !hit.contains(element) ? describe(hit) : null;
    return { element: describe(element), own, visible, clippedBy, covered, empty: rect.width <= 0 || rect.height <= 0 };
  }, grow);
}

/**
 * The whole element can be seen and clicked: it has a size, no ancestor or window edge cuts any
 * of it off, and nothing else is painted over its centre.
 */
export async function expectFullyVisible(locator: Locator, name: string): Promise<void> {
  await expect(locator, `${name} is rendered`).toBeVisible();
  const result = await visibility(locator);
  expect(result.empty, `${name} has a size`).toBe(false);
  expect(result.clippedBy, `${name} is not cut off (it is ${JSON.stringify(result.own)}, visible ${JSON.stringify(result.visible)})`).toEqual([]);
  expect(result.covered, `${name} is not covered by another element`).toBeNull();
}

/** `inner` lies completely within `outer`'s box. */
export async function expectInside(inner: Locator, outer: Locator, name: string): Promise<void> {
  const [a, b] = await Promise.all([box(inner), box(outer)]);
  const overflow = {
    left: Math.max(0, b.left - a.left),
    top: Math.max(0, b.top - a.top),
    right: Math.max(0, a.right - b.right),
    bottom: Math.max(0, a.bottom - b.bottom),
  };
  const outside = Object.fromEntries(Object.entries(overflow).filter(([, amount]) => amount > EPSILON));
  expect(outside, `${name} stays inside its container`).toEqual({});
}

/**
 * Every element matched by `inner` stays between `outer`'s left and right edges. For rows of a
 * vertical scroller: some are above or below the fold, none may stick out sideways.
 */
export async function expectWithinWidth(inner: Locator, outer: Locator, name: string): Promise<void> {
  const container = await box(outer);
  const rows = await inner.evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width };
  }));
  expect(rows.length, `${name}: at least one element`).toBeGreaterThan(0);
  const outside = rows
    .map((row, index) => ({ index, ...row }))
    .filter((row) => row.width <= 0 || row.left < container.left - EPSILON || row.right > container.right + EPSILON);
  expect(outside, `${name} stay within the width of their container (${container.left}..${container.right})`).toEqual([]);
}

/** The element lies completely within the window. */
export async function expectInViewport(locator: Locator, name: string): Promise<void> {
  const [rect, viewport] = await Promise.all([
    box(locator),
    locator.page().evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
  ]);
  expect(rect.width > 0 && rect.height > 0, `${name} has a size`).toBe(true);
  const outside = {
    left: rect.left < -EPSILON,
    top: rect.top < -EPSILON,
    right: rect.right > viewport.width + EPSILON,
    bottom: rect.bottom > viewport.height + EPSILON,
  };
  expect(outside, `${name} is inside the window (${JSON.stringify(rect)} in ${JSON.stringify(viewport)})`).toEqual({ left: false, top: false, right: false, bottom: false });
}

/**
 * Nothing matched by these selectors holds content wider than itself, and the page as a whole
 * does not scroll sideways. An element that is meant to scroll sideways (a code block, a table)
 * is simply not listed.
 */
export async function expectNoHorizontalOverflow(page: Page, selectors: Array<string | KnownOverflow>): Promise<void> {
  const targets = selectors.map((entry) => (typeof entry === "string" ? { selector: entry, allow: 0 } : { selector: entry.selector, allow: entry.allow }));
  const offenders = await page.evaluate((list) => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth) found.push(`document: ${root.scrollWidth} > ${window.innerWidth}`);
    if (document.body.scrollWidth > window.innerWidth) found.push(`body: ${document.body.scrollWidth} > ${window.innerWidth}`);
    for (const { selector, allow } of list) {
      const nodes = document.querySelectorAll(selector);
      if (nodes.length === 0) found.push(`${selector}: no such element`);
      nodes.forEach((node, index) => {
        if (node.scrollWidth > node.clientWidth + allow) found.push(`${selector}[${index}]: ${node.scrollWidth} > ${node.clientWidth}`);
      });
    }
    return found;
  }, targets);
  expect(offenders, "no horizontal overflow").toEqual([]);
}

/**
 * An overflow that exists today, is reported as a defect, and is deliberately not fixed by the
 * test suite. `allow` is its exact size in pixels: anything larger still fails.
 */
export interface KnownOverflow {
  selector: string;
  allow: number;
  reason: string;
}

/** The element shows all of its content: it has no scrollbar in either direction. */
export async function expectNoScrollbars(locator: Locator, name: string): Promise<void> {
  const sizes = await locator.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }));
  expect(sizes.scrollWidth, `${name} does not scroll sideways`).toBeLessThanOrEqual(sizes.clientWidth);
  expect(sizes.scrollHeight, `${name} does not scroll vertically`).toBeLessThanOrEqual(sizes.clientHeight);
}

/**
 * The element holds more than it shows and really scrolls: top to bottom, vertically only.
 * It is left scrolled where it was.
 */
export async function expectScrollsVertically(locator: Locator, name: string): Promise<void> {
  const result = await locator.evaluate((node) => {
    const style = getComputedStyle(node);
    const start = node.scrollTop;
    const range = node.scrollHeight - node.clientHeight;
    node.scrollTop = 0;
    const atTop = node.scrollTop;
    node.scrollTop = node.scrollHeight;
    const atBottom = node.scrollTop;
    node.scrollTop = start;
    return { overflowY: style.overflowY, range, atTop, atBottom, sideways: node.scrollWidth - node.clientWidth };
  });
  expect(["auto", "scroll"], `${name} is a vertical scroller`).toContain(result.overflowY);
  expect(result.range, `${name} has more content than fits`).toBeGreaterThan(0);
  expect(result.atTop, `${name} scrolls to its top`).toBe(0);
  expect(Math.abs(result.atBottom - result.range), `${name} scrolls to its bottom`).toBeLessThanOrEqual(1);
  expect(result.sideways, `${name} does not scroll sideways`).toBeLessThanOrEqual(0);
}

/** None of these elements overlaps another one of them. */
export async function expectNoOverlap(items: Array<{ name: string; locator: Locator }>): Promise<void> {
  const boxes = await Promise.all(items.map(async (item) => ({ name: item.name, box: await box(item.locator) })));
  const overlaps: string[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i].box;
      const b = boxes[j].box;
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (width > EPSILON && height > EPSILON) overlaps.push(`${boxes[i].name} and ${boxes[j].name} overlap by ${width.toFixed(1)}x${height.toFixed(1)}`);
    }
  }
  expect(overlaps, "controls do not overlap").toEqual([]);
}

/**
 * Press Tab (or Shift+Tab, with `backward`) until `target` has the keyboard focus, as a keyboard
 * user would reach it.
 */
export async function tabTo(page: Page, target: Locator, name: string, options: { backward?: boolean; limit?: number } = {}): Promise<void> {
  const key = options.backward ? "Shift+Tab" : "Tab";
  for (let presses = 0; presses < (options.limit ?? 40); presses += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${name} can be reached with ${key}`).toBeFocused();
}

/**
 * Take the test's pointer off the UI, so no control is drawn in its hover state. A click leaves
 * the pointer where it clicked; the top-left corner of both windows is transparent.
 */
export async function restPointer(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
}

/**
 * The focused element shows DeskPet's focus ring (docs/interface.md, section 10): a solid 2 px
 * outline in the `--dp-state` colour, and no ancestor cuts any of the ring off.
 */
export async function expectFocusRing(locator: Locator, name: string): Promise<void> {
  await expect(locator, `${name} has the keyboard focus`).toBeFocused();
  const ring = await locator.evaluate((node) => {
    const style = getComputedStyle(node);
    const probe = document.createElement("span");
    probe.style.color = "var(--dp-state)";
    document.body.append(probe);
    const stateColour = getComputedStyle(probe).color;
    probe.remove();
    return {
      focusVisible: node.matches(":focus-visible"),
      style: style.outlineStyle,
      width: Number.parseFloat(style.outlineWidth),
      offset: Number.parseFloat(style.outlineOffset),
      colour: style.outlineColor,
      stateColour,
    };
  });
  expect(ring.focusVisible, `${name} matches :focus-visible after keyboard focus`).toBe(true);
  expect({ style: ring.style, width: ring.width, colour: ring.colour }, `${name} draws the focus ring`).toEqual({
    style: "solid",
    width: 2,
    colour: ring.stateColour,
  });
  // The ring is drawn outside the element (or inside it, for a negative offset).
  const reach = Math.max(0, ring.offset + ring.width);
  const painted = await visibility(locator, reach);
  expect(painted.clippedBy, `${name}'s focus ring is not cut off`).toEqual([]);
}
