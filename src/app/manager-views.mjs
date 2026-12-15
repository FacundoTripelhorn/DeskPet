/**
 * The session manager declares only the narrow shapes it reads of a runtime and its adapter;
 * the controller holds the app's own classes. These convert between the two views of one object.
 */

/**
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {import("./conversation-runtime.mjs").RuntimeAdapter} RuntimeAdapter
 * @typedef {import("./session-manager.mjs").ManagedRuntime} ManagedRuntime
 */

/** @param {ConversationRuntime} runtime @returns {ManagedRuntime} */
export function asManaged(runtime) {
  return /** @type {ManagedRuntime} */ (/** @type {unknown} */ (runtime));
}

/**
 * A runtime the manager, or a failed start, holds, as the app's class.
 * @param {ManagedRuntime | import("./failed-starts.mjs").StartRuntime} runtime
 * @returns {ConversationRuntime}
 */
export function asApp(runtime) {
  return /** @type {ConversationRuntime} */ (/** @type {unknown} */ (runtime));
}

/** @param {unknown} adapter an adapter the manager attached @returns {RuntimeAdapter} */
export function asAdapter(adapter) {
  return /** @type {RuntimeAdapter} */ (adapter);
}
