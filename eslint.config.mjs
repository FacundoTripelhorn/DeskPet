// Lint baseline: typescript-eslint's recommended rules (no type information needed) over every
// TypeScript and JavaScript file we write. Run it with `just check`; `just fix` applies autofixes.
import tseslint from "typescript-eslint";

/**
 * JS core files that still opt out of `checkJs` with a first-line `// @ts-nocheck`
 * (`tsconfig.core.json`). Only these may keep it: remove a file from this list in the change
 * that makes it type-clean, and never add one.
 */
const NOT_TYPE_CLEAN_YET = [
  "src/app/controller.mjs",
  "src/app/conversation-record.mjs",
  "src/app/conversation-runtime.mjs",
  "src/app/conversation-store.mjs",
  "src/app/fake-cursor-agent.mjs",
  "src/app/first-run-store.mjs",
  "src/app/ipc.mjs",
  "src/app/process-ownership.mjs",
  "src/app/session-manager.mjs",
  "src/app/workspace-locks.mjs",
  "src/desktop/geometry.mjs",
  "src/desktop/position-store.mjs",
  "src/desktop/presence.mjs",
  "src/desktop/quick-bubble-shortcut.mjs",
  "src/desktop/shortcut.mjs",
  "src/providers/cursor/adapter.mjs",
  "src/providers/cursor/agent-guard.mjs",
  "src/providers/cursor/approvals.mjs",
  "src/providers/cursor/connection.mjs",
  "src/providers/cursor/guarded-process.mjs",
  "src/providers/cursor/process-identity.mjs",
  "src/providers/cursor/session-list.mjs",
];

/** A leading underscore marks a name that is unused on purpose, as TypeScript's own checks treat it. */
const UNUSED_ON_PURPOSE = "^_";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "test-results/**", "docs/design/**", "spikes/**"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: UNUSED_ON_PURPOSE,
        varsIgnorePattern: UNUSED_ON_PURPOSE,
        caughtErrorsIgnorePattern: UNUSED_ON_PURPOSE,
        destructuredArrayIgnorePattern: UNUSED_ON_PURPOSE,
      }],
    },
  },
  {
    files: NOT_TYPE_CLEAN_YET,
    rules: { "@typescript-eslint/ban-ts-comment": ["error", { "ts-nocheck": "allow-with-description" }] },
  },
  {
    // CommonJS files (the stand-in agent the end-to-end tests run) load modules with require().
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
