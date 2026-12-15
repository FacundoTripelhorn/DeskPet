/**
 * The two ways an ACP request fails, and the redaction every failure text goes through. A JSON-RPC
 * error object is the agent answering "no" (`rpcError`); an Error is the process or the pipe
 * failing (`transportError`), which says nothing about the request.
 */

/** @type {ReadonlyArray<readonly [RegExp, string]>} */
const SECRET_PATTERNS = Object.freeze([
  [/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]"],
  [/(api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2[REDACTED]"],
]);

/** @typedef {Error & { transportError?: boolean, rpcError?: boolean }} AcpFailure */

/** @param {unknown} value */
export function redact(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

/**
 * Mark an error as the process or pipe failing (exit, spawn failure, timeout),
 * as opposed to the agent answering a request with a JSON-RPC error.
 * @template T
 * @param {T} error
 * @returns {T}
 */
export function transportFailure(error) {
  if (error && typeof error === "object") Object.assign(error, { transportError: true });
  return error;
}

/** A redacted Error for a failed request, keeping which of the two kinds of failure it was. @param {unknown} error */
export function requestFailure(error) {
  const reason = error instanceof Error ? error.message : /** @type {{ message?: unknown } | null} */ (error)?.message;
  /** @type {AcpFailure} */
  const failure = new Error(redact(reason || JSON.stringify(error)));
  if (!(error instanceof Error)) failure.rpcError = true;
  else if (/** @type {AcpFailure} */ (error).transportError === true) failure.transportError = true;
  return failure;
}
