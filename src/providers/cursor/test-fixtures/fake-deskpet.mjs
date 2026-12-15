/**
 * Test fixture: a stand-in for DeskPet's main process. It records and starts one
 * guarded stubborn agent through the real ProcessOwnership, prints one JSON line with the PIDs,
 * then waits. The test then terminates THIS process through its own ChildProcess handle (the
 * crash / End Task case) and checks what survives.
 *
 * argv: <ledger file> <guard runtime> [runAsNode]
 */
import { fileURLToPath } from "node:url";
import { ProcessOwnership } from "../../../app/process-ownership.mjs";

const [file, runtime, runAsNode] = process.argv.slice(2);
const guardScript = fileURLToPath(new URL("../agent-guard.mjs", import.meta.url));
const agentScript = fileURLToPath(new URL("./stubborn-agent.mjs", import.meta.url));

const ownership = new ProcessOwnership({
  file,
  guard: { runtime, script: guardScript, runAsNode: runAsNode === "1" },
  spec: () => ({ command: process.execPath, args: [agentScript, "acp"], env: { ...process.env, STUBBORN_IGNORE_TERM: "1" } }),
});
await ownership.recover();
// A guard is configured above, so this is always a GuardedProcess.
const child = /** @type {import("../guarded-process.mjs").GuardedProcess} */ (ownership.spawn(process.cwd()));
// The test reads the outcome from the line below; errors here are expected when it kills this process.
child.on("error", () => {});
child.stdout?.resume();
child.stderr?.resume();
const started = Date.now();
const wait = setInterval(() => {
  if (child.agent) {
    clearInterval(wait);
    process.stdout.write(`${JSON.stringify({ guardPid: child.pid, agentPid: child.agent.pid, ms: Date.now() - started, guardRss: child.guardRss })}\n`);
  } else if (Date.now() - started > 20_000) {
    clearInterval(wait);
    process.stdout.write(`${JSON.stringify({ error: "agent never reported" })}\n`);
  }
}, 10);
setInterval(() => {}, 60_000);
