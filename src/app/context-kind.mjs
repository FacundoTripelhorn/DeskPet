/**
 * The two kinds of conversation context: a project folder, or DeskPet's General chat.
 * Pure, with no Node imports, so the main process and the renderer share one name for each.
 */
export const ContextKind = Object.freeze({ PROJECT: "project", GENERAL: "general" });
