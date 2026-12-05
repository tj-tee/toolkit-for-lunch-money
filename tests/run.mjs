// Test runner: compile every suite in tests/ (plus the src/lib modules they
// import) into tests/.out, then run each suite in its own process.
//
// Each suite is a plain script that prints its checks and exits non-zero on a
// failure. This runner fails when any suite fails *or* does not compile, so a
// broken build can never be reported as a pass.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(new URL("..", import.meta.url).pathname);
const outDir = join(root, "tests", ".out");
const verbose = process.argv.includes("--verbose");
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));

rmSync(outDir, { recursive: true, force: true });

const tsc = spawnSync(
  join(root, "node_modules", ".bin", "tsc"),
  ["-p", join(root, "tests", "tsconfig.json")],
  { cwd: root, encoding: "utf8" }
);
if (tsc.status !== 0) {
  process.stdout.write(tsc.stdout + tsc.stderr);
  console.error("\ntests: COMPILE FAILED");
  process.exit(1);
}

const suites = readdirSync(join(root, "tests"))
  .filter((f) => f.endsWith("-test.ts"))
  .map((f) => f.replace(/\.ts$/, ""))
  .filter((name) => only.length === 0 || only.some((o) => name.includes(o)))
  .sort();

let failed = 0;
for (const name of suites) {
  const run = spawnSync(process.execPath, [join(outDir, "tests", `${name}.js`)], {
    cwd: root,
    encoding: "utf8",
    // A fixed US timezone makes local-date behaviour deterministic on any
    // machine (see dates-test).
    env: { ...process.env, TZ: "America/Los_Angeles" },
  });
  const output = (run.stdout ?? "") + (run.stderr ?? "");
  const ok = run.status === 0;
  if (!ok) failed++;
  const lines = output.trim().split("\n");
  console.log(`${ok ? "pass" : "FAIL"}  ${name}  ${lines[lines.length - 1] ?? ""}`);
  if (!ok || verbose) {
    for (const line of lines) {
      if (verbose || /FAIL|Error|expected|actual/.test(line)) console.log(`      ${line}`);
    }
  }
}

console.log(`\n${suites.length - failed}/${suites.length} suites passed`);
process.exit(failed === 0 ? 0 : 1);
