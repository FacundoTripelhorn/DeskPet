# Dinosaurio — First DeskPet character

Dinosaurio is the first DeskPet character, an adult male golden/orange cat inspired by the creator's real cat.

## Visual direction

- Completely golden/orange fur, with darker orange shading.
- **No white fur anywhere**: no white chest, muzzle, paws, or tail tip.
- Yellow eyes and a blue collar with a teal tag.
- Original pixel art. It is not a copy of a copyrighted character.
- Adult cat proportions: four legs, expressive ears, a natural tail, and feline postures.
- A recognizable silhouette at the desktop size.

The approved art is the Hearth Balloon cat in `docs/design/dinosaurio/`: its frames, faces, provenance, rendering rule and state table are in `docs/interface.md` section 7. Do not redraw the cat; a new pose starts from those files.


## Reviewing drawings

Run `node scripts/review-dinosaurio.mjs` and open `dist/Dinosaurio.html` in a browser. Choose a scene, step through the drawings or change playback speed. The page works offline. It reads design sources, includes proposals and shows a sample permission badge. It never starts a session or changes the app's assets.

The review sequence table in `src/pet/review-catalog.mjs` adds the candidate drawings to the existing catalog for tests and review. Its ten live portraits use the status names from `LiveStatus`. The desktop player accepts cues for a new draft, a Cursor check, missing CLI, sign-in, thinking and cancellation only if the corresponding clip is available. Work, alerts and the folder picker keep priority. Only the shipping catalog goes into the app.

## Sprites and playback

At display time the desktop, portraits and tray use the yellow iris palette from `src/pet/eye-palette.mjs`. The source PNGs keep their original ramp. The 2× bounds in `src/pet/eye-regions.mjs` keep the palette off scene props.

The app ships that approved art. `scripts/build-dinosaurio.mjs` copies it into the app:

- `src/pet/sprites/dinosaurio/<frame>@2x.png` is the approved 2× file, unchanged, and `<frame>.png` is the 1× frame made from it by a 2×2 average on premultiplied alpha. Only the frames the catalog plays are shipped.
- `src/pet/portraits/` holds the six faces at the header (58×52), row (30×27), bubble (26×23) and tray (24×22) sizes, each at 1× and @2x, plus the tray icon at 16, 20 and 32 px. The working row alone has a seventh portrait, with his head above the laptop.
- It writes the standard and retina frame tables in `src/renderer/`, their index and portraits in `src/renderer/sprite-urls.ts`, and the tray table in `src/main/tray-icons.ts`.

It stops if any file it would ship is not `approved` in `docs/design/dinosaurio/manifest.json`.

Sequences, durations, `loop` and `loopFrom` live in `src/pet/catalog.mjs`. The player in `src/pet/player.mjs` chooses a clip. React draws the current frame to a canvas and does not rerender on every frame. Display scale changes repaint the current pose without resetting the timer or replaying a finished action. A once-per-second check of the visible window’s pixel ratio covers monitor changes that do not deliver a resolution event, even on a static pose.

The pet animates only from real events (`src/app/pet-state.mjs`):

| Pet state | When | Clip |
|---|---|---|
| idle | nothing is happening | rest: lying on the cushion and blinking; after a long rest he grooms, plays with yarn, eats, stretches or naps |
| attentive | idle while the panel or the Quick Bubble is open | sitting, looking at you, blinking, with a small gesture now and then |
| connecting | a conversation is setting up its agent | head side to side under a filling Wi-Fi sign |
| history | reading a saved chat in an otherwise idle panel | he retrieves a card from a filing cabinet once and watches the panel |
| folder | the folder picker is open | he jumps into the box once, then searches and peeks out with a folder |
| walking | idle, away from an edge | six poses at 1,120 ms per cycle |
| running | an occasional longer trip | twelve poses at 660 ms per cycle |
| working | the agent is running a turn | typing on the laptop |
| waiting | a command waits for your answer | a silent meow with a single live permission badge, then sitting attentive |
| completed | a turn finished | a check bubble and sparkles once, then history, attentive or rest according to the open surface |
| stalled | a run has gone quiet | lying down, batting an hourglass |
| disconnected | the agent process is gone | he breaks a cable with its plug still in the power strip, then reacts to the broken ends |
| error | a run failed | beside a bobbing warning sign |

### Idle pacing

He should feel like an adult cat: mostly resting, rarely doing something, never frantic. `src/pet/idle-schedule.mjs` decides when, from the ranges in `IdlePacing` (`src/pet/catalog.mjs`), drawn again each time:

- **Rest:** 45 to 120 seconds on the cushion before one behaviour (`REST_BEHAVIORS`, by weight): groom, play with yarn, eat, stretch, or a nap. Then a new rest.
- **Nap:** he lies down, sleeps 6 to 12 breaths, then wakes (lie 4, lie 3). He stretches after about 35% of naps and returns to rest.
- **Attentive:** 8 to 20 seconds of looking at you between small gestures (`ACCENTS`): a glance aside, a tilt, eyes closed, a look up.
- Neither a behaviour nor a gesture comes twice in a row.

Time is the length of the loops he has played, not the clock, so tests step it exactly and it pauses when the player does. Any agent state change interrupts pacing at once and starts each rest over.

### Walking

While resting with nothing open, he may travel 80 to 240 DIP along his row every 3 to 8 minutes. The main process picks the direction with room and keeps his body in the work area. On trips of at least 160 DIP, one in five draws selects a run. Both gaits respect **Let Dinosaurio take short walks** and Windows reduced motion. A click, drag, open surface or agent event interrupts the trip.

Returning from a trip or the folder picker does not replay a celebration that already finished.

The walk keeps the original four drawings in order, inserting 5 and 6 before 4. A walk covers 36 DIP in twelve moves per cycle. A run covers 80 DIP in eight. The timer in `src/desktop/pet-walk.mjs` derives its delay from the duration of the entire clip. The snapshot carries the gait and direction together. The renderer mirrors both the pixels and the badge anchor for travel to the left.

With `prefers-reduced-motion: reduce`, the player holds the clip’s `still` index or the first frame and never arms a timer. The folder, cable and filing cabinet use their outcome as the still. With motion enabled, `loopFrom` skips the initial jump and the cable break on subsequent passes.

The desktop canvas is 208×109 CSS pixels. It draws the 1× frame below a device pixel ratio of 1.5 and the 2× frame from there, scaled to the canvas with smoothing on (rendering rule A, `docs/interface.md` 7.1). The backing store is the frame size times the device pixel ratio, so the window size does not change between frames or ratios.

Faces use a canvas at their exact display size, with the source chosen by `srcset` (1×, 2×). The panel header follows the status tone, live rows in History follow their own state, saved rows stay neutral, and the tray shows the surprised face while something needs you.

## How to add an animation

1. Add the new frames to `docs/design/dinosaurio/frames/` at 2× (416×218), on the shared ground line, and list them in `manifest.json`. They stay `proposed` until the owner approves them; then set them to `approved`.
2. Register the frames in `src/pet/catalog.mjs` with a per-frame duration in milliseconds, `loop`, and `loopFrom` if the loop should skip an intro.
3. If the clip is a rest behavior or an attentive gesture, add it to `REST_BEHAVIORS` or `ACCENTS` with a weight. If it answers a pet state, add the state to `PetAnimation` and map the real event to it in `src/app/pet-state.mjs`.
4. Run `node scripts/build-dinosaurio.mjs`. It writes the frames and import tables.
5. Run `npm test`. The sprite tests check that every shipped file is the approved art or built from it, ground contact, flight heights, the eyes and collar, and that the laptop shows only while working.
