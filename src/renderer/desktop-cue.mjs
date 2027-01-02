import { PanelPhase } from "../app/pet-state.mjs";
import { PetAnimation, Scene } from "../pet/catalog.mjs";
import { connectionNotice, isThinking } from "./connection.mjs";

const Notice = Object.freeze({ MISSING: "cli-missing", LOGIN: "login-required" });

/**
 * Add a short reaction only when it belongs to the conversation on display.
 * The aggregate state already accounts for background work, alerts and the picker.
 * @param {import("./types").Snapshot | null | undefined} snapshot
 * @returns {string | null}
 */
export function desktopCue(snapshot) {
  if (!snapshot) return null;
  const { pet, phase, panelOpen, viewing } = snapshot;
  if (pet === PetAnimation.WORKING && phase === PanelPhase.WORKING && isThinking(snapshot)) return Scene.THINK;
  if (pet !== PetAnimation.ATTENTIVE && pet !== PetAnimation.IDLE) return null;
  if (viewing) return null;
  if (snapshot.checkingCursor) return Scene.INSPECT;
  const notice = connectionNotice(snapshot);
  if (notice?.kind === Notice.MISSING) return Scene.NOT_FOUND;
  if (notice?.kind === Notice.LOGIN) return Scene.KEY;
  if (notice) return null;
  if (phase === PanelPhase.CANCELLED) return Scene.STOP;
  if (panelOpen && phase === PanelPhase.IDLE && !snapshot.messages.length && !snapshot.conversation.live) return Scene.HELLO;
  return null;
}
