import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import esbuild from "esbuild";
import { createServer } from "vite";
import { bundleOptions } from "./bundle.mjs";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ctx = await esbuild.context(bundleOptions(root));
await ctx.rebuild();
await ctx.watch();

const server = await createServer({
  configFile: path.join(root, "vite.config.ts"),
});
await server.listen();

const child = spawn(electronPath, ["."], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, DESKPET_DEV: "1" },
});

let stopped = false;
async function shutdown(code) {
  if (stopped) return;
  stopped = true;
  if (child.exitCode == null && !child.killed) child.kill();
  await server.close();
  await ctx.dispose();
  process.exit(code ?? 0);
}

child.on("exit", (code) => {
  void shutdown(code ?? 0);
});

process.on("SIGINT", () => {
  void shutdown(0);
});
process.on("SIGTERM", () => {
  void shutdown(0);
});
