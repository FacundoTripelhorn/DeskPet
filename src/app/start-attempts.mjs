import { resolve } from "node:path";
import { ContextKind } from "./context-kind.mjs";

/**
 * The folder each conversation's start attempt was made in. A conversation records its context
 * only once its Cursor session exists; until then (connecting, failed, retried) this keeps the
 * folder it tried to start in, so it is shown and retried there whatever the order of focus
 * changes and failures. The controller's draft folder is never rewritten to show it.
 */

/**
 * @typedef {import("./general-chat.mjs").StartContext} StartContext
 * @typedef {{ kind: string, directory: string | null, label: string }} ShownContext
 */

export class StartAttempts {
  constructor() {
    /** @type {WeakMap<object, StartContext>} */
    this.byRuntime = new WeakMap();
  }

  /**
   * Bind a start attempt's context to its runtime. A runtime keeps its first attempt's context:
   * a retry starts in the same folder.
   * @param {object} runtime
   * @param {StartContext} context
   */
  begin(runtime, context) {
    if (!this.byRuntime.has(runtime)) this.byRuntime.set(runtime, context);
  }

  /**
   * @param {object | null | undefined} runtime
   * @returns {StartContext | null}
   */
  contextOf(runtime) {
    return runtime ? this.byRuntime.get(runtime) ?? null : null;
  }

  /**
   * The attempt's context as the panel shows it, or null when the runtime never tried to start.
   * @param {object | null | undefined} runtime
   * @returns {ShownContext | null}
   */
  shownContextOf(runtime) {
    const context = this.contextOf(runtime);
    if (!context) return null;
    const project = context.kind === ContextKind.PROJECT;
    return { kind: project ? ContextKind.PROJECT : ContextKind.GENERAL, directory: project ? resolve(context.cwd) : null, label: context.label };
  }
}
