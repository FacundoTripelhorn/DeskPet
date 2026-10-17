import fs from "node:fs";
import path from "node:path";

export const FONT_LICENSE_FILES = ["OFL-Figtree.txt", "OFL-JetBrainsMono.txt", "NOTICE.txt"];

/** Ship the OFL notices next to the built renderer. The woff2 files are content-hashed separately. */
export function copyFontLicenses(root, outDir = path.join(root, "dist", "renderer", "fonts")) {
  const source = path.join(root, "src", "renderer", "fonts");
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of FONT_LICENSE_FILES) {
    fs.copyFileSync(path.join(source, name), path.join(outDir, name));
  }
  return outDir;
}
