# Dinosaurio — First DeskPet character

Dinosaurio is the first DeskPet character, an adult male golden/orange cat inspired by the creator's real cat.

## Visual direction

- Completely golden/orange fur, with darker orange shading.
- **No white fur anywhere**: no white chest, muzzle, paws, or tail tip.
- Green eyes and a blue collar.
- Original pixel art. It is not a copy of a copyrighted character.
- Adult cat proportions: four legs, expressive ears, a natural tail, and feline postures.
- A recognizable silhouette at the desktop size, drawn with a limited palette and hard pixels.

The approved concept sheet is a pose and palette reference. It is not a sprite sheet. `scripts/render-dinosaurio.mjs` traces each pose from that sheet, quantizes it to the sampled golden-orange palette, scales every pose to one cat size, and saves transparent 296×199 PNGs. Do not crop the sheet's background, labels, or blur into a frame.

## Sprites and playback

Frames live in `src/pet/sprites/dinosaurio/`. Sequences, durations, and loop flags live in `src/pet/catalog.mjs`. The player in `src/pet/player.mjs` chooses a clip. React draws the current frame to a canvas and does not rerender on every frame.

Agent state stays `idle`, `working`, `waiting`, `completed`, or `error`. That mapping is still `src/app/pet-state.mjs`. Visual behavior is separate:

- Idle rests, breathes, blinks, flicks an ear, and moves the tail. Between idle loops the pet may walk, stretch, groom, or sleep.
- Working shows the cat at a small computer. It plays only while the agent state is working.
- Waiting sits attentive, ears up.
- Completed plays once, then returns to idle visuals. The agent state stays completed until the next session event.
- Error keeps a slow frustrated loop so the pose does not freeze.

`prefers-reduced-motion: reduce` holds the first frame of the current clip.

The desktop window shows each frame at 1× with nearest-neighbor scaling. Every pose is already normalized to one cat size, so the window does not enlarge the frames again. The panel mark uses the same 1×. Frame changes do not resize the window.

## How to add an animation

1. Add or adjust a source box in `scripts/render-dinosaurio.mjs`. Keep the shared 296×199 canvas, the ground line, and the palette sampled from the sheet. No white fur, no text baked into the frame, and no extra empty margin beyond the shared anchor.
2. Run `node scripts/render-dinosaurio.mjs`. It writes the PNGs and the preview sheets.
3. Register the frames in `src/pet/catalog.mjs` with a per-frame duration in milliseconds and `loop: true` or `loop: false`.
4. If the clip is a rest behavior, add its name to `REST_BEHAVIORS` in that order: idle, groom, stretch, walk, sleep. Do not put `working` there.
5. If it should answer an agent state, point `clipForAgent` at it. Do not change `petAnimationForEvent` unless the session event itself changes.
6. Import the new PNG from `src/renderer/sprite-urls.ts`.
7. Run `npm test`. The sprite tests check dimensions, missing files, the palette, and that the computer pixels stay on the working frames.
