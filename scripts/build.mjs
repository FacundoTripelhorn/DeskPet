import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { build } from "vite";
import { bundleOptions } from "./bundle.mjs";
import { copyFontLicenses } from "./copy-font-licenses.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({ configFile: path.join(root, "vite.config.ts") });
copyFontLicenses(root);
await esbuild.build(bundleOptions(root));
