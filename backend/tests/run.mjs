import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const testRoot = path.resolve("tests");
const directory = mkdtempSync(path.join(testRoot, ".tmp-"));
// Prisma 5's Windows engine expects the SQLite file to exist for migrate deploy.
writeFileSync(path.join(directory, "test.db"), "");
const env = { ...process.env, DATABASE_URL: `file:../tests/${path.basename(directory)}/test.db`, SONIOX_API_KEY: "", OPENROUTER_API_KEY: "" };
try {
  const migrate = spawnSync(process.execPath, [require.resolve("prisma/build/index.js"), "migrate", "deploy"], { env, stdio: "inherit" });
  if (migrate.status !== 0) process.exitCode = migrate.status ?? 1;
  else {
    const files = readdirSync(new URL(".", import.meta.url)).filter((file) => file.endsWith(".test.ts")).map((file) => path.join("tests", file));
    const run = spawnSync(process.execPath, ["--import", "tsx", "--test", ...files], { env, stdio: "inherit" });
    process.exitCode = run.status ?? 1;
  }
} finally {
  const resolved = path.resolve(directory);
  if (resolved.startsWith(testRoot + path.sep) && path.basename(resolved).startsWith(".tmp-")) rmSync(resolved, { recursive: true, force: true });
}
