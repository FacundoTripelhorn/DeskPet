// Lint baseline: typescript-eslint's recommended rules (no type information needed) over every
// TypeScript and JavaScript file we write. Run it with `just check`; `just fix` applies autofixes.
import tseslint from "typescript-eslint";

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
    // CommonJS files (the stand-in agent the end-to-end tests run) load modules with require().
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
