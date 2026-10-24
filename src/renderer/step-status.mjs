/** Human-readable descriptions for observed normalized tool statuses. */
export function stepLabel(status) {
  switch (status) {
    case "in_progress": return "Running";
    case "completed": return "Done";
    case "denied": return "Denied";
    case "allowed": return "You allowed it";
    case "expired": return "Expired";
    case "error": return "Error";
    case "cancelled": return "Cancelled";
    default: return "Updated";
  }
}

export function stepSymbol(status) {
  if (status === "completed" || status === "allowed") return "✓";
  if (status === "denied" || status === "error" || status === "cancelled" || status === "expired") return "×";
  return "·";
}
