import assert from "node:assert/strict";
import test from "node:test";
import { hasLocalPath, redactForStorage, redactTranscript, safeDiagnostic, streamingAssistantText, userInstructionText } from "./text.mjs";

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

const JANE = { home: "C:\\Users\\Jane Doe", user: "Jane Doe" };

test("error text that names a local place is detected on Windows, UNC and POSIX", () => {
  for (const sample of [
    "spawn C:\\Users\\private-name\\AppData\\agent.cmd ENOENT",
    "open D:/work/private-name/agent.exe failed",
    "share \\\\server\\private-name\\bin is unreachable",
    "could not run /home/private-name/.local/bin/agent",
    "cannot open C:\\Users\\Jane Doe\\My Documents",
    "C:\\Top\\My Very Long Folder Name Here\\secret\\file.txt",
    "ENOENT: no such file or directory, open 'C:\\Users\\Jane Doe\\AppData\\x.json'",
    'cannot read "/home/Jane Doe/notes/a b.txt"',
    "failed in %USERPROFILE% today",
    "see ~/notes/x and ~\\notes",
    "relative folder\\file.txt missing",
    "failed at file:///Users/alice/private/project.json",
    "failed at file:/home/alice/.config/key",
    "failed at file://server/share/path",
    "failed at FILE:///C:/Users/Jane Doe/My Documents/x.json",
    "failed at file:///C:\\Users\\alice\\x",
    "failed at ./private/key.json",
    "failed at ../customer/project.json",
    "failed at .\\private\\key.json",
    "failed at ..\\customer\\project.json",
    "open './secret/a b.txt' denied",
    "(../up/one)",
  ]) {
    assert.equal(hasLocalPath(sample), true, sample);
  }
});

test("ordinary diagnostics and URLs are not mistaken for paths", () => {
  for (const sample of [
    "Install: https://cursor.com/docs/cli/installation",
    "see https://example.com/profile:/docs/page and http://localhost:3000/api/v1/x",
    "unable to read file: permission denied",
    "your profile: incomplete",
    "see https://example.com/../x and https://example.com/./y",
    "version 1.0/2 and ratio 3./4",
    "use . / to separate",
    "read/write access and/or application/json",
    "Timeout waiting for session/prompt after 1500ms",
    "agent acp exited code=1 signal=SIGTERM",
    "Cursor CLI is not logged in. Run agent login, then check again.",
    "initialize exploded",
    "",
  ]) {
    assert.equal(hasLocalPath(sample), false, sample);
  }
  assert.equal(hasLocalPath(null), false);
  assert.equal(hasLocalPath(undefined), false);
});

test("the running user's home folder and name count as a path even in plain prose", () => {
  assert.equal(hasLocalPath("cannot open C:\\Users\\Jane Doe", JANE), true);
  assert.equal(hasLocalPath("cannot open c:/users/jane doe", JANE), true);
  assert.equal(hasLocalPath("owner \\fs\\home\\Jane Doe", { user: "Jane Doe" }), true);
  assert.equal(hasLocalPath("plain Jane Doe text", JANE), false, "a bare name is not a location");
  assert.equal(hasLocalPath("in /Users/alice then", { home: "/Users/alice", user: "alice" }), true);
});

test("a message that names a place is replaced whole, so no part of the path can leak", () => {
  const fallback = "Cursor could not be reached.";
  for (const sample of [
    "cannot open C:\\Users\\Jane Doe\\My Documents",
    "C:\\Top\\My Very Long Folder Name Here\\secret\\file.txt",
    "bad C:\\Users\\Jane Doe\\AppData\\Local\\Cursor\\agent.exe failed",
    "could not run /home/Jane Doe/.local/bin/agent now",
    "failed at file:///Users/alice/private/project.json",
    "failed at ../customer/project.json",
  ]) {
    const shown = safeDiagnostic(sample, fallback, JANE);
    assert.equal(shown, fallback);
  }
});

test("a safe message is kept, shortened to one line, and secrets are still redacted", () => {
  assert.equal(safeDiagnostic("initialize exploded", "x"), "initialize exploded");
  assert.equal(safeDiagnostic("line one\nline two", "x"), "line one line two");
  assert.equal(safeDiagnostic("failed for me@example.com", "x"), "failed for [REDACTED]");
  assert.equal(safeDiagnostic("", "fallback"), "fallback");
  assert.equal(safeDiagnostic(undefined, "fallback"), "fallback");
});

test("path detection stays linear on adversarial input", () => {
  const started = Date.now();
  hasLocalPath(`C:\\${"a ".repeat(50_000)}`);
  hasLocalPath(`/${"a/".repeat(50_000)}`);
  hasLocalPath("x".repeat(200_000), JANE);
  hasLocalPath("\\".repeat(50_000));
  assert.ok(Date.now() - started < 1_500);
});
