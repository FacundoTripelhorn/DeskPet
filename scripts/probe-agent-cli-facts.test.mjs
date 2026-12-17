import assert from "node:assert/strict";
import test from "node:test";
import {
  ABSENT, API_KEY_AUTH, CACHED_TOKEN, CwdMatch, NONE, NameList, REDACTED, authMethodIds, chooseAuthMethod, formatFact, imageName,
  initializeFacts, processTreeFacts, safeName, safeToken, samePathText, sharedInstanceFacts, versionFacts,
} from "./probe-agent-cli-facts.mjs";

const PRIVATE_PATH = "C:\\Users\\Pat\\secret-project";

test("safeToken keeps short tokens and redacts paths, emails and free text", () => {
  for (const value of ["cached_token", "2026.12.15-abc1234", "grok.com", "node.exe"]) assert.equal(safeToken(value), value);
  for (const value of [PRIVATE_PATH, "/home/pat", "pat@example.com", "two words", "", 3, null]) assert.equal(safeToken(value), REDACTED);
});

test("safeName allows protocol names with slashes but not paths", () => {
  assert.equal(safeName("_x.ai/ask_user_question"), "_x.ai/ask_user_question");
  assert.equal(safeName("session/request_permission"), "session/request_permission");
  for (const value of [PRIVATE_PATH, "/etc/passwd", "../up", "a b"]) assert.equal(safeName(value), REDACTED);
});

test("formatFact prints booleans, numbers, lists and safe tokens only", () => {
  assert.equal(formatFact("a", true), "a=true");
  assert.equal(formatFact("a", 12), "a=12");
  assert.equal(formatFact("a", Number.NaN), `a=${REDACTED}`);
  assert.equal(formatFact("a", null), `a=${ABSENT}`);
  assert.equal(formatFact("a", []), `a=${NONE}`);
  assert.equal(formatFact("a", ["x", PRIVATE_PATH]), `a=x,${REDACTED}`);
  assert.equal(formatFact("a", { nested: PRIVATE_PATH }), `a=${REDACTED}`);
  assert.equal(formatFact("a", "session/list"), `a=${REDACTED}`, "a raw string with a slash is not trusted");
  assert.equal(formatFact("a", new NameList(["session/list", PRIVATE_PATH, "session/list"])), `a=${REDACTED},session/list`);
  assert.equal(formatFact("a", new NameList([])), `a=${NONE}`);
});

test("auth prefers the login the CLI holds and never picks an API key", () => {
  const grok = [{ id: "xai.api_key" }, { id: CACHED_TOKEN }, { id: "grok.com" }, { id: "oidc" }];
  assert.deepEqual(authMethodIds(grok), ["cached_token", "grok.com", "oidc", "xai.api_key"]);
  assert.equal(chooseAuthMethod(authMethodIds(grok)), CACHED_TOKEN);
  assert.equal(chooseAuthMethod(["cursor_login"]), "cursor_login");
  assert.equal(chooseAuthMethod([API_KEY_AUTH, "grok.com"]), null);
  assert.deepEqual(authMethodIds([{ id: PRIVATE_PATH }, null, "x"]), [REDACTED]);
});

test("initializeFacts prints _meta keys but none of its values", () => {
  const result = {
    protocolVersion: 1,
    agentInfo: { name: "grok", version: "2.3.1" },
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { list: {}, close: {}, fork: {} },
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      _meta: { "x.ai/session/turns/list": true },
    },
    authMethods: [{ id: CACHED_TOKEN }, { id: API_KEY_AUTH }],
    _meta: { currentWorkingDirectory: PRIVATE_PATH, hostname: "pat-laptop", defaultAuthMethodId: CACHED_TOKEN },
  };
  const lines = initializeFacts("grok-stdio", result).map(([key, value]) => formatFact(key, value));
  assert.ok(lines.includes("grok-stdio.loadSession=true"));
  assert.ok(lines.includes("grok-stdio.sessionCapabilities=close,fork,list"));
  assert.ok(lines.includes("grok-stdio.promptCapabilities=embeddedContext,image"));
  assert.ok(lines.includes("grok-stdio.agentCapabilities._meta=x.ai/session/turns/list"));
  assert.ok(lines.includes("grok-stdio.meta.keys=currentWorkingDirectory,defaultAuthMethodId,hostname"));
  assert.ok(lines.includes("grok-stdio.auth.chosen=cached_token"));
  assert.ok(lines.includes("grok-stdio.auth.apiKeyOffered=true"));
  const text = lines.join("\n");
  assert.ok(!text.includes("pat-laptop") && !text.includes("Pat"), "no _meta value is printed");
});

test("samePathText ignores case and slashes on Windows only", () => {
  assert.equal(samePathText("C:\\Temp\\a\\", "c:/temp/A", "win32"), true);
  assert.equal(samePathText("/tmp/A", "/tmp/a", "linux"), false);
  assert.equal(samePathText(null, "/tmp/a", "linux"), false);
});

test("sharedInstanceFacts tells one shared agent from two separate ones", () => {
  const cwds = /** @type {[string, string]} */ (["C:\\Users\\PAT~1\\t\\a", "C:\\Users\\PAT~1\\t\\b"]);
  const canonical = /** @type {[string, string]} */ (["C:\\Users\\Patricia\\t\\a", "C:\\Users\\Patricia\\t\\b"]);
  const separate = sharedInstanceFacts({
    first: { agentInstanceId: "i1", currentWorkingDirectory: "c:\\users\\pat~1\\t\\a" },
    second: { agentInstanceId: "i2", currentWorkingDirectory: "C:\\Users\\Patricia\\t\\b" },
    cwds,
    canonical,
    platform: "win32",
  });
  assert.deepEqual(Object.fromEntries(separate), {
    "instance.idReported": true, "instance.shared": false,
    "instance.firstCwd": CwdMatch.AS_SPAWNED, "instance.secondCwd": CwdMatch.CANONICAL,
  });
  const leader = Object.fromEntries(sharedInstanceFacts({
    first: { agentInstanceId: "i1", currentWorkingDirectory: "C:\\elsewhere" },
    second: { agentInstanceId: "i1" },
    cwds,
    canonical,
    platform: "win32",
  }));
  assert.equal(leader["instance.shared"], true);
  assert.equal(leader["instance.firstCwd"], CwdMatch.OTHER);
  assert.equal(leader["instance.secondCwd"], null);
  assert.equal(Object.fromEntries(sharedInstanceFacts({ first: {}, second: {}, cwds }))["instance.shared"], null);
});

test("imageName keeps only the executable's file name", () => {
  assert.equal(imageName("\"C:\\Users\\Pat\\.grok\\bin\\agent-host.exe\" agent --no-leader stdio"), "agent-host.exe");
  assert.equal(imageName("C:\\cursor-agent\\versions\\v\\node.exe C:\\x\\index.js acp"), "node.exe");
  assert.equal(imageName("\"C:\\no close quote"), REDACTED);
  assert.equal(imageName(null), REDACTED);
});

test("processTreeFacts counts depth, images and the acp and stdio command tails", () => {
  const tree = [
    { pid: 10, ppid: 1, depth: 0, commandLine: "\"C:\\g\\agent-host.exe\" agent --no-leader stdio" },
    { pid: 11, ppid: 10, depth: 1, commandLine: "C:\\g\\node.exe C:\\g\\server.js" },
    { pid: 12, ppid: 11, depth: 2, commandLine: "C:\\v\\node.exe C:\\v\\index.js acp" },
  ];
  assert.deepEqual(Object.fromEntries(processTreeFacts("t", tree)), {
    "t.count": 3, "t.maxDepth": 2, "t.images": ["agent-host.exe", "node.exe"], "t.acpTail": 1, "t.stdioTail": 1,
  });
});

test("versionFacts reads a semantic version and the unified marker, nothing else", () => {
  assert.deepEqual(Object.fromEntries(versionFacts("g", "grok 2.3.1 (unified) build C:\\x")), { "g.version": "2.3.1", "g.unified": true });
  assert.deepEqual(Object.fromEntries(versionFacts("g", null)), { "g.version": null, "g.unified": false });
});
