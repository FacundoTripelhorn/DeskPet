# Dinosaurio — First DeskPet character

Dinosaurio is the first DeskPet character, an adult male golden/orange cat inspired by the creator's real cat.

## Visual direction

- Completely golden/orange fur, with darker orange shading.
- **No white fur anywhere**: no white chest, muzzle, paws, or tail tip.
- Green eyes and a blue collar with a teal tag.
- Original pixel art. It is not a copy of a copyrighted character.
- Adult cat proportions: four legs, expressive ears, a natural tail, and feline postures.
- A recognizable silhouette at the desktop size.

The approved art is the Hearth Balloon cat in `docs/design/dinosaurio/`: its frames, faces, provenance, rendering rule and state table are in `docs/interface.md` section 7. Do not redraw the cat; a new pose starts from those files.


## Sprites and playback

The app ships that approved art. `scripts/build-dinosaurio.mjs` copies it into the app:

- `src/pet/sprites/dinosaurio/<frame>@2x.png` is the approved 2× file, unchanged, and `<frame>.png` is the 1× frame made from it by a 2×2 average on premultiplied alpha. Only the frames the catalog plays are shipped.
- `src/pet/portraits/` holds the six faces at the header (58×52), row (30×27), bubble (26×23) and tray (24×22) sizes, each at 1× and @2x, plus the tray icon at 16, 20 and 32 px.
- It writes `src/renderer/sprite-urls.ts` and `src/main/tray-icons.ts`, the import tables for those files.

It stops if any file it would ship is not `approved` in `docs/design/dinosaurio/manifest.json`.

Sequences, durations, `loop` and `loopFrom` live in `src/pet/catalog.mjs`. The player in `src/pet/player.mjs` chooses a clip. React draws the current frame to a canvas and does not rerender on every frame.

The pet animates only from real events (`src/app/pet-state.mjs`):

| Pet state | When | Clip |
|---|---|---|
| idle | nothing is happening | rest: lying on the cushion and blinking; after a long rest he grooms, stretches or naps |
| attentive | idle while the panel or the Quick Bubble is open | sitting, looking at you, blinking, with a small gesture now and then |
| connecting | a conversation is setting up its agent | head side to side under a filling Wi-Fi sign |
| folder | the folder picker is open | in a cardboard box, peeking out with a folder in his mouth, ducking back in to look for another |
| working | the agent is running a turn | typing on the laptop |
| waiting | a command waits for your answer | a silent meow with "!", then sitting attentive |
| completed | a turn finished | a check bubble and sparkles, once, then rest |
| stalled | a run has gone quiet | lying down, batting an hourglass |
| disconnected | the agent process is gone | next to a plug pulled out of a power strip |
| error | a run failed | beside a bobbing warning sign |

### Idle pacing

He should feel like an adult cat: mostly resting, rarely doing something, never frantic. `src/pet/idle-schedule.mjs` decides when, from the ranges in `IdlePacing` (`src/pet/catalog.mjs`), drawn again each time:

- **Rest:** 45 to 120 seconds on the cushion before one behaviour (`REST_BEHAVIORS`, by weight): groom, stretch, or a nap. Then a new rest.
- **Nap:** he lies down, sleeps 6 to 12 breaths, then wakes (lie 4, lie 3) and rests again.
- **Attentive:** 8 to 20 seconds of looking at you between small gestures (`ACCENTS`): a glance aside, a tilt, eyes closed, a look up.
- Neither a behaviour nor a gesture comes twice in a row.

Time is the length of the loops he has played, not the clock, so tests step it exactly and it pauses when the player does. Any agent state change interrupts pacing at once and starts each rest over.

### Walking

Now and then, while he is only resting, he gets up and walks a little way left or right at his own height (`src/desktop/pet-walk.mjs`, in the main process). It waits 3 to 8 minutes between walks, picks 80 to 240 DIP toward the side with room, and moves the window one DIP at a time, keeping his body box inside the work area. Each walk frame lasts 420 ms, and in that time he moves as far as his planted paws do (`PAW_SHIFT`, 5 DIP), about 12 DIP a second, so his feet stay put on the ground instead of sliding. If the walk art changes, measure the paws again. The snapshot says he is walking and which way he faces; the pet page plays walk 1 to 4 and draws them mirrored when he goes left, with the badge anchor taken from the mirrored pixels. Anything that needs him ends the walk on its next step. The **Let Dinosaurio take short walks** setting and Windows' reduced animations turn it off.

Every state animates at least a little. `prefers-reduced-motion: reduce` holds the first frame of the current clip.

The desktop canvas is 208×109 CSS pixels. It draws the 1× frame below a device pixel ratio of 1.5 and the 2× frame from there, scaled to the canvas with smoothing on (rendering rule A, `docs/interface.md` 7.1). The backing store is the frame size times the device pixel ratio, so the window size does not change between frames or ratios.

Faces are images at their exact size, chosen with `srcset` (1×, 2×). The panel header follows the status tone, live rows in History follow their own state, saved rows stay neutral, and the tray shows the surprised face while something needs you.

## How to add an animation

1. Add the new frames to `docs/design/dinosaurio/frames/` at 2× (416×218), on the shared ground line, and list them in `manifest.json`. They stay `proposed` until the owner approves them; then set them to `approved`.
2. Register the frames in `src/pet/catalog.mjs` with a per-frame duration in milliseconds, `loop`, and `loopFrom` if the loop should skip an intro.
3. If the clip is a rest behavior or an attentive gesture, add it to `REST_BEHAVIORS` or `ACCENTS` with a weight. If it answers a pet state, add the state to `PetAnimation` and map the real event to it in `src/app/pet-state.mjs`.
4. Run `node scripts/build-dinosaurio.mjs`. It writes the frames and both import tables.
5. Run `npm test`. The sprite tests check that every shipped file is the approved art or built from it, the shared ground line, the eyes and collar, and that the laptop shows only while working.
