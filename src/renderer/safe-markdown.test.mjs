import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseInline, parseMarkdown } from "./safe-markdown.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("assistant prose renders safe paragraphs, headings, emphasis and lists", () => {
  const content = "# Overview\n\nHere is **bold**, *italic*, and `code`.\n\n- first\n- second\n\n1. one\n2. two";
  const blocks = parseMarkdown(content);
  assert.deepEqual(blocks.map((block) => block.type), ["heading", "paragraph", "list", "list"]);
  assert.equal(blocks[0].level, 1);
  assert.deepEqual(blocks[1].inline.map((t) => t.type), ["text", "strong", "text", "em", "text", "code", "text"]);
  assert.deepEqual(blocks[2].ordered, false);
  assert.deepEqual(blocks[3].ordered, true);
});

test("fenced code preserves source bytes, line breaks and optional filename", () => {
  const source = "Intro\n\n```typescript example.ts\nconst x = '<script>alert(1)</script>';\nconsole.log(x);\n```\n\nDone";
  const blocks = parseMarkdown(source);
  assert.deepEqual(blocks.map((block) => block.type), ["paragraph", "code", "paragraph"]);
  assert.equal(blocks[1].language, "typescript");
  assert.equal(blocks[1].filename, "example.ts");
  assert.equal(blocks[1].text, "const x = '<script>alert(1)</script>';\nconsole.log(x);");
});

test("streaming partial Markdown is not lost while a code fence is unfinished", () => {
  assert.equal(parseMarkdown("```js\nconst x = 1")[0].text, "const x = 1");
  assert.equal(parseMarkdown("Thinking…")[0].type, "paragraph");
  assert.deepEqual(parseMarkdown(""), []);
});

test("Markdown cannot execute HTML, load remote images, or produce clickable links", () => {
  const payloads = [
    '<img src="https://attacker.invalid/tracker">',
    "<script>alert(document.cookie)</script>",
    '[steal](javascript:alert(1))',
    '[example](https://attacker.invalid/)',
    '![pixel](https://attacker.invalid/a.png)',
    '<a href="file:///etc/passwd">file</a>',
    '[open](data:text/html;base64,PHNjcmlwdD4=)',
  ];
  for (const raw of payloads) {
    const blocks = parseMarkdown(raw);
    assert.ok(blocks.length > 0);
    const rendered = JSON.stringify(blocks);
    assert.doesNotMatch(rendered, /"type":"link"|"type":"html"|"type":"image"/);
  }
  assert.equal(parseInline('[safe](https://example.com)')[0].text, "safe");
  const component = readFileSync(join(here, "RichMessage.tsx"), "utf8");
  assert.doesNotMatch(component, /dangerouslySetInnerHTML|<a\b|<img\b|<iframe\b|DOMParser|innerHTML/);
  assert.match(component, /navigator\.clipboard\.writeText\(block\.text\)/);
  assert.match(component, /memo\(Message/);
});

test("large transcripts parse deterministically without dropping lines", () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
  const blocks = parseMarkdown(lines.join("\n"));
  assert.equal(blocks.length, 1);
  assert.ok(blocks[0].inline[0].text.includes("line 2999"));
});
