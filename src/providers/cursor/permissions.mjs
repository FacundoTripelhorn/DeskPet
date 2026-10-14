function leafCommandName(command) {
  return String(command).replace(/^.*[\\/]/, "").toLowerCase();
}

function isGitStatusArgv(command, args) {
  const name = leafCommandName(command);
  return (name === "git" || name === "git.exe")
    && args.length === 2
    && args[0] === "status"
    && args[1] === "--short";
}

function isExactGitStatusText(value) {
  const normalized = value
    .trim()
    .replace(/\r/g, "")
    .replace(/^`+|`+$/g, "")
    .replace(/^['"]|['"]$/g, "")
    .trim();
  return /^(?:.*[\\/])?git(?:\.exe)?\s+status\s+--short$/i.test(normalized);
}

function collectExplicitCommands(value, found, depth = 0) {
  if (depth > 8 || value == null) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 4000) {
      try {
        collectExplicitCommands(JSON.parse(trimmed), found, depth + 1);
      } catch {
        // Titles and prose are not command fields.
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectExplicitCommands(entry, found, depth + 1);
    return;
  }
  if (typeof value !== "object") return;

  const command = value.command ?? value.cmd;
  const args = value.args ?? value.argv;
  if (typeof command === "string" && Array.isArray(args) && args.every((entry) => typeof entry === "string")) {
    found.argv.push([command, args]);
  } else if (typeof command === "string") {
    found.commands.push(command);
  }

  for (const [key, entry] of Object.entries(value)) {
    if (key === "_meta" || key === "title" || key === "command" || key === "cmd") continue;
    collectExplicitCommands(entry, found, depth + 1);
  }
}

/**
 * Allow only an unambiguous `git status --short`.
 * Explicit command fields decide. A title can decide only when no command field exists.
 */
export function isUnambiguousGitStatus(params) {
  const tool = params?.toolCall ?? params ?? {};
  const found = { argv: [], commands: [] };
  collectExplicitCommands(tool, found);

  const title = typeof tool.title === "string" ? tool.title : "";
  if (title && /\bgit\b|[;&|]/.test(title) && !isExactGitStatusText(title)) return false;

  if (found.argv.length > 0 || found.commands.length > 0) {
    return found.argv.every(([command, args]) => isGitStatusArgv(command, args))
      && found.commands.every((command) => isExactGitStatusText(command));
  }

  return title !== "" && isExactGitStatusText(title);
}

function permissionOption(options, kind) {
  if (!Array.isArray(options)) return null;
  return options.find((option) => option?.kind === kind) ?? null;
}

/**
 * Conservative decision for a real `session/request_permission`.
 * Never selects allow-always. A missing reject option cancels the turn.
 * A tool update that never asked for permission is not treated as approved.
 */
export function decidePermission(params, policy) {
  if (policy.cancelRequested) {
    return { outcome: { outcome: "cancelled" }, decision: "cancelled" };
  }

  const options = Array.isArray(params?.options) ? params.options : [];
  const allowOption = permissionOption(options, "allow_once") ?? options.find((option) => option?.optionId === "allow-once");
  const rejectOption = permissionOption(options, "reject_once")
    ?? permissionOption(options, "reject_always")
    ?? options.find((option) => option?.optionId === "reject-once");

  if (policy.allowGitStatusOnce && !policy.gitStatusUsed && isUnambiguousGitStatus(params) && allowOption) {
    return { outcome: { outcome: "selected", optionId: allowOption.optionId }, decision: "allow-once" };
  }

  if (rejectOption) {
    return { outcome: { outcome: "selected", optionId: rejectOption.optionId }, decision: "reject" };
  }

  return { outcome: { outcome: "cancelled" }, decision: "cancelled-no-reject-option", alsoCancel: true };
}
