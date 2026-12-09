/**
 * Live rows in the fixtures carry only statuses the app can publish. `Snapshot` types a row's
 * status as a plain string, so the fixtures narrow it to the values of `LiveStatus`, the main
 * process's own names: a status that `runtimeRowStatus` never returns fails the type check.
 */
import { LiveStatus } from "../../../src/app/live-status.mjs";
import type { LiveConversation, Snapshot } from "../../../src/renderer/types";

export { LiveStatus };

/** One of the status words in `LiveStatus`. */
export type LiveStatusValue = (typeof LiveStatus)[keyof typeof LiveStatus];

/** A live row whose status is a `LiveStatus` value. */
export type FixtureLiveRow = Omit<LiveConversation, "status"> & { status: LiveStatusValue };

/** A `Snapshot` whose live rows all have a real status. It is still a `Snapshot`. */
export type FixtureSnapshot = Omit<Snapshot, "live"> & { live: FixtureLiveRow[] };
