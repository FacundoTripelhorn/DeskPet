# Known non-bugs

Behaviour that looks wrong but is intended. Before "fixing" something on this
list, ask. The reasons are in `docs/design.md` unless an entry says otherwise.

## Cursor's requests are rejected, and its reads are not

- **What you see:** Cursor asks to edit a file and DeskPet rejects it without
  asking; yet the agent reads files, even outside the project folder.
- **Why it is intended:** only a command Cursor described exactly can be
  allowed, once, by the person. Everything else is rejected. Reads and
  searches never ask, so DeskPet cannot see or stop them; the folder is the
  ACP working directory, not a sandbox.
- **Do not:** auto-approve anything, select `allow-always`, or describe the
  folder as a boundary.

## A second message waits instead of steering

- **What you see:** a message sent while a reply runs is queued, not sent.
- **Why it is intended:** mid-turn steering was never verified with Cursor.
  A cancelled or failed turn does not start the waiting message either.
- **Do not:** send a second `session/prompt` during a turn.

## Esc and clicking away do not stop a reply

- **What you see:** closing the Quick Bubble or the panel leaves the reply
  running.
- **Why it is intended:** dismissing is presentation only; **Stop** is the
  explicit way to cancel.
- **Do not:** cancel the turn on Esc, blur or close.

## A saved conversation is read-only

- **What you see:** an old conversation from History cannot be typed into.
- **Why it is intended:** showing DeskPet's copy does not restore Cursor's
  context. Only **Continue in Cursor** (`session/load`) makes it live, and it
  is refused while an earlier Cursor process might still hold the session.
- **Do not:** send into a saved conversation, or reuse its session id in a
  new one.

## A turn is not cut off after three minutes

- **What you see:** a long turn keeps running past the 180 s timeout.
- **Why it is intended:** it is an idle timeout. Real session events reset
  it; silence reports a stall and keeps the session. Cancel stops a turn.
- **Do not:** turn it into a total-time limit, or kill `agent acp` on it.

## Error messages are generic

- **What you see:** "Could not start a Cursor conversation." instead of
  Cursor's own error text, and logs with only a failure kind and a code such
  as `ENOENT`.
- **Why it is intended:** free-form text from Cursor, the launcher or the OS
  can name files, folders or accounts, and no pattern removes them reliably.
- **Do not:** forward or log `error.message` from those sources.

## The pet window is much bigger than Dinosaurio

- **What you see:** a transparent window about 428 × 705 DIP around a small
  cat, reaching past screen edges.
- **Why it is intended:** resizing the window when a bubble opened made
  Windows show a stale frame, so Dinosaurio jumped. The window has one size
  for every bubble state and is click-through where nothing is drawn.
- **Do not:** resize or move the window when a bubble opens or closes.

## A covered Dinosaurio counts as shown

- **What you see:** with another window covering him, the summon shortcut
  hides him first; the second press brings him back.
- **Why it is intended:** Windows has no supported way to ask whether a
  window is covered.
- **Do not:** poll the z-order or loop on always-on-top.

## Quick triage

| Observation | Likely cause | Action |
|---|---|---|
| Visual tests fail on Linux or macOS | Baselines are Windows renderings | Expected; run them on Windows |
| A conversation file is missing from History but still on disk | It is over 32 MB, or damaged and moved aside as `.corrupt` | Expected; it is never deleted |
| A new conversation's first message, or **Continue in Cursor**, is refused with "2 of 2 Cursor sessions are running"; for a new conversation the panel says it in the at-capacity note under the header | Two sessions are live, the limit (`SHIPPED_MAX_LIVE_SESSIONS`) | Expected; unsent text stays in the composer. End one in History (Active now); nothing is ended to make room (`docs/interface.md` 6.15) |
| A new conversation's first message is refused with "{title} already has a Cursor session in {folder}" | Another live conversation holds that folder, or another folder in the same Git work tree | Expected (one writer per project); unsent text stays in the composer. End that session, or ask in General |
| Continue in Cursor is refused after a crash | A recorded Cursor process could not be confirmed stopped | Expected; restart DeskPet, or follow `docs/design.md`, "Agent processes" |
| `agent acp` keeps running after stdin closes | Cursor does not exit on EOF | Expected; the guard and `dispose()` end it |
