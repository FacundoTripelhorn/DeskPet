import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { SessionManager } from "./session-manager.mjs";
import { WORKSPACE_UNKNOWN, WorkspaceLocks, pathKey } from "./workspace-locks.mjs";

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

test("T7 path keys fold case on Windows and macOS, whose default file systems ignore case, and not on Linux", () => {
  const folder = resolve("/Work/Project");
  assert.equal(pathKey(folder, "darwin"), pathKey(folder.toLowerCase(), "darwin"));
  assert.equal(pathKey(folder, "win32"), pathKey(folder.toLowerCase(), "win32"));
  assert.notEqual(pathKey(folder, "linux"), pathKey(folder.toLowerCase(), "linux"));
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

function codeError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function gitStat(kind) {
  return { isDirectory: () => kind === "dir", isFile: () => kind === "file" };
}

/** In-memory filesystem. No admin rights, and the same paths work on Windows CI. */
function memoryFs({ git = new Map(), real = new Map(), stat = new Map() } = {}) {
  const inos = new Map();
  let next = 10n;
  return {
    lstatSync(target) {
      if (!git.has(target)) throw codeError("ENOENT");
      const value = git.get(target);
      if (value instanceof Error) throw value;
      return value;
    },
    realpathSync: {
      native(target) {
        if (!real.has(target)) return target;
        const value = real.get(target);
        if (value instanceof Error) throw value;
        return value;
      },
    },
    statSync(target) {
      if (stat.has(target)) return stat.get(target);
      if (!inos.has(target)) inos.set(target, next++);
      return { dev: 1n, ino: inos.get(target) };
    },
  };
}

function memPath(...parts) {
  return join(resolve("/"), "deskpet-mem", ...parts);
}

test("T7 ENOENT means no .git; permission and I/O errors refuse the reservation", () => {
  const left = memPath("enoent", "left");
  const right = memPath("enoent", "right");
  const separate = new WorkspaceLocks(memoryFs());
  const alpha = owner("Alpha");
  separate.acquire(alpha, left, { title: "Alpha" });
  separate.acquire(owner("Beta"), right, { title: "Beta" });
  assert.equal(separate.held.size, 2);

  const repo = memPath("hidden-git");
  const child = join(repo, "packages", "app");
  for (const code of ["EACCES", "EPERM", "EIO"]) {
    const locks = new WorkspaceLocks(memoryFs({
      git: new Map([[join(repo, ".git"), codeError(code)]]),
    }));
    const held = owner("Held");
    locks.acquire(held, memPath("unrelated", code), { title: "Held" });
    assert.throws(
      () => locks.acquire(owner("Blocked"), child, { title: "Blocked" }),
      (error) => error.message === WORKSPACE_UNKNOWN && error.workspace === true,
    );
    assert.equal(locks.has(held), true, "an uncertain .git does not release another writer");
    assert.equal(locks.held.size, 1);
  }
});

test("T7 injected git scopes keep worktrees, symlinks, ancestors and Windows case", () => {
  const repo = memPath("repo");
  const child = join(repo, "packages", "app");
  const sibling = join(repo, "packages", "other");
  const submodule = join(repo, "vendor", "lib");
  const worktree = memPath("worktree");
  const alias = memPath("alias");
  const locks = new WorkspaceLocks(memoryFs({
    git: new Map([
      [join(repo, ".git"), gitStat("dir")],
      [join(submodule, ".git"), gitStat("file")],
      [join(worktree, ".git"), gitStat("file")],
    ]),
    real: new Map([[alias, repo]]),
  }));
  const alpha = owner("Alpha");
  locks.acquire(alpha, child, { title: "Alpha" });
  assert.throws(() => locks.acquire(owner("Parent"), repo), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Sibling"), sibling), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Sub"), submodule), /\*\*Alpha\*\*/);
  assert.throws(() => locks.acquire(owner("Link"), alias), /\*\*Alpha\*\*/);
  locks.acquire(owner("Worktree"), worktree, { title: "Worktree" });
  assert.equal(locks.held.size, 2);

  const upper = memPath("Case", "Repo");
  const lower = memPath("Case", "repo");
  const folded = new WorkspaceLocks(memoryFs());
  folded.acquire(owner("Upper"), upper, { title: "Upper" });
  if (process.platform === "win32") {
    assert.throws(() => folded.acquire(owner("Lower"), lower), /\*\*Upper\*\*/);
  } else {
    folded.acquire(owner("Lower"), lower, { title: "Lower" });
    assert.equal(folded.held.size, 2);
  }

  const sameLeft = memPath("file-id", "left");
  const sameRight = memPath("file-id", "right");
  const shared = { dev: 9n, ino: 42n };
  const byId = new WorkspaceLocks(memoryFs({
    stat: new Map([[sameLeft, shared], [sameRight, shared]]),
  }));
  byId.acquire(owner("Left"), sameLeft, { title: "Left" });
  assert.throws(() => byId.acquire(owner("Right"), sameRight), /\*\*Left\*\*/);

  const zeroLeft = memPath("zero-id", "left");
  const zeroRight = memPath("zero-id", "right");
  const zero = { dev: 3n, ino: 0n };
  const noId = new WorkspaceLocks(memoryFs({
    stat: new Map([[zeroLeft, zero], [zeroRight, zero]]),
  }));
  noId.acquire(owner("ZeroLeft"), zeroLeft, { title: "ZeroLeft" });
  noId.acquire(owner("ZeroRight"), zeroRight, { title: "ZeroRight" });
  assert.equal(noId.held.size, 2);
});

test("T7 an unreadable .git refuses the reservation and does not launch ACP", () => {
  const repo = memPath("refuse");
  const child = join(repo, "app");
  const otherDir = memPath("refuse-other");
  const locks = new WorkspaceLocks(memoryFs({
    git: new Map([[join(repo, ".git"), codeError("EACCES")]]),
  }));
  let constructed = 0;
  const manager = new SessionManager({
    maxLiveSessions: 2,
    locks,
    createAdapter: () => {
      constructed += 1;
      return {
        disposed: false,
        connection: { child: { pid: 1 }, exitSettled: false, dead: false },
        subscribe() {
          return () => {};
        },
        async dispose() {},
      };
    },
  });
  const held = new ConversationRuntime();
  held.conversation.title = "Other";
  manager.attach(held, otherDir);
  assert.equal(constructed, 1);
  const blocked = new ConversationRuntime();
  blocked.conversation.title = "Blocked";
  assert.throws(() => manager.attach(blocked, child), (error) => {
    assert.equal(error.message, WORKSPACE_UNKNOWN);
    assert.equal(error.workspace, true);
    assert.equal(error.unsent, true);
    return true;
  });
  assert.equal(constructed, 1, "no adapter, and therefore no ACP process");
  assert.equal(locks.has(held), true);
  assert.equal(locks.has(blocked), false);
  assert.equal(manager.processes.size, 1);
  assert.equal(manager.runtimes.has(blocked.conversation.id), false);
});
