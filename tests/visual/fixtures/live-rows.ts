/**
 * Live rows in the fixtures carry only statuses the app can publish. `Snapshot` types a row's
 * status with the values of `LiveStatus`, the main process's own names, so a status that
 * `runtimeRowStatus` never returns fails the type check. The fixtures build their rows from
 * `LiveStatus` itself.
 */
import { LiveStatus } from "../../../src/app/live-status.mjs";
import type { LiveConversation, LiveStatusValue, Snapshot } from "../../../src/renderer/types";

export { LiveStatus };
export type { LiveStatusValue };

/** A live row of a fixture snapshot. */
export type FixtureLiveRow = LiveConversation;

/** A fixture snapshot. */
export type FixtureSnapshot = Snapshot;
