# Dinosaurio — First DeskPet character

Dinosaurio is the first planned DeskPet character, inspired by the creator's real cat.

## Visual direction

- Completely blond/golden fur.
- **No white fur anywhere**: no white chest, muzzle, paws or tail tip.
- Original pixel-art character, with the charm and readability of classic virtual pets / creature-collecting games, **not a copy of a copyrighted character**.
- A recognizable silhouette, expressive face and readable animation at small sizes.
- It should feel alive and approachable, not like a generic window icon.

Use real reference photos when visual work begins; do not invent supposedly accurate markings.

## Future animation states

- idle
- working
- waiting / awaiting approval
- done
- error

Additional states can be added after real session events are supported.

## Scope boundary

**Do not draw or implement Dinosaurio during the Cursor ACP spike.** The first task is to prove an external process can control real Cursor Agent sessions with streaming, resume, cancellation and permission handling.

The character implementation comes later, with animations driven by verified normalized events.
