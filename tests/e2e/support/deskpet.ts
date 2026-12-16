/**
 * Playwright fixture for the end-to-end suite: the real DeskPet app (dist/main.cjs, its preloads,
 * renderer and agent guard), with its own temporary profile, project folders and stand-in agent.
 *
 * Nothing in the app is replaced. The test drives the two windows as a person would; the only
 * thing it answers itself is the native folder dialog, which no test can click.
 */
import { _electron as electron, expect, test as base, type ElectronApplication, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALPHA_THRESHOLD } from "../../../src/pet/badge-anchor.mjs";
import { AGENT_DIR_ENV, canonical, endProcess, installFakeAgent, isRunning, runningAgents, until } from "./agents";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..", "..", "..");
const PROFILE_PREFIX = "deskpet-e2e-";
const PAGE = Object.freeze({ PET: "pet.html", PANEL: "panel.html" });
const PATH_VARIABLE = /^path$/i;
/** DeskPet, Cursor, Electron and Node switches of the caller never reach the app. */
const CALLER_SWITCHES = /^(DESKPET_|CURSOR_|ELECTRON_|NODE_OPTIONS$)/i;
const OPEN_ATTEMPTS = 5;
/** How long one click on Dinosaurio may take to show its result. */
const CLICK_RESULT_MS = 5_000;
const STATE_POLL_MS = 50;
/** What a click on Dinosaurio steps through: closed, then the Quick Bubble, then the panel, then closed. */
const Surface = Object.freeze({ CLOSED: "closed", BUBBLE: "bubble", PANEL: "panel" });
type SurfaceName = (typeof Surface)[keyof typeof Surface];
const NEXT_SURFACE: Record<SurfaceName, SurfaceName> = {
  [Surface.CLOSED]: Surface.BUBBLE,
  [Surface.BUBBLE]: Surface.PANEL,
  [Surface.PANEL]: Surface.CLOSED,
};
const QUICK_BUBBLE = ".quick-bubble";
const CAT_CANVAS = "canvas.dino";
/** How far around the clicked pixel the cat must be opaque too, so the next frame still covers it. */
const CLICK_MARGIN = 3;
const QUIT_MS = 15_000;

export interface Profile {
  /** Holds everything below; removed after the test. */
  root: string;
  userData: string;
  agentDir: string;
  bin: string;
}

export function createProfile(): Profile {
  const root = canonical(mkdtempSync(path.join(tmpdir(), PROFILE_PREFIX)));
  const profile = {
    root,
    userData: path.join(root, "user-data"),
    agentDir: path.join(root, "agents"),
    bin: path.join(root, "bin"),
  };
  mkdirSync(profile.agentDir);
  installFakeAgent(profile.bin);
  return profile;
}

/** A new, empty project folder in the profile. */
export function projectFolder(profile: Profile, name: string): string {
  const folder = path.join(profile.root, "projects", name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

function environment(profile: Profile): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || CALLER_SWITCHES.test(name) || PATH_VARIABLE.test(name)) continue;
    env[name] = value;
  }
  const callerPath = Object.entries(process.env).find(([name]) => PATH_VARIABLE.test(name))?.[1] ?? "";
  env.PATH = [profile.bin, callerPath].filter(Boolean).join(path.delimiter);
  env[AGENT_DIR_ENV] = profile.agentDir;
  return env;
}

async function windowFor(app: ElectronApplication, page: string): Promise<Page> {
  let found: Page | undefined;
  await until(() => {
    found = app.windows().find((window) => window.url().endsWith(page));
    return found !== undefined;
  }, `the ${page} window`);
  const window = found as Page;
  await window.waitForLoadState("domcontentloaded");
  return window;
}

export class DeskPet {
  /** Kept from launch: Playwright no longer gives it out once the app is closed. */
  readonly child: ChildProcess;

  /**
   * @param pid The main process's own PID. On Windows it is not the PID of the process Playwright
   *   started, so ending that one would leave DeskPet running.
   */
  constructor(readonly app: ElectronApplication, readonly pet: Page, readonly panel: Page, readonly pid: number) {
    this.child = app.process();
  }

  static async launch(profile: Profile): Promise<DeskPet> {
    const app = await electron.launch({
      args: [ROOT, `--user-data-dir=${profile.userData}`, "--lang=en-US"],
      cwd: ROOT,
      env: environment(profile),
    });
    const [pet, panel] = await Promise.all([windowFor(app, PAGE.PET), windowFor(app, PAGE.PANEL)]);
    const pid = await app.evaluate(() => process.pid);
    return new DeskPet(app, pet, panel, pid);
  }

  panelVisible(): Promise<boolean> {
    return this.app.evaluate(({ BrowserWindow }, page) => BrowserWindow.getAllWindows()
      .some((window) => window.webContents.getURL().endsWith(page) && window.isVisible()), PAGE.PANEL);
  }

  /** Which surface a click on Dinosaurio would step from. */
  async surface(): Promise<SurfaceName> {
    if (await this.panelVisible()) return Surface.PANEL;
    return (await this.pet.locator(QUICK_BUBBLE).isVisible()) ? Surface.BUBBLE : Surface.CLOSED;
  }

  /** Whether the surface becomes `expected` within the click's time. Not reaching it is an answer, not a failure. */
  private async reaches(expected: SurfaceName): Promise<boolean> {
    const deadline = Date.now() + CLICK_RESULT_MS;
    while (Date.now() < deadline) {
      if ((await this.surface()) === expected) return true;
      await this.pet.waitForTimeout(STATE_POLL_MS);
    }
    return (await this.surface()) === expected;
  }

  /**
   * Click Dinosaurio until the panel shows. Each click steps closed, Quick Bubble, panel, closed, so
   * the helper clicks once, waits for that click's own result, and only then clicks again; a click
   * meant for a slow panel would close it. A person's click also gives the pet window the OS
   * focus, which the Quick Bubble needs to stay open; a synthetic click does not, so the helper
   * focuses the window first. The failure message lists the surfaces seen.
   */
  async openPanel(): Promise<void> {
    const seen: SurfaceName[] = [];
    for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt += 1) {
      const from = await this.surface();
      seen.push(from);
      if (from === Surface.PANEL) break;
      await this.focusPet();
      await this.clickCat();
      await this.reaches(NEXT_SURFACE[from]);
    }
    await expect.poll(() => this.panelVisible(), { message: `the panel opens (seen: ${seen.join(", ")})` }).toBe(true);
    const gotIt = this.panel.getByRole("button", { name: "Got it" });
    if (await gotIt.isVisible()) await gotIt.click();
  }

  /**
   * Click Dinosaurio himself. The pet page takes a click only on an opaque pixel of the cat, and
   * his frames change shape, so the middle of the canvas can be see-through. This clicks the
   * opaque pixel nearest the middle of the frame on screen now.
   */
  async clickCat(): Promise<void> {
    let point = await this.catPoint();
    const deadline = Date.now() + CLICK_RESULT_MS;
    // Right after launch the canvas can exist before its first sprite is drawn.
    while (!point && Date.now() < deadline) {
      await this.pet.waitForTimeout(STATE_POLL_MS);
      point = await this.catPoint();
    }
    if (!point) throw new Error("Dinosaurio has no opaque pixel to click.");
    await this.pet.mouse.click(point.x, point.y);
  }

  /** The point on screen of the opaque pixel to click, or null while nothing is drawn. */
  private catPoint(): Promise<{ x: number; y: number } | null> {
    return this.pet.locator(CAT_CANVAS).evaluate((element, { alpha, margin }) => {
      const canvas = element as HTMLCanvasElement;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      const opaque = (x: number, y: number) => x >= 0 && y >= 0 && x < canvas.width && y < canvas.height
        && data[(y * canvas.width + x) * 4 + 3] > alpha;
      const solid = (x: number, y: number) => {
        for (let dy = -margin; dy <= margin; dy += 1) {
          for (let dx = -margin; dx <= margin; dx += 1) if (!opaque(x + dx, y + dy)) return false;
        }
        return true;
      };
      const middle = { x: canvas.width / 2, y: canvas.height / 2 };
      let best: { x: number; y: number; score: number } | null = null;
      for (let y = 0; y < canvas.height; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) {
          if (!opaque(x, y)) continue;
          // A pixel deep inside the cat always beats one on his edge; then the nearest to the middle.
          const score = (solid(x, y) ? 0 : canvas.width * canvas.height * 4) + (x - middle.x) ** 2 + (y - middle.y) ** 2;
          if (!best || score < best.score) best = { x, y, score };
        }
      }
      if (!best) return null;
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + ((best.x + 0.5) * rect.width) / canvas.width,
        y: rect.top + ((best.y + 0.5) * rect.height) / canvas.height,
      };
    }, { alpha: ALPHA_THRESHOLD, margin: CLICK_MARGIN });
  }

  private focusPet(): Promise<void> {
    return this.app.evaluate(({ BrowserWindow }, page) => {
      BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith(page))?.focus();
    }, PAGE.PET);
  }

  /** Answer the next folder dialog with `folder`, then choose it from the context chip. */
  async chooseFolder(folder: string): Promise<void> {
    await this.app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog;
    }, folder);
    await this.panel.getByRole("button", { name: "Choose conversation context" }).click();
    await this.panel.getByRole("button", { name: /Open a project folder/ }).click();
    await expect(this.contextChip()).toContainText(path.basename(folder));
  }

  contextChip() {
    return this.panel.getByRole("button", { name: "Choose conversation context" });
  }

  composer() {
    return this.panel.getByRole("textbox", { name: "Message" });
  }

  async send(text: string): Promise<void> {
    await this.composer().fill(text);
    await this.composer().press("Enter");
  }

  /** Start a reply in a new conversation in `folder`. */
  async startIn(folder: string, text: string): Promise<void> {
    const newChat = this.panel.getByRole("button", { name: "New chat", exact: true });
    if (await newChat.isVisible()) await newChat.click();
    await this.chooseFolder(folder);
    await this.send(text);
  }

  /** The conversation on screen: its transcript, without the composer. */
  transcript() {
    return this.panel.locator(".panel-card");
  }

  async openHistory(): Promise<void> {
    const button = this.historyButton();
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
  }

  historyButton() {
    return this.panel.getByRole("button", { name: "History", exact: true });
  }

  /** The Active now row of the conversation whose first message is `title`. */
  activeRow(title: string) {
    return this.panel.locator(".active-now li.active-row").filter({ hasText: title });
  }

  /** Open a live conversation from History's Active now. */
  async switchTo(title: string): Promise<void> {
    await this.openHistory();
    await this.activeRow(title).locator(".history-open").click();
    await expect(this.historyButton()).toHaveAttribute("aria-expanded", "false");
    await expect(this.transcript()).toContainText(title);
  }

  exited(): boolean {
    return !isRunning(this.pid) && (this.child.exitCode !== null || this.child.signalCode !== null);
  }

  /**
   * Quit as the tray's Quit does, and wait for the process to exit. If DeskPet does not quit by
   * itself, it is ended by its PID and this fails: a forced end must never pass as a quit.
   */
  async quit(): Promise<void> {
    if (this.exited()) return;
    const exited = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
    const closing = this.app.close().then(() => null, (error: unknown) => error);
    const outcome = await Promise.race([closing, new Promise((resolve) => setTimeout(() => resolve("timeout"), QUIT_MS))]);
    const forced = !this.exited();
    if (forced) {
      endProcess(this.pid);
      if (this.child.pid !== undefined) endProcess(this.child.pid);
    }
    if (this.child.exitCode === null && this.child.signalCode === null) await exited;
    await until(() => !isRunning(this.pid), "DeskPet to exit");
    if (forced) {
      throw new Error(`DeskPet did not quit by itself (${outcome instanceof Error ? outcome.message : String(outcome)}); it was ended by its PID.`);
    }
  }
}

interface Fixtures {
  profile: Profile;
  deskpet: DeskPet;
}

/**
 * Each test gets its own profile and a running DeskPet. Afterwards DeskPet is quit (or ended, if it
 * does not quit), and any stand-in agent still running fails the test: quitting must end them all.
 */
export const test = base.extend<Fixtures>({
  profile: async ({}, use) => {
    const profile = createProfile();
    try {
      await use(profile);
    } finally {
      rmSync(profile.root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  deskpet: async ({ profile }, use) => {
    const deskpet = await DeskPet.launch(profile);
    try {
      await use(deskpet);
    } finally {
      await deskpet.quit();
      const left = await until(() => runningAgents(profile.agentDir).length === 0, "every agent to end").then(() => [], () => runningAgents(profile.agentDir));
      for (const agent of left) endProcess(agent.pid);
      expect(left, "quitting DeskPet ends every agent it started").toEqual([]);
    }
  },
});

export { expect };
