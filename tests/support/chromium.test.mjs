import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { BLANK_PAGE_URL, CdpEvent, CdpMethod } from "./chromium.mjs";

/*
 * The DevTools names the browser tests send are named once, in chromium.mjs, and used by name.
 * Nothing here starts a browser: a real one only checks them when the browser tests run.
 */

const CHROMIUM_SOURCE = readFileSync(path.join(import.meta.dirname, "chromium.mjs"), "utf8");
const FOCUS_RING_TEST = path.resolve(import.meta.dirname, "../visual/support/focus-ring.test.mjs");
/** A quoted DevTools name, `"Domain.method"`, as it would appear if sent without its constant. */
const BARE_PROTOCOL_NAME = /["'][A-Z][A-Za-z]*\.[a-z][A-Za-z]*["']/g;
/** A protocol name, `Domain.methodName`, split into its domain and its method. */
const PROTOCOL_NAME = /^([A-Z][A-Za-z]*)\.([a-z][A-Za-z]*)$/;
/** A key of `CdpResults` or `CdpEvents`, written `[Constants.MEMBER]`. */
const TYPEDEF_KEY = /\[(\w+)\.(\w+)\]:/g;
/** A line ending as a checkout may write it: LF, or CRLF on Windows, where git has no eol rule here. */
const LINE_END = /\r?\n/g;
/** The line ending a Windows checkout writes. */
const CRLF = "\r\n";

/**
 * The constant name a protocol name gets: `Page.loadEventFired` is `PAGE_LOAD_EVENT_FIRED`.
 * @param {string} name
 */
function constantNameOf(name) {
  const match = PROTOCOL_NAME.exec(name);
  assert.ok(match, `${name} is a Domain.method protocol name`);
  return `${match[1]}_${match[2]}`.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase();
}

/**
 * The `[Constants.MEMBER]` keys of one JSDoc typedef in chromium.mjs, as `Constants.MEMBER`.
 * @param {string} source the source of chromium.mjs
 * @param {string} typedef
 */
function typedefKeys(source, typedef) {
  const end = source.search(new RegExp(`\\}\\} ${typedef}${LINE_END.source}`));
  assert.ok(end > 0, `chromium.mjs declares ${typedef}`);
  const start = source.lastIndexOf("@typedef {{", end);
  return [...source.slice(start, end).matchAll(TYPEDEF_KEY)].map(([, owner, member]) => `${owner}.${member}`);
}

/**
 * Checks that `CdpResults` is keyed by every `CdpMethod` and `CdpEvents` by every `CdpEvent`, and by nothing else.
 * @param {string} source the source of chromium.mjs
 */
function assertTypedefsKeyedByEveryConstant(source) {
  assert.deepEqual(typedefKeys(source, "CdpResults").sort(), Object.keys(CdpMethod).map((member) => `CdpMethod.${member}`).sort());
  assert.deepEqual(typedefKeys(source, "CdpEvents").sort(), Object.keys(CdpEvent).map((member) => `CdpEvent.${member}`).sort());
}

for (const [label, names] of /** @type {const} */ ([["CdpMethod", CdpMethod], ["CdpEvent", CdpEvent]])) {
  test(`${label} is frozen, and each member is named after the protocol name it holds`, () => {
    assert.ok(Object.isFrozen(names));
    for (const [member, name] of Object.entries(names)) assert.equal(member, constantNameOf(name));
  });
}

test("no protocol name has two constants", () => {
  const all = [...Object.values(CdpMethod), ...Object.values(CdpEvent)];
  assert.equal(new Set(all).size, all.length);
});

test("CdpResults and CdpEvents are keyed by every constant, and by nothing else", () => {
  assertTypedefsKeyedByEveryConstant(CHROMIUM_SOURCE);
});

test("the typedef keys are read the same from a CRLF checkout, as on Windows", () => {
  assertTypedefsKeyedByEveryConstant(CHROMIUM_SOURCE.replace(LINE_END, CRLF));
});

test("the focus-ring browser test sends every protocol name and the blank page by name", () => {
  const source = readFileSync(FOCUS_RING_TEST, "utf8");
  assert.deepEqual(source.match(BARE_PROTOCOL_NAME) ?? [], []);
  assert.ok(!source.includes(BLANK_PAGE_URL), `${BLANK_PAGE_URL} is BLANK_PAGE_URL`);
});
