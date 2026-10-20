import assert from "node:assert/strict";
import test from "node:test";
import { redactForStorage, redactPaths, redactTranscript, streamingAssistantText, userInstructionText } from "./text.mjs";

test("a user instruction keeps line breaks and is not cut at 500 characters", () => {
  const prompt = `Line one stays.\n\n${"Keep this sentence intact. ".repeat(30)}\nLast line stays.`;
  assert.ok(prompt.length > 500);
  assert.equal(userInstructionText(prompt), prompt);
  assert.equal(userInstructionText(prompt).includes("\n\n"), true);
  assert.equal(userInstructionText(prompt).includes("Keep this sentence intact. Keep this sentence intact."), true);
});

test("assistant redaction holds across every split, including inside the secret", () => {
  const samples = [
    {
      text: "Notes live here.\nBearer abcdef123456\nREADME stays.",
      secret: "abcdef123456",
      kept: ["Notes live here.", "README stays."],
    },
    {
      text: "Use password: hunter2 today.",
      secret: "hunter2",
      kept: ["Use ", " today."],
    },
    {
      text: "Set api_key=supersecretvalue now.",
      secret: "supersecretvalue",
      kept: ["Set ", " now."],
    },
    {
      text: "Ping person@example.com tomorrow.",
      secret: "person@example.com",
      kept: ["Ping ", " tomorrow."],
    },
    {
      text: `Bearer abc${"\u0000"}def123456`,
      secret: "abcdef123456",
      kept: ["Bearer [REDACTED]"],
    },
  ];

  for (const sample of samples) {
    const ways = [];
    for (let index = 0; index <= sample.text.length; index += 1) {
      ways.push([sample.text.slice(0, index), sample.text.slice(index)]);
    }
    ways.push([...sample.text]);

    for (const chunks of ways) {
      let raw = "";
      for (const chunk of chunks) {
        raw += chunk.replaceAll("\u0000", "");
        const shown = streamingAssistantText(raw);
        assert.equal(shown.includes(sample.secret), false, `leaked during ${JSON.stringify(chunks)}`);
      }
      const finalText = redactTranscript(sample.text);
      assert.equal(finalText.includes(sample.secret), false);
      for (const part of sample.kept) assert.equal(finalText.includes(part), true, finalText);
    }
  }
});

test("ordinary assistant text is not changed at any split", () => {
  const text = "The folder contains notes.\n\nAnd a README.";
  let raw = "";
  for (const chunk of text) {
    raw += chunk;
    assert.equal(streamingAssistantText(raw), raw);
  }
  for (let index = 0; index <= text.length; index += 1) {
    const combined = text.slice(0, index) + text.slice(index);
    assert.equal(combined, text);
    assert.equal(streamingAssistantText(combined), text);
    assert.equal(redactTranscript(combined), text);
  }
});

test("a long run without spaces is redacted in linear time", () => {
  const run = "y".repeat(100_000);
  const started = Date.now();
  assert.equal(redactTranscript(run), run);
  assert.equal(streamingAssistantText(run), run);
  assert.equal(redactForStorage(run), run);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(redactTranscript(`${run} me@example.com`), `${run} [REDACTED]`);
});

test("storage redaction adds common token shapes and keeps ordinary text", () => {
  assert.equal(redactForStorage("key sk-ABCDEFGHIJKLMNOPQRSTU done"), "key [REDACTED] done");
  assert.equal(redactForStorage("AKIAABCDEFGHIJKLMNOP"), "[REDACTED]");
  assert.equal(redactForStorage("-----BEGIN RSA PRIVATE KEY-----\nabc"), "[REDACTED PRIVATE KEY]");
  assert.equal(redactForStorage("Ask about the skeleton sketch."), "Ask about the skeleton sketch.");
});

test("setup diagnostics hide local paths and user names but keep the message", () => {
  assert.equal(redactPaths("spawn C:\\Users\\private-name\\AppData\\agent.cmd ENOENT"), "spawn <path> ENOENT");
  assert.equal(redactPaths("open D:/work/private-name/agent.exe failed"), "open <path> failed");
  assert.equal(redactPaths("share \\\\server\\private-name\\bin is unreachable"), "share <path> is unreachable");
  assert.equal(redactPaths("could not run /home/private-name/.local/bin/agent"), "could not run <path>");
  assert.equal(redactPaths("see ~/notes for details"), "see ~/notes for details");
});

test("path redaction leaves URLs, words with slashes and plain text alone", () => {
  assert.equal(redactPaths("Install: https://cursor.com/docs/cli/installation"), "Install: https://cursor.com/docs/cli/installation");
  assert.equal(redactPaths("read/write access"), "read/write access");
  assert.equal(redactPaths("a and/or b"), "a and/or b");
  assert.equal(redactPaths(null), "");
  assert.equal(redactPaths(undefined), "");
});

test("folder names with spaces do not leak through Windows, UNC or POSIX paths", () => {
  const leaks = (text) => /Jane|Doe|AppData|Cursor\\|\.local/.test(text);
  for (const sample of [
    "bad C:\\Users\\Jane Doe\\AppData\\Local\\Cursor\\agent.exe failed",
    "bad C:/Users/Jane Doe/AppData/Local/Cursor/agent.exe failed",
    "share \\\\server\\Jane Doe\\AppData\\bin is unreachable",
    "could not run /home/Jane Doe/.local/bin/agent now",
    "ENOENT: no such file or directory, open 'C:\\Users\\Jane Doe\\AppData\\x.json'",
    'cannot read "/home/Jane Doe/notes/a b.txt"',
  ]) {
    assert.ok(!leaks(redactPaths(sample)), `${sample} -> ${redactPaths(sample)}`);
  }
  assert.equal(redactPaths("spawn C:\\Users\\Jane Doe\\agent.cmd ENOENT"), "spawn <path> ENOENT");
  assert.equal(redactPaths("open 'C:\\Users\\Jane Doe' denied"), "open '<path>' denied");
});

test("the running user's home folder and name are removed even as the last, spaced segment", () => {
  const identity = { home: "C:\\Users\\Jane Doe", user: "Jane Doe" };
  assert.equal(redactPaths("cannot open C:\\Users\\Jane Doe", identity), "cannot open <path>");
  assert.equal(redactPaths("cannot open c:/users/jane doe/x.txt failed", identity), "cannot open <path> failed");
  assert.equal(redactPaths("in /Users/alice/code then alice said", { home: "/Users/alice", user: "alice" }), "in <path> then alice said");
  assert.equal(redactPaths("owner \\\\fs\\home\\Jane Doe\\x", { user: "Jane Doe" }), "owner <path>");
  assert.equal(redactPaths("plain Jane Doe text", identity), "plain Jane Doe text", "a bare name outside a path is left alone");
});

test("path redaction stays linear on adversarial input and keeps URLs", () => {
  const started = Date.now();
  redactPaths(`C:\\${"a ".repeat(50_000)}`);
  redactPaths(`/${"a/".repeat(50_000)}`);
  redactPaths(`\\\\${"a b ".repeat(30_000)}`);
  redactPaths("x".repeat(200_000));
  assert.ok(Date.now() - started < 1_500);
  assert.equal(redactPaths("see https://cursor.com/docs/my guide/page"), "see https://cursor.com/docs/my guide/page");
});
