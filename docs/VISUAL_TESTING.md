# DeskPet — Visual Regression Testing

Issue #58. The suite in `tests/visual` renders DeskPet's real panel and Quick Bubble in Electron on Windows, compares them with reviewed screenshots, and checks the layout by measurement. It does not start Cursor, need a login, or use a network.

## Run it on Windows

```powershell
npm install
npm run test:visual
```

`npm run test:visual` builds the app (`dist/`) and runs every spec. It takes about a minute and a half. Test windows open far off screen, so nothing appears on the desktop and the mouse and keyboard stay free.

To run part of the suite, pass Playwright arguments after `--`:

```powershell
npm run test:visual -- panel-approval          # one spec file
npm run test:visual -- -g "Quick Bubble"       # tests by title
```

The suite is skipped on other systems: the baselines are Windows renderings.

## When a test fails

A failing run exits with code 1 and leaves these in `tests/visual/test-results/<test>/`:

- `<name>-expected.png`, `<name>-actual.png` and `<name>-diff.png` for a screenshot mismatch;
- `trace.zip`, a recording of the test with DOM snapshots;
- `error-context.md`, the failure as text.

```powershell
npx playwright show-report tests/visual/playwright-report     # side-by-side images with a slider
npx playwright show-trace tests/visual/test-results/<test>/trace.zip
```

In GitHub Actions the **Visual regression** job of the Windows workflow uploads both folders as the `visual-test-results` artifact when it fails. Download it from the run's summary page and open `playwright-report/index.html`.

A layout assertion failure names the element and its measured box, for example `Send is not cut off (it is {…}, visible {…})` followed by the ancestors that clip it.

## Changing the UI on purpose

Baselines live in `tests/visual/__screenshots__/win32/` and are committed.

1. Run `npm run test:visual` and look at the diff images. Confirm that every difference is one you meant.
2. Run `npm run test:visual:update` to rewrite the baselines that changed. To limit it to some specs, give Playwright's update mode first: `npm run test:visual:update -- changed <spec>`. For a new screenshot that has no baseline yet, use `npm run test:visual:update -- missing <spec>`, which writes only the missing baselines. `--update-snapshots` takes an optional mode (`all`, `changed`, `missing`, `none`, `default`), so a spec name right after `--` is read as the mode and refused.
3. Open each rewritten PNG and check it. `git status` lists them.
4. Commit the images with the UI change. The pull request shows old and new side by side.

CI never writes a baseline. With `CI` set, a missing or different baseline fails, and the Playwright config refuses to load if it is given `--update-snapshots`.

If CI renders differently from your machine, the reviewed source for the new baseline is the `-actual.png` in the CI artifact. Review it and commit it. Do not raise the tolerance.

## How it works

```
tests/visual/
  harness/main.mjs        test-only Electron entrypoint
  harness/contract.mjs    production's CSP, webPreferences and IPC routes, as data
  harness/harness-boundary.test.mjs   checks the two files above against src/ (part of npm test)
  fixtures/               typed Snapshot builders, fictional content; live rows use LiveStatus
  support/app.ts          Playwright fixture: one harness process and profile per test
  support/layout.ts       layout assertions
  specs/                  the scenarios
  __screenshots__/win32/  reviewed baselines
```

Playwright starts Electron on `tests/visual/harness/main.mjs`, not on `dist/main.cjs`. The harness opens one production page per test and hands it a fixture `Snapshot`.

**The same as the shipping app**

- The built renderer (`dist/renderer/panel.html`, `pet.html`): production React components and `styles.css`, with the bundled fonts.
- The built preloads (`dist/preload-panel.cjs`, `dist/preload-pet.cjs`) and their `window.deskpetPanel` / `window.deskpetPet` API. Nothing is added to them.
- `createRendererTrust` from `src/desktop/renderer-trust.mjs`. Every channel checks the sender (window and entrypoint) before it answers.
- The content security policy, `contextIsolation`, `sandbox`, the denied permission requests, the `window.open` and navigation guards.
- Window sizes and the placement of the panel tail and the Quick Bubble, from `src/desktop/geometry.mjs`.

**Different, on purpose**

- There is no `DeskPetController`, Cursor adapter, conversation store, tray, global shortcut or single-instance lock. The harness imports only `electron`, `node:fs`, `node:os`, `node:path`, `node:url`, the geometry and renderer-trust modules and its own contract. It has no way to start a process.
- Every IPC call is answered with `{ ok: true, snapshot }` and recorded. Clicking Allow once, Send or Remove in a test changes nothing. Specs assert that no such call was made.
- Windows are ordinary windows (not always-on-top, not click-through), placed off screen.
- Any request outside `dist/renderer` is cancelled and recorded. A test fails if the page asked for one.
- The profile must be a `deskpet-visual-*` folder inside the system temp folder. Otherwise the harness exits with code 2 before it creates a window.
- The harness exits by itself after five minutes, in case its test runner is gone.

Production reads the first snapshot from a controller. The harness receives it from the test through Playwright's main-process evaluation, which is the debugging connection of the process the test started. The page still gets it on the production `deskpet:snapshot` channel.

The real startup path in `src/main/index.ts` was not used because it always builds a controller and a conversation store on the real profile. Making that safe for fixtures would have needed a switch inside the shipping app.

### What keeps it out of the shipping app

- `scripts/bundle.mjs` and Vite build only `src/`. Nothing in `src/` or the build scripts refers to `tests/visual`. `package.json` still starts `dist/main.cjs`, and Playwright is a development dependency.
- No environment variable or flag changes what the shipping app does. The harness is a different entry file that only a test run starts.
- `harness-boundary.test.mjs` runs in `npm test` and fails if the copied CSP, `webPreferences`, panel size or IPC route table drift from `src/main/index.ts`, if the harness gains an import, if a handler stops checking its sender, or if a preload gains a snapshot-injection API.
- `specs/harness-isolation.spec.ts` checks at run time that the page has no Node globals and only the production bridge, that the CSP blocks inline script and network requests, that the profile is the temporary one, that the harness's only child processes are Electron's own, and that the harness refuses a profile it was not given by the suite.

### Cleanup

Each test creates its own temp profile and harness process. Afterwards the fixture closes the app, ends the process tree by PID if it did not exit, removes the profile, and then asserts that both are gone. This runs when the test fails too. The CI job ends with a step that fails if any harness process or profile folder was left.

## Determinism

| Varies between machines | Pinned by |
| --- | --- |
| Display size and taskbar | A synthetic 1920×1040 work area given to main's geometry functions |
| Scale factor, colour profile | `--force-device-scale-factor=1`, `--force-color-profile=srgb` |
| GPU, ClearType | `--disable-gpu`, `--disable-lcd-text` (software rendering, grayscale text) |
| Theme | Each test sets light or dark; the harness sets `nativeTheme.themeSource` |
| Fonts | The app's bundled Figtree; tests wait for `document.fonts.ready` and check the face loaded |
| Locale, time zone | `en-US`, `UTC` |
| Time ("2 min ago") | The page clock is fixed at 2026-03-12 15:00 UTC before the renderer loads |
| Animation | `prefers-reduced-motion: reduce` before the renderer loads; screenshots also disable animations |
| IDs | Fixtures build valid, fixed IDs from a counter |
| Pointer, focus | Windows are off screen; specs park the pointer after a click |
| Occluded or unfocused windows | Occlusion tracking and background throttling are off |

Every page asserts this environment after it loads, so a machine that cannot provide it fails with the difference, not with a blurry diff.

Tests wait on conditions (an element, the fonts, two animation frames). There are no fixed sleeps.

Screenshots compare with `threshold: 0.05` and `maxDiffPixels: 0`. Playwright's default threshold of 0.2 does not see DeskPet's faint hairlines move; `specs/regression-canary.spec.ts` fails if the comparison is ever loosened that far. Tests run one at a time with no retries.

## What is covered

54 tests in twelve spec files, 28 baselines. `npx playwright test -c tests/visual/playwright.config.ts --list` lists the tests without running them; the baselines are the PNG files in `tests/visual/__screenshots__/win32/`.

| Scenario | Spec | States | Tests | Baselines |
| --- | --- | --- | --- | --- |
| A. Empty panel | `panel-empty` | Empty General chat (day), keyboard focus on header controls, first-run welcome (night) | 3 | 3 |
| B. Conversation | `panel-conversation` | Finished exchange with long text, code and a table (day, three scroll positions); streaming reply with tool steps and a queued message (night). Following a streaming reply: keyboard navigation into older messages, the wheel back to the bottom, a wheel scroll over a focused Copy button, a manual scroll during late tool steps | 6 | 4 |
| C. Permission request | `panel-approval` | Approval card with a long command (day); the 380×420 minimum panel (night). A compact approval above a long queued message; a new oversized approval taking focus from Copy; following after an answered approval goes away (Allow once, Deny) and after an oversized one is answered | 7 | 3 |
| D. History and Settings | `panel-history-settings` | Eight conversations with long titles, badges and the remove confirmation (day); Settings with diagnostics (night) | 2 | 5 |
| E. Quick Bubble | `quick-bubble` | Short exchange with the unread banner (day); long streaming reply (night). The message box neither scrolls its placeholder while a reply runs nor loses its focus ring | 4 | 2 |
| F. Several live conversations | `panel-active-now`, `pet-active-now` | Two concurrent project conversations: Active now at 2/2 with its rows, statuses and capacity chip (day); switching A → B → A with each conversation's own messages and draft; 1/2 behind a draft; no group with only the shown conversation live; focus-first End session, idle and over a running reply (day), with Keep, Stop and end, closing on a state change, and Escape; a background "Needs you" strip. Pet window: Quick Bubble drafts per conversation across A → B → A; a request in another conversation as the generic Quick Bubble banner and as the desktop bubble on a closed pet (day), each opening it through Review | 7 + 3 | 3 + 2 |
| G. The shown conversation's actions | `panel-header-end-session` | The header's Conversation actions menu over a working conversation (day): opening it, Esc back to its button, the keyboard, the same End session confirmation as Active now (closing on a state change, Stop and end, from over History); no menu for a draft or a starting conversation, and one for a working conversation. The composer's New chat during a reply opens a draft without asking, also while the only live conversation replies. History beside Active now: a live conversation is not repeated under Other conversations (day), and keeps its row when Active now is hidden | 6 | 2 |
| H. Notes under the panel header | `panel-attention` | Concurrent conversations: the at-capacity note on a refused draft (day), keeping its text, with Show opening Active now, and going once a slot is free; the attention strip for one Failed background conversation (day) and one Disconnected, named by title and folder, Open showing it, not announced again once seen; several (day) with Show opening History; the Couldn't start note with Dismiss on the conversation on screen (day), which drops its unsent text; a background Couldn't start row with Open and no Dismiss | 7 | 4 |
| I. Continue in Cursor beside a reply | `panel-continue` | A saved conversation over a working one: Continue is enabled and asks to restore only that conversation; a restore refused at capacity keeps the saved view with its reason and Try again; only main's own reason (no Continue) or the restore already in flight (its note replaces Continue, never asking to wait for the reply) holds it back | 3 | — |
| Canary | `regression-canary` | A 2 px shift and a changed line colour must fail the comparison (against `panel-empty-day.png`); clipping, overflow and overlap must fail the layout helpers | 3 | — |
| Isolation | `harness-isolation` | The checks listed above | 3 | — |

Layout assertions (`support/layout.ts`), used alongside every screenshot:

- `expectFullyVisible`: the element has a size, is not clipped by any scrolling or clipping ancestor or by the window, and is not covered at its centre.
- `expectInside`, `expectInViewport`: an element stays inside its container or the window.
- `expectWithinWidth`: rows of a scrolling list stay within its left and right edges.
- `expectNoHorizontalOverflow`: `scrollWidth` does not exceed `clientWidth`.
- `expectNoScrollbars`, `expectScrollsVertically`: scrolling happens where it should and nowhere else.
- `expectNoOverlap`: named controls do not intersect.
- `tabTo`, `expectFocusRing`: keyboard focus reaches a control and shows the 2 px `--dp-state` ring, unclipped. The ring is read once the outline's transitions have ended: under reduced motion `tokens.css` gives every property a 0.01 ms transition, which only starts at the next frame, so a read straight after the key press can still see the unfocused outline (`support/focus-ring.mjs`).

Specs select by role and accessible name where the UI has one, and by the component's own class otherwise.

## Findings from the initial suite (follow-up #61)

These five defects were discovered by PR #60's Playwright harness and were intentionally not changed in the test-infrastructure PR. **Issue #61 / PR #62** contains the focused production fixes and regression tests; the descriptions below are retained as the historical reproductions.

1. **Quick Bubble message box while a reply runs.** With Stop and Queue showing, the box is 125 px wide. The placeholder "Add another message…" wraps to two lines in a one-line box, which then shows a vertical scrollbar. Visible in `quick-bubble-working-night.png`. Pinned by an expected-failure test in `quick-bubble.spec.ts`.
2. **Quick Bubble message box has no focus ring.** `styles.css` sets `.qb-entry textarea:focus-visible { outline: none }`. `docs/interface.md` section 10 asks for the ring on every interactive element. This may be intended. Pinned by an expected-failure test.
3. **Markdown table region is 1 px too wide.** `.dp-table-scroll` is `width: 100%` plus its borders, so it ends 2 px right of its sibling blocks and 1 px outside the reply. Nothing is visibly cut. The conversation spec allows exactly this 1 px and names the reason.
4. **Chat can open above the newest text.** When the panel shows a running reply that has tool steps (on open, or on return from History or Settings), the step list expands after the chat has scrolled to the bottom. The chat ends up 112 px above the bottom and stops following the reply. Seen in the harness through production code; not yet reproduced in the running app. The working-conversation spec scrolls to the bottom itself before it measures.
5. **Stream caret beside the Copy button.** While a reply with steps streams, the caret is drawn after the step list and touches the Copy button. Visible in `panel-conversation-working-night.png`.

The Quick Bubble placeholder and focus-ring tests are now ordinary assertions, not expected failures. The chat-following, caret spacing and table width have explicit regression checks. PR #62 updates the three affected golden screenshots from Windows CI after visual review; visual CI continues to reject unapproved image changes.

## Not covered yet

- Display scales of 125 % and 150 %, and Windows high-contrast mode.
- The desktop speech bubble and the pet's badge, except the "Needs you · in another conversation" bubble and its "!" badge (scenario F).
- The History rename field, context menus, connection and error notices, and a saved conversation opened read-only.
- Hover states. The pointer is kept away so they cannot leak into a capture.
- Always-on-top, click-through, dragging and real-display placement. The harness uses ordinary windows; `src/desktop` unit tests cover the geometry.
- Anything that needs a real Cursor session (Issue #59).
