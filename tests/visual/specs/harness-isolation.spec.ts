import { execFile, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { emptyPanel, quickBubbleChat } from "../fixtures/snapshots";
import { expect, ROOT, test } from "../support/app";

/*
 * The harness shows fixtures; it must not be able to do anything else. These tests check, in the
 * running windows, the boundaries the visual tests rely on (docs/VISUAL_TESTING.md).
 */

const PANEL_API = [
  "getSnapshot", "onSnapshot", "onLayout",
];

/** The image names of a process's direct children, from Windows itself. */
function childProcessNames(pid: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${Math.trunc(pid)}" | ForEach-Object { $_.Name }`,
    ], { windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    });
  });
}

test.describe("harness isolation", () => {
  test("the panel page is sandboxed, has only the production bridge, and cannot reach a network", async ({ visual }) => {
    visual.expectRefusals();
    const page = await visual.openPanel(emptyPanel());

    const surface = await page.evaluate(() => {
      const scope = globalThis as Record<string, unknown>;
      return {
        node: [typeof scope.require, typeof scope.process, typeof scope.module, typeof scope.Buffer],
        harness: typeof scope.__deskpetVisualHarness,
        panelBridge: Object.keys((scope.deskpetPanel ?? {}) as object).sort(),
        petBridge: typeof scope.deskpetPet,
        bridgeIsFunctions: Object.values((scope.deskpetPanel ?? {}) as object).every((value) => typeof value === "function"),
      };
    });
    // No Node in the page (sandbox, context isolation), and no door to the harness.
    expect(surface.node).toEqual(["undefined", "undefined", "undefined", "undefined"]);
    expect(surface.harness).toBe("undefined");
    expect(surface.petBridge).toBe("undefined");
    // The bridge is the production preload's: functions only, and nothing that takes a snapshot.
    expect(surface.bridgeIsFunctions).toBe(true);
    for (const name of PANEL_API) expect(surface.panelBridge).toContain(name);
    expect(surface.panelBridge.filter((name) => /fixture|harness|inject|setSnapshot|test/i.test(name))).toEqual([]);

    // The production content security policy is in force: an injected script does not run, and
    // no request leaves the page (fetch and an image are both refused).
    const policy = await page.evaluate(async () => {
      const scope = window as unknown as { __deskpetProbeRan?: boolean };
      const violations: string[] = [];
      document.addEventListener("securitypolicyviolation", (event) => violations.push(event.effectiveDirective));
      const script = document.createElement("script");
      script.textContent = "window.__deskpetProbeRan = true";
      document.head.append(script);
      script.remove();
      const fetched = await fetch("https://example.test/deskpet-visual-probe").then(() => "loaded", () => "refused");
      const image = await new Promise<string>((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve("loaded");
        probe.onerror = () => resolve("refused");
        probe.src = "https://example.test/deskpet-visual-probe.png";
      });
      return { inlineScriptRan: scope.__deskpetProbeRan === true, fetched, image, violations: [...new Set(violations)].sort() };
    });
    expect(policy).toEqual({
      inlineScriptRan: false,
      fetched: "refused",
      image: "refused",
      violations: ["connect-src", "img-src", "script-src-elem"],
    });

    // Under the policy there is a second lock: the session cancels any request outside the built
    // renderer, even one the main process itself makes.
    const probe = "https://example.test/deskpet-visual-main-probe";
    const fromMain = await visual.app.evaluate(({ session }, url) => (
      session.defaultSession.fetch(url).then(() => "loaded", (error: Error) => error.message)
    ), probe);
    expect(fromMain).toContain("ERR_BLOCKED_BY_CLIENT");
    expect((await visual.state()).blockedRequests).toEqual([probe]);

    // The page cannot open a window or leave its own entrypoint.
    const url = page.url();
    const opened = await page.evaluate(() => window.open("https://example.test/") === null);
    expect(opened, "window.open is denied").toBe(true);
    await page.evaluate(() => { window.location.href = "https://example.test/"; });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(page.url(), "navigation away is prevented").toBe(url);
    expect(visual.app.windows().length).toBe(1);

    const state = await visual.state();
    expect(state.rejectedSenders).toEqual([]);
    expect(state.windows).toEqual(["panel"]);
  });

  test("the pet page is sandboxed too, on a temporary profile, with no process but Electron's own", async ({ visual }) => {
    const page = await visual.openPet(quickBubbleChat());
    // The production pet preload ran: its bridge, and only its bridge, is in the page; no Node.
    expect(await page.evaluate(() => {
      const scope = globalThis as Record<string, unknown>;
      return [typeof scope.deskpetPet, typeof scope.deskpetPanel, typeof scope.__deskpetVisualHarness, typeof scope.require, typeof scope.process];
    })).toEqual(["object", "undefined", "undefined", "undefined", "undefined"]);
    const main = await visual.app.evaluate(({ app, BrowserWindow, session }) => {
      const [win] = BrowserWindow.getAllWindows();
      return {
        userData: app.getPath("userData"),
        sessionData: app.getPath("sessionData"),
        storagePath: session.defaultSession.storagePath,
        alwaysOnTop: win.isAlwaysOnTop(),
      };
    });

    // The profile is this test's own temporary folder, not DeskPet's.
    const profile = realpathSync.native(visual.profile);
    expect(realpathSync.native(main.userData)).toBe(profile);
    expect(realpathSync.native(main.sessionData)).toBe(profile);
    expect(main.storagePath === null || realpathSync.native(main.storagePath).startsWith(profile)).toBe(true);
    expect(path.dirname(profile)).toBe(realpathSync.native(tmpdir()));
    expect(path.basename(profile).startsWith("deskpet-visual-")).toBe(true);
    const appData = process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming");
    expect(profile.toLowerCase().startsWith(appData.toLowerCase())).toBe(false);

    expect(main.alwaysOnTop).toBe(false);
    // The harness started nothing but Electron's own helper processes: no `agent acp`, no shell.
    const children = await childProcessNames(visual.app.process().pid!);
    expect(children.length, "Electron's helper processes were listed").toBeGreaterThan(0);
    expect(children.filter((name) => name.toLowerCase() !== "electron.exe")).toEqual([]);

    // The pet page called nothing that changes a conversation, and DeskPet wrote no data of its own.
    expect(await visual.actions()).toEqual([]);
    const written = await readdir(visual.profile);
    expect(written.filter((name) => /conversation|history|deskpet|settings\.json|preferences\.json/i.test(name))).toEqual([]);
  });

  test("the harness refuses to start on a profile the test run did not create for it", async () => {
    test.skip(process.platform !== "win32", "The visual suite runs on Windows.");
    const require = createRequire(import.meta.url);
    const electronBinary = require("electron") as unknown as string;
    // Inside the temp folder, but without the name the harness requires.
    const profile = await mkdtemp(path.join(tmpdir(), "not-a-visual-profile-"));
    try {
      const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(electronBinary, [`--user-data-dir=${profile}`, path.join(ROOT, "tests", "visual", "harness", "main.mjs")], {
          cwd: ROOT,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk) => { output += String(chunk); });
        child.stderr.on("data", (chunk) => { output += String(chunk); });
        const timer = setTimeout(() => child.kill(), 20_000);
        child.once("error", reject);
        child.once("exit", (code) => {
          clearTimeout(timer);
          resolve({ code, output });
        });
      });
      expect(result.output).toContain("refusing to start outside a temporary deskpet-visual-* profile");
      expect(result.code).toBe(2);
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
    expect(existsSync(profile)).toBe(false);
  });
});
