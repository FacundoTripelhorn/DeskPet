# Shared recipes (check, fix, test, build): docs/agent/rules/ci.md.

set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

# List the recipes
default:
    @just --list

# Lint (ESLint) and type check. DeskPet has no formatter yet
check:
    npm run lint
    npm run typecheck

# Lint autofixes (ESLint). DeskPet has no formatter yet
fix:
    npm run lint:fix

# Run the unit tests (node --test)
test:
    npm test

# Build the main process, preloads and renderer into dist/
build:
    npm run build

# Run the app in development (Vite dev server and Electron)
dev:
    npm run dev

# Visual regression tests against the committed Windows baselines (Windows only)
test-visual:
    npm run test:visual

# End-to-end tests: the real app, two sessions and their agent processes, against a stand-in Cursor agent (no Cursor CLI or login)
test-e2e:
    npm run test:e2e
