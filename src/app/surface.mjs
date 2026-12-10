/**
 * The surfaces that show a conversation and may act on it: the panel and the pet window's Quick
 * Bubble. A session-targeted action names its surface, and the controller accepts it only for
 * the conversation that surface shows (`DeskPetController.shownConversation`).
 */
export const Surface = Object.freeze({
  PANEL: "panel",
  QUICK: "quick",
});
