// Fiat Others holdings against the released 0.9.32 (see tests/compat/README.md).
// The new build writes a fiat holding; the real app-v0.9.32 code (TS refresh, transactions,
// export/import, live values and Rust persistence) consumes it; the new build reads the result.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const tag = process.env.TRACK3_COMPAT_TAG ?? "app-v0.9.32";
const worktree = resolve(root, ".compat/fiat-0932");
const forward = resolve(root, "tests/compat/forward");
const test = "src/test/compat/fiat-0932.test.ts";
const env = { ...process.env, TRACK3_COMPAT_FORWARD: forward, TRACK3_COMPAT_SUITE: "fiat-0932" };

function run(command, args, cwd, extraEnv = {}) {
  const result = spawnSync("timeout", ["900", command, ...args], {
    cwd, env: { ...env, ...extraEnv }, stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.status}`);
}

rmSync(resolve(forward, "fiat-0932"), { recursive: true, force: true });
mkdirSync(resolve(root, ".compat"), { recursive: true });
let added = false;
try {
  run("corepack", ["yarn", "vitest", "run", test], root, { TRACK3_COMPAT_MODE: "produce" });
  if (existsSync(worktree)) throw new Error(`Existing worktree at ${worktree}`);
  run("git", ["worktree", "add", "--detach", worktree, tag], root);
  added = true;
  run("corepack", ["yarn", "install", "--immutable"], worktree);
  mkdirSync(resolve(worktree, "src/test/compat"), { recursive: true });
  copyFileSync(resolve(root, test), resolve(worktree, test));
  cpSync(resolve(forward, "fiat-0932"), resolve(worktree, "tests/compat/forward/fiat-0932"), { recursive: true });
  run("corepack", ["yarn", "vitest", "run", test], worktree, { TRACK3_COMPAT_MODE: "consume" });
  cpSync(resolve(worktree, "tests/compat/forward/fiat-0932"), resolve(forward, "fiat-0932"), { recursive: true });

  const oldRust = resolve(worktree, "src-tauri/pure-tests/src");
  copyFileSync(resolve(root, "tests/compat/fiat-0932.rs"), resolve(oldRust, "fiat_compat.rs"));
  appendFileSync(resolve(oldRust, "lib.rs"), "\n#[cfg(test)] mod fiat_compat;\n");
  run("cargo", ["test", "--locked", "-p", "track3-pure-tests", "--lib", "released_0932_persists_fiat_rows_written_by_the_new_build"],
    resolve(worktree, "src-tauri"), { CARGO_TARGET_DIR: resolve(root, "src-tauri/target") });

  run("corepack", ["yarn", "vitest", "run", test], root, { TRACK3_COMPAT_MODE: "verify" });
} finally {
  if (added) run("git", ["worktree", "remove", "--force", worktree], root);
  if (!process.env.TRACK3_COMPAT_KEEP) rmSync(resolve(forward, "fiat-0932"), { recursive: true, force: true });
}
