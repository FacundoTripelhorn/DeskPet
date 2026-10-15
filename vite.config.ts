import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: resolve("src/renderer"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: resolve("dist/renderer"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        pet: resolve("src/renderer/pet.html"),
        panel: resolve("src/renderer/panel.html"),
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: {
      allow: [resolve(".")],
    },
  },
});
