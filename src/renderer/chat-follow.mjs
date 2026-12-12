/**
 * Where the panel's chat should scroll, and why: one small state machine instead of separate
 * flags spread over effects, DOM handlers and a `ResizeObserver`. Pure apart from the timer and
 * the measurement it is given, so every transition is testable without a browser.
 *
 * Intents, highest priority first:
 * 1. **The reader's own navigation.** A wheel, touch, drag or scroll key, or focus moved into
 *    the transcript, stops following at once. Once a scroll gesture settles, following resumes
 *    only if it ended at the bottom. A focused transcript control is kept visible as content
 *    grows, until the reader scrolls away from it.
 * 2. **A newly shown approval.** Its card is scrolled into view, and following pauses while
 *    following would push it out of view (too tall, or a queued message below it). When the
 *    card goes away, following comes back only for the same conversation and only if the reader
 *    did nothing in between.
 * 3. **Following the stream.** A reader at the bottom stays at the bottom as replies grow,
 *    including layout-only growth such as a tool trail expanding.
 *
 * Focus on an approval's own buttons (Tab, Space on Allow once or Deny) is not navigation: it
 * neither stops following nor revives an older transcript focus.
 */

/** A reader this close to the bottom (px) when a scroll settles is following again. */
export const FOLLOW_THRESHOLD = 48;

/**
 * How long (ms) after the last scroll event a gesture counts as settled when the browser sends
 * no `scrollend` (a wheel at an edge produces no scroll at all).
 */
export const SCROLL_IDLE_MS = 350;

/** What the chat should do after its content changed size. */
export const ResizeAction = Object.freeze({
  /** Scroll to the bottom: the reader is following. */
  BOTTOM: "bottom",
  /** Keep the focused transcript control in view, without jumping to the bottom. */
  KEEP_FOCUS_VISIBLE: "keep-focus-visible",
  /** Leave the scroll position alone. */
  NONE: "none",
});

/**
 * @typedef {typeof ResizeAction[keyof typeof ResizeAction]} ResizeActionName
 * @typedef {{ requestId: string, conversationId: string, gesture: number }} ApprovalPause
 * @typedef {{
 *   distanceFromBottom: () => number | null,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (timer: unknown) => void,
 * }} ChatFollowOptions
 */

/** The follow state of one panel's chat. Build it with `createChatFollow`. */
export class ChatFollow {
  #following = true;
  #userScrolling = false;
  #keepFocusVisible = false;
  /** Bumped by every deliberate reader action, so a paused follow can tell if one happened. */
  #gesture = 0;
  /** @type {ApprovalPause | null} */
  #approvalPause = null;
  /** @type {unknown} */
  #idleTimer = null;
  /** @type {() => number | null} */
  #distanceFromBottom;
  /** @type {(fn: () => void, ms: number) => unknown} */
  #setTimer;
  /** @type {(timer: unknown) => void} */
  #clearTimer;

  /**
   * @param {ChatFollowOptions} options `distanceFromBottom` measures the chat (null when it is
   *   not mounted); the timer functions default to the global ones.
   */
  constructor({ distanceFromBottom, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.#distanceFromBottom = distanceFromBottom;
    this.#setTimer = setTimer;
    this.#clearTimer = clearTimer;
  }

  /** Whether new content should keep the chat at the bottom. */
  get following() {
    return this.#following;
  }

  /** Whether a reader's scroll gesture is still in progress. */
  get userScrolling() {
    return this.#userScrolling;
  }

  /** Wheel, touch, a drag on the scroller, or a scroll key: the reader wants to look elsewhere. */
  userScrollStarted() {
    this.#gesture += 1;
    this.#userScrolling = true;
    this.#following = false;
    // Scrolling away from a focused control means reading elsewhere: its focus must not pull
    // the view back on the next resize.
    this.#keepFocusVisible = false;
    this.#armIdle();
  }

  /**
   * Any scroll event. Content changes and scroll anchoring fire them too, so they only matter
   * while the reader's own gesture is running, and only once it settles.
   */
  scrolled() {
    if (this.#userScrolling) this.#armIdle();
  }

  /** The browser's `scrollend`: the gesture really stopped. */
  scrollEnded() {
    this.#settle();
  }

  /** Focus moved to a transcript control (a Copy button, a step fold). */
  transcriptFocused() {
    this.#gesture += 1;
    this.#following = false;
    this.#keepFocusVisible = true;
  }

  /** Focus moved to an approval's own buttons: not navigation, and it ends any kept focus. */
  approvalFocused() {
    this.#keepFocusVisible = false;
  }

  /**
   * The person asked for the newest content (sent a message, opened a conversation, continued
   * one): follow from now on. A scroll gesture still running settles on its own.
   */
  follow() {
    this.#following = true;
  }

  /** "New reply below": follow at once, ending any scroll gesture in progress. */
  jumpToBottom() {
    this.#userScrolling = false;
    this.#clearIdle();
    this.#following = true;
  }

  /** @returns {ResizeActionName} what to do now that the chat's content changed size */
  contentResized() {
    if (this.#following) return ResizeAction.BOTTOM;
    if (!this.#userScrolling && this.#keepFocusVisible) return ResizeAction.KEEP_FOCUS_VISIBLE;
    return ResizeAction.NONE;
  }

  /**
   * An approval card is being scrolled into view.
   * @param {{ requestId: string, conversationId: string, pauseFollowing: boolean }} reveal
   *   `pauseFollowing`: following to the bottom would hide this card
   */
  approvalRevealed({ requestId, conversationId, pauseFollowing }) {
    // A new approval outranks focus left on an older transcript control.
    this.#keepFocusVisible = false;
    if (!pauseFollowing) return;
    if (this.#following) this.#approvalPause = { requestId, conversationId, gesture: this.#gesture };
    this.#following = false;
  }

  /**
   * The waiting approvals changed.
   * @param {string[]} requestIds the approvals waiting now
   * @param {string | undefined} conversationId the conversation on screen
   * @returns {boolean} true when following resumed, so the chat should scroll to the bottom
   */
  approvalsChanged(requestIds, conversationId) {
    const paused = this.#approvalPause;
    if (!paused || requestIds.includes(paused.requestId)) return false;
    this.#approvalPause = null;
    if (requestIds.length > 0 || paused.conversationId !== conversationId || paused.gesture !== this.#gesture) return false;
    this.#following = true;
    return true;
  }

  /** Stop the idle timer: the panel is going away. */
  dispose() {
    this.#clearIdle();
  }

  #clearIdle() {
    if (this.#idleTimer !== null) {
      this.#clearTimer(this.#idleTimer);
      this.#idleTimer = null;
    }
  }

  #settle() {
    if (!this.#userScrolling) return;
    this.#userScrolling = false;
    this.#clearIdle();
    const distance = this.#distanceFromBottom();
    if (distance !== null) this.#following = distance < FOLLOW_THRESHOLD;
  }

  #armIdle() {
    this.#clearIdle();
    this.#idleTimer = this.#setTimer(() => this.#settle(), SCROLL_IDLE_MS);
  }
}

/**
 * @param {ChatFollowOptions} options `distanceFromBottom` measures the chat (null when it is
 *   not mounted); the timer functions default to the global ones.
 * @returns {ChatFollow}
 */
export function createChatFollow(options) {
  return new ChatFollow(options);
}
