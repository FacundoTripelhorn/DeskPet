/**
 * Reads the focus ring an element really ends up with, for `expectFocusRing` in layout.ts.
 *
 * The visual suite runs with reduced motion. Under it, tokens.css gives every property of every
 * element a 0.01 ms transition (`transition-property` is `all` by default), so a focus change
 * starts transitions of `outline-color`, `outline-width` and `outline-offset`. A transition's clock
 * only starts at the next animation frame: until one has run, the computed outline is still the
 * unfocused one (`currentColor`, the initial width, no offset) although the element already
 * matches `:focus-visible`. Whether a frame ran between the key press and the read was down to
 * timing, so reading at once failed now and then. This reader waits for those transitions to end.
 */

/**
 * What the reader is given: the selector that means "focus shown by keyboard", and the colour the
 * ring must have, as a CSS value the page resolves for its current theme.
 * @typedef {{ focusVisible: string, ringColour: string }} FocusRingProbe
 */

/** The ring DeskPet draws (docs/interface.md, section 10): `--dp-state`, shown on keyboard focus. */
export const FOCUS_RING_PROBE = Object.freeze(/** @type {FocusRingProbe} */ ({
  focusVisible: ":focus-visible",
  ringColour: "var(--dp-state)",
}));

/**
 * The element's outline once every CSS transition running on it has ended, and the colour the
 * ring should have. Runs in the page: Playwright (and the unit test) send it as source, so it
 * uses nothing from outside its own body and its arguments.
 * @param {Element} node
 * @param {FocusRingProbe} probe
 * @returns {Promise<{ focusVisible: boolean, style: string, width: number, offset: number, colour: string, stateColour: string }>}
 */
export async function readSettledFocusRing(node, probe) {
  // A transition always ends (unlike an animation, which can repeat for ever). One that is
  // cancelled, because the element lost focus again, no longer changes the computed style either;
  // the reading's own `focusVisible` then says the focus is gone.
  const transitions = node.getAnimations().filter((animation) => animation instanceof CSSTransition);
  await Promise.all(transitions.map((transition) => transition.finished.then(
    () => true,
    () => false,
  )));
  const style = getComputedStyle(node);
  const swatch = document.createElement("span");
  swatch.style.color = probe.ringColour;
  document.body.append(swatch);
  const stateColour = getComputedStyle(swatch).color;
  swatch.remove();
  return {
    focusVisible: node.matches(probe.focusVisible),
    style: style.outlineStyle,
    width: Number.parseFloat(style.outlineWidth),
    offset: Number.parseFloat(style.outlineOffset),
    colour: style.outlineColor,
    stateColour,
  };
}
