// TEMPORARY DIAGNOSTIC (removed before review): the first Windows PowerShell and CIM query of the job, broken down.
import { spawn } from "node:child_process";
import { uptime } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const PS = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const INIT = "$init=[int]((Get-Date) - [Diagnostics.Process]::GetCurrentProcess().StartTime).TotalMilliseconds; $sw=[Diagnostics.Stopwatch]::StartNew();";
const CIM = `${INIT} $null=Get-Command Get-CimInstance; $a=$sw.ElapsedMilliseconds; $null=@(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${process.pid}'); $b=$sw.ElapsedMilliseconds; $null=@(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${process.pid}'); $c=$sw.ElapsedMilliseconds; 'init {0} ms, Get-Command {1} ms, first CIM query {2} ms, second CIM query {3} ms' -f $init,$a,($b-$a),($c-$b)`;
const ONLY = `${INIT} 'init {0} ms' -f $init`;

function run(script) {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const child = spawn(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text) => { out += text; });
    child.stderr.on("data", (text) => { out += text; });
    child.on("close", (code) => resolveRun(`wall ${Date.now() - started} ms, code ${code}: ${out.trim().replace(/\r?\n/g, " | ").slice(0, 300)}`));
  });
}

test("DIAG first Windows PowerShell and CIM query of the job", { timeout: 300_000 }, async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows only");
    return;
  }
  t.diagnostic(`DIAG uptime ${Math.round(uptime())} s`);
  t.diagnostic(`DIAG cold PowerShell only: ${await run(ONLY)}`);
  t.diagnostic(`DIAG PowerShell only again: ${await run(ONLY)}`);
  t.diagnostic(`DIAG first CIM: ${await run(CIM)}`);
  t.diagnostic(`DIAG second CIM: ${await run(CIM)}`);
  t.diagnostic(`DIAG third CIM: ${await run(CIM)}`);
});
