/**
 * When an unread reply counts as seen (Issue #26). Pure: the pages measure their own rows and
 * pass plain numbers, so the rule is testable without a browser and never depends on timing.
 *
 * A reply is seen when its **end** is inside the visible part of the list while the page is
 * being looked at: the document has focus, the page is visible, and the conversation (not
 * History or Settings) is on screen. Following the bottom puts a new reply's end on screen;
 * scrolling up to read older messages does not read a reply below. A row that is not laid out
 * (no height) is never seen.
 *
 * The renderer only proposes. The main process accepts a report only while it sees the window
 * visible and focused itself, and the controller only for the conversation that window shows.
 */

/** How far (px) a reply's last line may sit under the list's edge and still count as reached. */
export const SEEN_TOLERANCE = 4;

/**
 * @typedef {{ id: string, top: number, bottom: number }} Row
 * @typedef {{ top: number, bottom: number }} Viewport
 */

const usable = (row) => Boolean(row) && typeof row.id === "string"
  && Number.isFinite(row.top) && Number.isFinite(row.bottom) && row.bottom > row.top;

/**
 * The unread replies whose end is on screen, in row order.
 * @param {{ unreadIds: string[], rows: Row[], viewport: Viewport, attending: boolean }} input
 * @returns {string[]}
 */
export function repliesSeen({ unreadIds, rows, viewport, attending }) {
  if (attending !== true || !Array.isArray(unreadIds) || unreadIds.length === 0 || !Array.isArray(rows)) return [];
  if (!viewport || !(viewport.bottom > viewport.top)) return [];
  const unread = new Set(unreadIds);
  return rows
    .filter((row) => usable(row) && unread.has(row.id)
      && row.bottom > viewport.top
      && row.bottom <= viewport.bottom + SEEN_TOLERANCE)
    .map((row) => row.id);
}

/**
 * Whether an unread reply ends below the visible part of the list, so the panel can offer
 * "New reply below" instead of reading it for the person.
 * @param {{ unreadIds: string[], rows: Row[], viewport: Viewport }} input
 */
export function unreadBelow({ unreadIds, rows, viewport }) {
  if (!Array.isArray(unreadIds) || unreadIds.length === 0 || !Array.isArray(rows) || !viewport) return false;
  const unread = new Set(unreadIds);
  return rows.some((row) => usable(row) && unread.has(row.id) && row.bottom > viewport.bottom + SEEN_TOLERANCE);
}

/**
 * The page is being looked at: focused, visible, and showing the conversation rather than an
 * overlay. All three come from the page; main still checks focus on its side.
 * @param {{ hasFocus: boolean, visibility: string, overlay: boolean }} state
 */
export function attending({ hasFocus, visibility, overlay }) {
  return hasFocus === true && visibility === "visible" && overlay !== true;
}

/** How many times one reply is reported in one stretch of attention while it stays unread. */
export const MAX_REPORTS = 3;

/**
 * Sends seen replies to main. A reply is never sent twice at once, and once main has answered it
 * may be sent again, so a reply still on screen and still unread (a save that failed, or a report
 * main found stale after a conversation switch) is retried by the next check instead of waiting
 * for the window to lose and regain focus (Codex review on #45). A reply that was really read
 * stops being reported because it is no longer unread.
 *
 * Retries are bounded without timers: one reply is reported at most `MAX_REPORTS` times per
 * stretch of attention. `reset()` (the window regaining focus or visibility, or another
 * conversation on screen) starts a new stretch. So a disk that keeps failing cannot turn
 * snapshots or scroll events into a stream of writes.
 *
 * @param {{ send: (conversationId: string, messageIds: string[]) => Promise<unknown> | unknown }} deps
 */
export function createSeenReporter({ send }) {
  const inFlight = new Set();
  let tries = new Map();
  const key = (conversationId, id) => `${conversationId}:${id}`;
  return {
    /** @param {string} conversationId @param {string[]} ids @returns {string[]} what was sent */
    report(conversationId, ids) {
      if (typeof conversationId !== "string" || !Array.isArray(ids)) return [];
      const fresh = [...new Set(ids)].filter((id) => {
        const k = key(conversationId, id);
        return !inFlight.has(k) && (tries.get(k) ?? 0) < MAX_REPORTS;
      });
      if (fresh.length === 0) return [];
      const counted = tries;
      for (const id of fresh) {
        const k = key(conversationId, id);
        inFlight.add(k);
        counted.set(k, (counted.get(k) ?? 0) + 1);
      }
      const done = () => {
        for (const id of fresh) inFlight.delete(key(conversationId, id));
      };
      try {
        Promise.resolve(send(conversationId, fresh)).then(done, done);
      } catch {
        done();
        return [];
      }
      return fresh;
    },
    /** A new stretch of attention: replies may be reported again. Reports in flight stay so. */
    reset() {
      tries = new Map();
    },
  };
}

/**
 * Rows measured from elements carrying `data-message-id`, relative to the same coordinate space
 * as the viewport (both from getBoundingClientRect).
 * @param {ArrayLike<{ getAttribute(name: string): string | null, getBoundingClientRect(): { top: number, bottom: number } }>} elements
 * @returns {Row[]}
 */
export function measureRows(elements) {
  const rows = [];
  for (const element of Array.from(elements ?? [])) {
    const id = element.getAttribute("data-message-id");
    if (!id) continue;
    const rect = element.getBoundingClientRect();
    rows.push({ id, top: rect.top, bottom: rect.bottom });
  }
  return rows;
}

/**
 * @typedef {{ id: string, title: string, count: number, current: boolean }} UnreadRow
 * @typedef {{ kind: "one", id: string, current: boolean, text: string, rows: UnreadRow[] }
 *   | { kind: "many", text: string, rows: UnreadRow[] }} UnreadElsewhere
 */

/**
 * What the panel says about unread replies in conversations other than the one on screen.
 * The one on screen is read by looking at it, so it is not repeated here.
 * @param {{ total: number, conversations: UnreadRow[] } | undefined} unread
 * @param {string | null} shownId
 * @returns {UnreadElsewhere | null}
 */
export function unreadElsewhere(unread, shownId) {
  const rows = (unread?.conversations ?? []).filter((row) => row.id !== shownId && row.count > 0);
  if (rows.length === 0) return null;
  if (rows.length === 1) {
    const [row] = rows;
    return { kind: "one", id: row.id, current: row.current, text: `New reply in “${row.title}”`, rows };
  }
  return { kind: "many", text: `New replies in ${rows.length} conversations`, rows };
}
