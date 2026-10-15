import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { build } from "vite";
import { bundleOptions } from "./bundle.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({ configFile: path.join(root, "vite.config.ts") });
await esbuild.build(bundleOptions(root));
