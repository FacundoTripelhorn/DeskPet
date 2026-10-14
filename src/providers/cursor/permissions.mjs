const CARRIER_KEYS = ["rawInput", "input", "arguments"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u202a-\u202e]/;

function own(value, key) {
  return Object.hasOwn(value, key);
}

function unwrapOnce(value) {
  const text = String(value).replace(/^\uFEFF/, "").trim();
  if (text.length < 2) return text;
  const open = text[0];
  const close = text.at(-1);
  if ((open === "`" && close === "`") || (open === "'" && close === "'") || (open === '"' && close === '"')) {
    return text.slice(1, -1).trim();
  }
  return text;
}

/**
 * `git` or `git.exe`, bare or under a safe absolute path.
 * Relative paths and shell metacharacters are rejected.
 */
function isSafeGitExecutable(command) {
  if (typeof command !== "string" || command.length === 0 || command.length > 260) return false;
  if (/\s/.test(command) || CONTROL_CHARS.test(command)) return false;
  const base = command.replace(/^.*[\\/]/, "");
  if (base !== "git" && !/^git\.exe$/i.test(base)) return false;
  const prefix = command.slice(0, command.length - base.length);
  if (prefix === "") return true;
  return /^(?:[A-Za-z]:\\(?:[A-Za-z0-9._-]+\\)+|\/(?:[A-Za-z0-9._-]+\/)+|\\(?:[A-Za-z0-9._-]+\\)+)$/.test(prefix);
}

function isExactGitStatusText(value) {
  if (typeof value !== "string") return false;
  const text = unwrapOnce(value);
  if (text.length === 0 || text.length > 300 || CONTROL_CHARS.test(text)) return false;
  const parts = text.split(" ");
  if (parts.length !== 3) return false;
  if (parts[1] !== "status" || parts[2] !== "--short") return false;
  return isSafeGitExecutable(parts[0]);
}

function isGitStatusArgv(command, args) {
  if (!isSafeGitExecutable(command)) return false;
  if (!Array.isArray(args) || args.length !== 2) return false;
  if (args.some((entry) => typeof entry !== "string" || CONTROL_CHARS.test(entry))) return false;
  return args[0] === "status" && args[1] === "--short";
}

function parseCarrierString(value, found) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  if (trimmed.length > 4000) {
    found.invalid = true;
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      found.invalid = true;
      return null;
    }
    return parsed;
  } catch {
    found.invalid = true;
    return null;
  }
}

function absorbCommands(value, found, depth) {
  if (found.invalid || depth > 4 || value == null) return;
  if (typeof value === "string") {
    const parsed = parseCarrierString(value, found);
    if (parsed) absorbCommands(parsed, found, depth + 1);
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    found.invalid = true;
    return;
  }

  const command = own(value, "command") ? value.command : own(value, "cmd") ? value.cmd : undefined;
  const hasArgs = own(value, "args") || own(value, "argv");
  const args = own(value, "args") ? value.args : own(value, "argv") ? value.argv : undefined;
  if (command !== undefined || hasArgs) {
    if (typeof command === "string" && !hasArgs) found.commands.push(command);
    else if (typeof command === "string" && Array.isArray(args) && args.every((entry) => typeof entry === "string")) {
      found.argv.push([command, args]);
    } else found.invalid = true;
  }

  for (const key of CARRIER_KEYS) {
    if (!own(value, key) || value[key] == null) continue;
    absorbCommands(value[key], found, depth + 1);
  }
}

function inspectCommands(source) {
  const found = { argv: [], commands: [], invalid: false };
  if (source != null) absorbCommands(source, found, 0);
  const count = found.argv.length + found.commands.length;
  const ok = !found.invalid
    && count > 0
    && found.argv.every(([command, args]) => isGitStatusArgv(command, args))
    && found.commands.every((command) => isExactGitStatusText(command));
  return { present: found.invalid || count > 0, ok };
}

/**
 * Remember structured tool input so a later permission request can be checked
 * against the command Cursor actually emitted. Titles are stored only as a veto.
 */
export function rememberToolCall(store, update) {
  if (!update || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return;
  if (typeof update.toolCallId !== "string" || update.toolCallId.length === 0) return;
  const prev = store.get(update.toolCallId) ?? {
    rawInput: null,
    kind: "",
    title: "",
    conflict: false,
    serialized: "",
    hasCommand: false,
  };
  if (update.rawInput != null) {
    let serialized = "";
    try {
      serialized = JSON.stringify(update.rawInput);
    } catch {
      prev.conflict = true;
      serialized = "";
    }
    if (prev.hasCommand && serialized !== prev.serialized) prev.conflict = true;
    if (serialized) {
      prev.rawInput = update.rawInput;
      prev.serialized = serialized;
      prev.hasCommand = true;
    }
  }
  if (typeof update.kind === "string" && update.kind) {
    if (prev.kind && prev.kind !== update.kind) prev.conflict = true;
    prev.kind = update.kind;
  }
  if (typeof update.title === "string") prev.title = update.title;
  store.set(update.toolCallId, prev);
}

/**
 * True only when a structured command field is exactly `git status --short`.
 * A title never authorizes. When it is present it can only reject.
 * `observed` is the earlier tool_call with the same id, not a title lookup.
 */
export function isUnambiguousGitStatus(params, observed) {
  if (observed?.conflict === true) return false;
  const tool = params?.toolCall ?? params ?? {};
  const direct = inspectCommands(tool);
  const prior = observed?.hasCommand || observed?.rawInput != null
    ? inspectCommands({ rawInput: observed.rawInput })
    : { present: false, ok: false };
  if (direct.present && !direct.ok) return false;
  if (prior.present && !prior.ok) return false;
  if (!direct.ok && !prior.ok) return false;

  const requestKind = typeof tool.kind === "string" ? tool.kind : "";
  const observedKind = typeof observed?.kind === "string" ? observed.kind : "";
  if (requestKind && observedKind && requestKind !== observedKind) return false;
  const kind = requestKind || observedKind;
  if (kind !== "execute") return false;

  const title = typeof tool.title === "string" ? tool.title : "";
  if (title && !isExactGitStatusText(title)) return false;
  return true;
}

function permissionOption(options, kind) {
  if (!Array.isArray(options)) return null;
  return options.find((option) => option?.kind === kind && typeof option.optionId === "string" && option.optionId.length > 0) ?? null;
}

/**
 * Conservative decision for a real `session/request_permission`.
 * Never selects allow-always. A missing reject option cancels the turn.
 * A tool update that never asked for permission is not treated as approved.
 * Authorization requires a verified command, never a title by itself.
 */
export function decidePermission(params, policy = {}, observed) {
  if (policy.cancelRequested === true) {
    return { outcome: { outcome: "cancelled" }, decision: "cancelled" };
  }

  const options = Array.isArray(params?.options) ? params.options : [];
  const allowOption = permissionOption(options, "allow_once");
  const rejectOption = permissionOption(options, "reject_once") ?? permissionOption(options, "reject_always");

  if (
    policy.allowGitStatusOnce === true
    && policy.gitStatusUsed !== true
    && allowOption
    && isUnambiguousGitStatus(params, observed)
  ) {
    return { outcome: { outcome: "selected", optionId: allowOption.optionId }, decision: "allow-once" };
  }

  if (rejectOption) {
    return { outcome: { outcome: "selected", optionId: rejectOption.optionId }, decision: "reject" };
  }

  return { outcome: { outcome: "cancelled" }, decision: "cancelled-no-reject-option", alsoCancel: true };
}
