import assert from "node:assert/strict";
import test from "node:test";
import { activityLabel, speechPreviewText } from "./messages.mjs";

test("speech preview is an excerpt of the real response and nothing else", () => {
  assert.equal(speechPreviewText("The folder contains notes and a README."), "The folder contains notes and a README.");
  assert.equal(speechPreviewText("  line one\n\nline two  "), "line one line two");
  assert.equal(speechPreviewText(""), "");
  assert.equal(speechPreviewText("   \n"), "");

  const response = `Notes live in docs. ${"detail ".repeat(40)}`;
  const preview = speechPreviewText(response);
  assert.ok(preview.endsWith("…"));
  assert.ok(response.replace(/\s+/g, " ").trim().startsWith(preview.slice(0, -1).trimEnd()));
  assert.equal(preview.includes("Dinosaurio says"), false);
  assert.equal(preview.includes("I found"), false);
});

test("activity labels come from tool and permission events only", () => {
  assert.equal(activityLabel({ type: "tool_started", kind: "read", title: "Read README.md" }), "Reading files");
  assert.equal(activityLabel({ type: "tool_updated", kind: "search" }), "Reading files");
  assert.equal(activityLabel({ type: "tool_started", kind: "execute", title: "git status" }), "Running tool");
  assert.equal(activityLabel({ type: "permission_requested" }), "Waiting for permission");
  assert.equal(activityLabel({ type: "assistant_delta", text: "Hello" }), null);
  assert.equal(activityLabel({ type: "run_completed" }), null);
  assert.equal(activityLabel(null), null);
});

test("desktop preview removes raw Markdown table syntax instead of showing pipes", () => {
  const table = "| Script | Command | What the README says |\n|---|---|---|\n| dev | `node scripts/dev.mjs` | Starts Vite |\n| build | `npm run build` | Production build |";
  const preview = speechPreviewText(table);
  assert.ok(preview.startsWith("dev · node scripts/dev.mjs · Starts Vite"), preview);
  assert.ok(!preview.includes("|---|"));
  assert.ok(!preview.includes("`"));
  assert.ok(preview.length <= 90);
});

test("desktop preview strips formatting but retains real assistant words", () => {
  assert.equal(speechPreviewText("## Heading\n\n**Important**: use `npm test`"), "Heading Important: use npm test");
  assert.equal(speechPreviewText("- First\n- Second"), "First Second");
  assert.equal(speechPreviewText("Review [docs](https://example.org)"), "Review docs");
});
