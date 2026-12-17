import { systemPreferences } from "electron";
import type { DeskPetController } from "../app/controller.mjs";
import { summaryPet } from "../app/controller-snapshot.mjs";
import { RESTING } from "../app/pet-state.mjs";
import { setWalkFacing } from "../app/pet-walking.mjs";
import { PetWalk } from "../desktop/pet-walk.mjs";
import type { PetPresence } from "../desktop/presence.mjs";
import { PetAnimation } from "../pet/catalog.mjs";

/** Windows' "Show animations" off, or reduced motion elsewhere: he does not walk. */
function prefersReducedMotion(): boolean {
  return systemPreferences.getAnimationSettings().prefersReducedMotion;
}

/**
 * Starts Dinosaurio's short walks (src/desktop/pet-walk.mjs). He walks only while the setting is
 * on, he is shown, undocked and resting, and nothing is open beside him; any change ends a walk.
 */
export function startPetWalking(controller: DeskPetController, presence: PetPresence): PetWalk {
  const canWalk = (): boolean => {
    if (!controller.prefs.settings.petWalks || prefersReducedMotion()) return false;
    if (presence.isHidden() || presence.docked || presence.bubble || presence.quick) return false;
    if (controller.panelOpen || controller.quickBubbleOpen) return false;
    const pet: string = summaryPet(controller);
    return pet === PetAnimation.WALKING || RESTING.has(pet);
  };
  const walk = new PetWalk({
    presence,
    canWalk,
    onFacing: (facing) => setWalkFacing(controller, facing),
    onMoved: (cat) => controller.movePet(cat),
  });
  walk.start();
  return walk;
}
