import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { SessionManager } from "./session-manager.mjs";
import { WORKSPACE_UNKNOWN, WorkspaceLocks } from "./workspace-locks.mjs";

/** Issue #30 Phase 4, T7: one writer per workspace scope. */

function temp(name) {
  return mkdtempSync(join(tmpdir(), `deskpet-lock-${name}-`));
}

function owner(title) {
  return { title };
}

test("T7 identical folders, trailing separators and .. aliases conflict", () => {
  const root = temp("same");
  const locks = new WorkspaceLocks();
  locks.acquire(owner("Alpha"), root, { title: "Alpha" });
  assert.throws(() => locks.acquire(owner("Beta"), root), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Beta"), `${root}${process.platform === "win32" ? "\\" : "/"}`), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Beta"), join(root, "child", "..")), /\*\*Alpha\*\*/);
});

test("T7 Windows path keys fold case", () => {
  const root = temp("case");
  const locks = new WorkspaceLocks();
  locks.acquire(owner("Alpha"), root, { title: "Alpha" });
  if (process.platform === "win32") {
    assert.throws(() => locks.acquire(owner("Beta"), root.toUpperCase()), /\*\*Alpha\*\*/);
  } else {
    assert.equal(locks.has(locks.held.keys().next().value), true);
  }
});

test("T7 a junction or symlink to a locked folder conflicts", () => {
  const root = temp("link");
  const link = join(temp("link-parent"), "alias");
  try {
    symlinkSync(root, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") return;
    throw error;
  }
  const locks = new WorkspaceLocks();
  locks.acquire(owner("Alpha"), root, { title: "Alpha" });
  assert.throws(() => locks.acquire(owner("Beta"), link), /\*\*Alpha\*\*/);
});

test("T7 ancestors, descendants and siblings in one Git tree conflict; a worktree does not", () => {
  const repo = temp("repo");
  mkdirSync(join(repo, ".git"));
  const parent = repo;
  const child = join(repo, "packages", "app");
  mkdirSync(child, { recursive: true });
  const sibling = join(repo, "packages", "other");
  mkdirSync(sibling, { recursive: true });
  const submodule = join(repo, "vendor", "lib");
  mkdirSync(submodule, { recursive: true });
  writeFileSync(join(submodule, ".git"), "gitdir: ../../.git/modules/lib\n");
  const worktree = temp("worktree");
  writeFileSync(join(worktree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "feature")}\n`);

  const locks = new WorkspaceLocks();
  locks.acquire(owner("Alpha"), child, { title: "Alpha" });
  assert.throws(() => locks.acquire(owner("Beta"), parent), /\*\*Alpha\*\*/);
  locks.release(locks.held.keys().next().value);
  locks.acquire(owner("Alpha"), parent, { title: "Alpha" });
  assert.throws(() => locks.acquire(owner("Beta"), child), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Beta"), sibling), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Beta"), submodule), /\*\*Alpha\*\*/);
  locks.acquire(owner("Gamma"), worktree, { title: "Gamma" });
  const elsewhere = temp("elsewhere");
  locks.acquire(owner("Delta"), elsewhere, { title: "Delta" });
});

test("T7 an unreadable folder is refused and locks nothing", () => {
  const locks = new WorkspaceLocks();
  const missing = join(temp("missing-parent"), "no-such-folder");
  assert.throws(() => locks.acquire(owner("Alpha"), missing), (error) => error.message === WORKSPACE_UNKNOWN && error.workspace === true);
  assert.equal(locks.held.size, 0);
});

test("T7 the writer lock is released only after dispose resolves", async () => {
  let releaseDispose;
  const gate = new Promise((resolveGate) => {
    releaseDispose = resolveGate;
  });
  const adapter = {
    disposed: false,
    connection: { child: { pid: 7 }, exitSettled: false, dead: false },
    subscribe() {
      return () => {};
    },
    async dispose() {
      await gate;
      this.disposed = true;
      this.connection.exitSettled = true;
      this.connection.dead = true;
    },
  };
  const manager = new SessionManager({
    maxLiveSessions: 2,
    createAdapter: () => adapter,
  });
  const runtime = new ConversationRuntime();
  runtime.conversation.title = "Alpha";
  manager.attach(runtime, temp("held"));
  assert.equal(manager.locks.has(runtime), true);
  let settled = false;
  const pending = manager.release(runtime).then(() => {
    settled = true;
  });
  await new Promise((resolveWait) => {
    setImmediate(resolveWait);
  });
  assert.equal(settled, false);
  assert.equal(manager.locks.has(runtime), true);
  assert.equal(manager.used, 1);
  releaseDispose();
  await pending;
  assert.equal(manager.locks.has(runtime), false);
  assert.equal(manager.used, 0);
  assert.equal(manager.processes.size, 0);
});
