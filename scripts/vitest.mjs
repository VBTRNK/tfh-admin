// Runs Vitest from the working directory with an upper-case drive letter.
// On Windows a shell may start in `c:\...` while Node resolves modules under
// `C:\...`; Vitest then loads itself twice and every file fails with "failed
// to find the current suite". Elsewhere this only passes the arguments on.
import { spawnSync } from "node:child_process";
import path from "node:path";

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const bin = path.join(cwd, "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], {
  cwd,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
