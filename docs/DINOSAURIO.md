# Dinosaurio — First DeskPet character

Dinosaurio is the first DeskPet character, an adult male golden/orange cat inspired by the creator's real cat.

## Visual direction

- Completely golden/orange fur, with darker orange shading.
- **No white fur anywhere**: no white chest, muzzle, paws, or tail tip.
- Green eyes and a blue collar.
- Original pixel art. It is not a copy of a copyrighted character.
- Adult cat proportions: four legs, expressive ears, a natural tail, and feline postures.
- A recognizable silhouette at the desktop size, drawn with a limited palette and hard pixels.

The approved concept sheet is pixel art scaled by 2 and saved as JPEG. `scripts/render-dinosaurio.mjs` samples one color per 2×2 cell, drops the background, labels, borders, and JPEG fringe, and keeps the cat's shapes. Every pose then shares one scale and one ground line. The frames are transparent 208×109 PNGs. Do not redraw the cat, and do not ship the sheet's background or text.

## Sprites and playback

Frames live in `src/pet/sprites/dinosaurio/`. Sequences, durations, and loop flags live in `src/pet/catalog.mjs`. The player in `src/pet/player.mjs` chooses a clip. React draws the current frame to a canvas and does not rerender on every frame.

Agent state stays `idle`, `working`, `waiting`, `completed`, or `error`. That mapping is still `src/app/pet-state.mjs`. Visual behavior is separate:

- Idle plays the sheet's idle turn. Between idle loops the pet may walk, stretch, groom, look around, or sleep. Walk uses the three side-view frames. The rear view, which reads as legs and a tail, is not in the loop.
- Working shows the cat with the laptop on both frames. The second pose uses the sheet's other cat with the first pose's laptop flipped so the screen and keyboard face that cat. The screen prompt is mirrored with the flip so it still reads left to right. It plays only while the agent state is working.
- Waiting sits attentive. It plays only while the agent state is waiting.
- Completed plays the success pose once, then returns to idle visuals. The agent state stays completed until the next session event.
- Error holds the sheet's error pose. It plays only while the agent state is error.

`prefers-reduced-motion: reduce` holds the first frame of the current clip.

The desktop window shows each frame at 1× with nearest-neighbor scaling. Every pose is already normalized to one cat size, so the window does not enlarge the frames again. The panel mark uses the same 1×. Frame changes do not resize the window.

## How to add an animation

1. Add or adjust a panel in `scripts/render-dinosaurio.mjs`. Keep the 2× grid, the shared ground line, and colors sampled from the sheet. No neutral white fur, no text baked into the frame, and no extra empty margin beyond the shared anchor.
2. Run `node scripts/render-dinosaurio.mjs`. It writes the PNGs, `sprite-urls.ts`, and the preview sheets, and prints the shared frame size.
3. Register the frames in `src/pet/catalog.mjs` with a per-frame duration in milliseconds and `loop: true` or `loop: false`. Copy the printed frame size into `FRAME_WIDTH` and `FRAME_HEIGHT`.
4. If the clip is a rest behavior, add its name to `REST_BEHAVIORS` in that order: idle, groom, stretch, walk, sleep, look. Do not put `working` there.
5. If it should answer an agent state, point `clipForAgent` at it. Do not change `petAnimationForEvent` unless the session event itself changes.
6. Leave `src/renderer/sprite-urls.ts` to the renderer script, which rewrites it from the PNGs on disk.
7. Run `npm test`. The sprite tests check dimensions, missing files, the palette, and that the computer pixels stay on the working frames.
