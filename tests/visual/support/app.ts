/**
 * Playwright fixture for the visual suite: one isolated Electron harness per test.
 *
 * Each test gets its own process and its own temporary profile folder, both removed afterwards,
 * whether the test passed or not. See tests/visual/harness/main.mjs for what the process is.
 */
import { _electron as electron, expect, test as base, type ElectronApplication, type Page } from "@playwright/test";
import { execFile, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PanelShellLayout, PetLayout, Snapshot } from "../../../src/renderer/types";
import { FIXED_NOW } from "../fixtures/snapshots";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..", "..", "..");
const HARNESS_MAIN = path.join(ROOT, "tests", "visual", "harness", "main.mjs");
/** Must match `USER_DATA_PREFIX` in the harness, which refuses any other profile. */
const PROFILE_PREFIX = "deskpet-visual-";

export type Surface = "panel" | "pet";
export type Theme = "light" | "dark";
export interface Rect { x: number; y: number; width: number; height: number }

/**
 * The synthetic display the windows are laid out for. The real screen does not matter: main's
 * own geometry functions get these numbers, so sizes and placement are the same on every machine.
 * A 1920x1080 display with a 40 px taskbar, and Dinosaurio at his first-run spot, bottom right.
 */
export const DISPLAY: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
export const CAT = { x: 1668, y: 895 };
/** A work area so short that the panel takes its minimum height, 420 (docs/interface.md, section 2). */
export const COMPACT_DISPLAY: Rect = { x: 0, y: 0, width: 1920, height: 436 };
export const COMPACT_CAT = { x: 1668, y: 300 };

/**
 * Chromium switches that take the machine out of the picture.
 * - One device pixel per DIP and sRGB, whatever the monitor is.
 * - Software rasterization and grayscale text, so the GPU, its driver and the ClearType tuning
 *   of the machine do not change glyph pixels.
 * - No occlusion tracking or backgrounding: a covered or unfocused test window still paints.
 *
 * Reduced motion is not a switch here: Electron ignores `--force-prefers-reduced-motion`, so each
 * page is given the preference before it loads (see `open` below). With it Dinosaurio holds his
 * first frame and CSS animations end at once, so every capture is a static state
 * (docs/interface.md, section 9).
 */
const CHROMIUM_SWITCHES = [
  "--force-device-scale-factor=1",
  "--force-color-profile=srgb",
  "--disable-gpu",
  "--disable-lcd-text",
  "--disable-features=CalculateNativeWinOcclusion",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--lang=en-US",
];

/** What `harness.open` reports back from the main process. */
export interface OpenInfo {
  surface: Surface;
  url: string;
  requested: { width: number; height: number };
  content: { width: number; height: number };
  layout: { panelShell?: PanelShellLayout; petLayout?: PetLayout } | null;
}

export interface IpcCall { channel: string; payload: unknown }

export interface HarnessState {
  profile: string;
  rejectedSenders: string[];
  blockedRequests: string[];
  problems: string[];
  windows: Surface[];
}

interface HarnessApi {
  open(options: { surface: Surface; snapshot: Snapshot; theme: Theme; workArea: Rect; cat: { x: number; y: number }; docked?: boolean }): OpenInfo;
  load(surface: Surface): void;
  setSnapshot(snapshot: Snapshot): void;
  present(): void;
  calls(): IpcCall[];
  state(): HarnessState;
}

declare global {
  // Defined by tests/visual/harness/main.mjs in the Electron main process only.
  var __deskpetVisualHarness: HarnessApi;
}

export interface OpenOptions {
  workArea?: Rect;
  cat?: { x: number; y: number };
  /** The panel only: docked to the work area's edge nearest the cat, as main docks it. */
  docked?: boolean;
}

export interface VisualApp {
  /** Open the conversation panel on a fixture and wait until it is laid out and painted. */
  openPanel(snapshot: Snapshot, options?: OpenOptions): Promise<Page>;
  /** Open the pet window (Dinosaurio and his bubbles) on a fixture. */
  openPet(snapshot: Snapshot, options?: OpenOptions): Promise<Page>;
  /** Replace the fixture, as a controller change would. */
  setSnapshot(snapshot: Snapshot): Promise<void>;
  /** Every IPC call the page made. The harness answered each one and did nothing. */
  calls(): Promise<IpcCall[]>;
  /** Calls that would have changed something in the real app (not snapshots or view reports). */
  actions(): Promise<IpcCall[]>;
  state(): Promise<HarnessState>;
  /** What the last `open` reported: the window's size and the layout main computed for it. */
  info(): OpenInfo;
  /** The test expects the harness to refuse something (a blocked request, an untrusted sender). */
  expectRefusals(): void;
  readonly app: ElectronApplication;
  readonly profile: string;
  readonly theme: Theme;
}

/** Reports a page makes about what it shows. They never change a conversation. */
const PASSIVE_CHANNELS = new Set([
  "deskpet:get-snapshot",
  "deskpet:panel-draft",
  "deskpet:approval-presented",
  "deskpet:set-passthrough",
  "deskpet:mark-seen",
  "deskpet:quick-mark-seen",
]);

/** The harness gets none of the caller's DeskPet, Cursor or Node switches. */
function harnessEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (/^(DESKPET_|CURSOR_|ELECTRON_|NODE_OPTIONS$)/i.test(name)) continue;
    env[name] = value;
  }
  env.TZ = "UTC";
  return env;
}

function run(file: string, args: string[]): Promise<void> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true }, () => resolve());
  });
}

/** Close the harness; if it does not exit, end its process tree. Never throws. */
async function closeApp(app: ElectronApplication): Promise<void> {
  const child = app.process();
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), 10_000);
  });
  const outcome = await Promise.race([app.close().then(() => "closed" as const, () => "failed" as const), gaveUp]);
  clearTimeout(timer);
  if (outcome === "closed" && (child.exitCode !== null || child.signalCode !== null)) return;
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // By PID, with its own children. Never by image name: other Electron apps must not be touched.
    if (process.platform === "win32") await run("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
    else child.kill("SIGKILL");
  }
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
}

/** Layout and fonts have settled: every declared face is done loading and two frames have painted. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await document.fonts.ready;
  });
}

/** The page really is in the environment the baselines were made in. Fails with the difference. */
async function expectEnvironment(page: Page, theme: Theme, size: { width: number; height: number }): Promise<void> {
  const environment = await page.evaluate(() => ({
    devicePixelRatio: window.devicePixelRatio,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    forcedColors: matchMedia("(forced-colors: active)").matches,
    language: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: Date.now(),
    figtree: [...document.fonts].some((face) => face.family.replace(/["']/g, "") === "Figtree" && face.status === "loaded"),
    unfinishedFonts: [...document.fonts].filter((face) => face.status === "loading" || face.status === "error").map((face) => `${face.family} ${face.weight} ${face.status}`),
  }));
  expect(environment, "the page must render in the pinned environment").toEqual({
    devicePixelRatio: 1,
    viewport: size,
    dark: theme === "dark",
    reducedMotion: true,
    forcedColors: false,
    language: "en-US",
    timeZone: "UTC",
    now: FIXED_NOW,
    figtree: true,
    unfinishedFonts: [],
  });
}

export const test = base.extend<{ theme: Theme; visual: VisualApp }>({
  theme: ["light", { option: true }],

  visual: async ({ theme }, use, testInfo) => {
    testInfo.skip(process.platform !== "win32", "The visual baselines are rendered on Windows.");

    const profile = await mkdtemp(path.join(tmpdir(), PROFILE_PREFIX));
    let app: ElectronApplication | null = null;
    let lastInfo: OpenInfo | null = null;
    let refusalsExpected = false;
    const pageErrors: string[] = [];
    let finalState: HarnessState | null = null;
    let child: ChildProcess | null = null;

    try {
      app = await electron.launch({
        args: [...CHROMIUM_SWITCHES, `--user-data-dir=${profile}`, HARNESS_MAIN],
        cwd: ROOT,
        env: harnessEnvironment(),
        locale: "en-US",
        timezoneId: "UTC",
        colorScheme: theme,
        timeout: 30_000,
      });
      const launched = app;
      await launched.context().tracing.start({ screenshots: true, snapshots: true });

      const open = async (surface: Surface, snapshot: Snapshot, options: OpenOptions = {}): Promise<Page> => {
        const [page, info] = await Promise.all([
          launched.waitForEvent("window"),
          launched.evaluate((_electron, input) => globalThis.__deskpetVisualHarness.open(input), {
            surface,
            snapshot,
            theme,
            workArea: options.workArea ?? DISPLAY,
            cat: options.cat ?? CAT,
            docked: options.docked === true,
          }),
        ]);
        lastInfo = info;
        page.on("pageerror", (error) => pageErrors.push(error.message));
        // Pinned while the window is still blank, so the renderer never sees another value.
        // The clock is a fixed instant; timers keep running, so React and the app's own delays work.
        await page.clock.setFixedTime(FIXED_NOW);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await launched.evaluate((_electron, target) => globalThis.__deskpetVisualHarness.load(target), surface);
        await page.waitForURL(info.url);
        await page.waitForLoadState("load");
        expect(info.content, "the window has the size main's geometry asked for").toEqual(info.requested);

        if (surface === "panel") {
          await expect(page.locator(".panel-card .panel-header")).toBeVisible();
        } else {
          await expect(page.locator(".pet-stage canvas.dino")).toBeVisible();
          // Dinosaurio is drawn once his sprite frames have decoded.
          await expect.poll(() => page.locator("canvas.dino").evaluate((canvas: HTMLCanvasElement) => {
            const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
            if (!pixels) return 0;
            let opaque = 0;
            for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 24) opaque += 1;
            return opaque;
          }), { message: "Dinosaurio's frame is drawn" }).toBeGreaterThan(1000);
        }
        // Main sent the snapshot and the layout when the page loaded, before React listened for
        // the panel's tail and before the fonts were in. Once both are true it sends them again,
        // as the app's next snapshot would, so what follows the newest text is measured with the
        // real fonts.
        await settle(page);
        await launched.evaluate(() => globalThis.__deskpetVisualHarness.present());
        // The shell main sent is drawn: a floating panel's tail, or a docked panel's square edge.
        if (surface === "panel") await expect(page.locator(options.docked ? ".panel-docked" : ".panel-tail")).toBeVisible();
        await settle(page);
        await expectEnvironment(page, theme, info.requested);
        return page;
      };

      const calls = () => launched.evaluate(() => globalThis.__deskpetVisualHarness.calls());

      await use({
        openPanel: (snapshot, options) => open("panel", snapshot, options),
        openPet: (snapshot, options) => open("pet", snapshot, options),
        setSnapshot: async (snapshot) => {
          await launched.evaluate((_electron, next) => globalThis.__deskpetVisualHarness.setSnapshot(next), snapshot);
        },
        calls,
        actions: async () => (await calls()).filter((call) => !PASSIVE_CHANNELS.has(call.channel)),
        state: () => launched.evaluate(() => globalThis.__deskpetVisualHarness.state()),
        info: () => {
          if (!lastInfo) throw new Error("No window has been opened yet.");
          return lastInfo;
        },
        expectRefusals: () => {
          refusalsExpected = true;
        },
        app: launched,
        profile,
        theme,
      });

      finalState = await launched.evaluate(() => globalThis.__deskpetVisualHarness.state()).catch(() => null);
    } finally {
      if (app) {
        child = app.process();
        const failed = testInfo.status !== testInfo.expectedStatus;
        const tracePath = testInfo.outputPath("trace.zip");
        try {
          if (failed) {
            await app.context().tracing.stop({ path: tracePath });
            await testInfo.attach("trace", { path: tracePath, contentType: "application/zip" });
          } else {
            await app.context().tracing.stop();
          }
        } catch {
          // A harness that died takes its trace with it; the failure itself is already reported.
        }
        await closeApp(app);
      }
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }

    // After cleanup, so a failed check here never leaves a process or a profile behind.
    if (child) expect(child.exitCode !== null || child.signalCode !== null, "the harness process has exited").toBe(true);
    expect(existsSync(profile), "the temporary profile was removed").toBe(false);
    expect(pageErrors, "the page raised no uncaught error").toEqual([]);
    if (finalState) {
      expect(finalState.problems, "the harness reported no problem").toEqual([]);
      if (!refusalsExpected) {
        expect(finalState.blockedRequests, "the page asked for nothing outside its own files").toEqual([]);
        expect(finalState.rejectedSenders, "every IPC call came from a trusted window").toEqual([]);
      }
    }
  },
});

export { expect };
