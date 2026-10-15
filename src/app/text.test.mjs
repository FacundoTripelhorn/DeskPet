import assert from "node:assert/strict";
import test from "node:test";
import { redactTranscript, streamingAssistantText, userInstructionText } from "./text.mjs";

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
