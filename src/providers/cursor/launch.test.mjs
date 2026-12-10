import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { POSIX_INSTALL_DIRECTORY, resolveAgentLaunch } from "./launch.mjs";

/** Run `body` with PATH and HOME replaced, restoring both afterwards. */
function withEnv(values, body) {
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  Object.assign(process.env, values);
  try {
    return body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("macOS and Linux: an app started from the Finder finds the installer's ~/.local/bin/agent without it on PATH", (t) => {
  if (process.platform === "win32") {
    t.skip("Windows resolves the agent.cmd wrapper instead");
    return;
  }
  const home = mkdtempSync(join(tmpdir(), "deskpet-launch-home-"));
  const emptyPath = mkdtempSync(join(tmpdir(), "deskpet-launch-path-"));
  const bin = join(home, ...POSIX_INSTALL_DIRECTORY);
  mkdirSync(bin, { recursive: true });
  const agent = join(bin, "agent");
  writeFileSync(agent, "#!/bin/sh\n");
  chmodSync(agent, 0o755);
  const launch = withEnv({ PATH: emptyPath, HOME: home }, () => resolveAgentLaunch());
  assert.deepEqual(launch, { command: agent, args: ["acp"], note: "direct-binary" });
});

test("macOS and Linux: with no agent anywhere, the launch fails with the install link and starts nothing", (t) => {
  if (process.platform === "win32") {
    t.skip("Windows resolves the agent.cmd wrapper instead");
    return;
  }
  const home = mkdtempSync(join(tmpdir(), "deskpet-launch-home-"));
  const emptyPath = mkdtempSync(join(tmpdir(), "deskpet-launch-path-"));
  assert.throws(() => withEnv({ PATH: emptyPath, HOME: home }, () => resolveAgentLaunch()), /cursor\.com\/docs\/cli\/installation/);
});
