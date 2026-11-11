import path from "node:path";

export function bundleOptions(root) {
  return {
    entryPoints: {
      main: path.join(root, "src/main/index.ts"),
      "preload-pet": path.join(root, "src/preload/pet.ts"),
      "preload-panel": path.join(root, "src/preload/panel.ts"),
      // Issue #52: run by DeskPet's own executable as Node, next to main.cjs.
      "agent-guard": path.join(root, "src/providers/cursor/agent-guard.mjs"),
    },
    outdir: path.join(root, "dist"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    loader: { ".png": "dataurl" },
    sourcemap: true,
    outExtension: { ".js": ".cjs" },
    logLevel: "info",
  };
}
