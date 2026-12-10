// TEMPORARY DIAGNOSTIC (removed before review): measures where a Windows process query spends its time.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { queryProcesses, readBootId } from "./process-identity.mjs";

const PS = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const TIMED = (prefix) => `$sw=[Diagnostics.Stopwatch]::StartNew(); ${prefix} $a=$sw.ElapsedMilliseconds; $null=@(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${process.pid}'); $b=$sw.ElapsedMilliseconds; $null=@(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${process.pid}'); $c=$sw.ElapsedMilliseconds; 'T|{0}|{1}|{2}' -f $a,$b,$c`;

function run(script, env = process.env) {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const child = spawn(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { shell: false, windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text) => { out += text; });
    child.stderr.on("data", (text) => { err += text; });
    child.on("close", (code) => resolveRun({ wall: Date.now() - started, code, out: out.trim().slice(0, 300), err: err.trim().slice(0, 200) }));
  });
}

test("DIAG Windows process query timing", { timeout: 600_000 }, async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows only");
    return;
  }
  t.diagnostic(`DIAG uptime ${Math.round(uptime())} s`);
  for (let i = 0; i < 3; i += 1) {
    const started = Date.now();
    const id = await readBootId();
    t.diagnostic(`DIAG bootId ${Date.now() - started} ms ${id ? "ok" : "null"}`);
  }
  for (let i = 0; i < 4; i += 1) {
    const r = await run("'T|0|0|0'");
    t.diagnostic(`DIAG startup-only wall ${r.wall} ms code ${r.code} ${r.out}`);
  }
  for (let i = 0; i < 8; i += 1) {
    const started = Date.now();
    try {
      await queryProcesses({ pids: [process.pid] });
      t.diagnostic(`DIAG product query ${Date.now() - started} ms ok`);
    } catch (error) {
      t.diagnostic(`DIAG product query ${Date.now() - started} ms ${error.message}`);
    }
  }
  for (let i = 0; i < 4; i += 1) {
    const r = await run(TIMED("$null=Get-Command Get-CimInstance;"));
    t.diagnostic(`DIAG warm-cache wall ${r.wall} ms code ${r.code} ${r.out} ${r.err}`);
  }
  for (let i = 0; i < 6; i += 1) {
    const dir = mkdtempSync(join(tmpdir(), "deskpet-diag-"));
    const env = { ...process.env, PSModuleAnalysisCachePath: join(dir, "ModuleAnalysisCache") };
    const r = await run(TIMED("$null=Get-Command Get-CimInstance;"), env);
    t.diagnostic(`DIAG cold-cache wall ${r.wall} ms code ${r.code} ${r.out} ${r.err}`);
    const again = await run(TIMED("$null=Get-Command Get-CimInstance;"), env);
    t.diagnostic(`DIAG same-cache-again wall ${again.wall} ms code ${again.code} ${again.out} ${again.err}`);
    rmSync(dir, { recursive: true, force: true });
  }
  for (let i = 0; i < 4; i += 1) {
    const dir = mkdtempSync(join(tmpdir(), "deskpet-diag-"));
    const env = { ...process.env, PSModuleAnalysisCachePath: join(dir, "ModuleAnalysisCache") };
    const r = await run(TIMED("Import-Module CimCmdlets;"), env);
    t.diagnostic(`DIAG cold-cache-import wall ${r.wall} ms code ${r.code} ${r.out} ${r.err}`);
    rmSync(dir, { recursive: true, force: true });
  }
  const info = await run("'PSModulePath entries: ' + ($env:PSModulePath -split ';').Count; 'modules available: ' + @(Get-Module -ListAvailable).Count; 'WmiPrvSE: ' + @(Get-Process WmiPrvSE -ErrorAction SilentlyContinue).Count; 'cache: ' + (Test-Path (Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\PowerShell\\ModuleAnalysisCache'))");
  t.diagnostic(`DIAG info wall ${info.wall} ms ${info.out.replace(/\r?\n/g, " | ")}`);
});
