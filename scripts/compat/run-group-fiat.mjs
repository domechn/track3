// "Combine fiat into USD" (configs.groupFiat) against released builds (see tests/compat/README.md).
// The new build saves the setting; the real release code loads and saves that configuration;
// the new build reads the result. Runs app-v0.9.33 and app-v0.9.32 unless TRACK3_COMPAT_TAGS is set.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const tags = (process.env.TRACK3_COMPAT_TAGS ?? "app-v0.9.33,app-v0.9.32").split(",").map((tag) => tag.trim()).filter(Boolean);
const forward = resolve(root, "tests/compat/forward");
const fixtures = resolve(forward, "group-fiat");
const test = "src/test/compat/group-fiat.test.ts";
const env = { ...process.env, TRACK3_COMPAT_FORWARD: forward, TRACK3_COMPAT_SUITE: "group-fiat" };

function run(command, args, cwd, extraEnv = {}) {
  const result = spawnSync("timeout", ["900", command, ...args], {
    cwd, env: { ...env, ...extraEnv }, stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.status}`);
}

mkdirSync(resolve(root, ".compat"), { recursive: true });
for (const tag of tags) {
  const worktree = resolve(root, `.compat/group-fiat-${tag.replace(/[^\w.-]/g, "_")}`);
  rmSync(fixtures, { recursive: true, force: true });
  let added = false;
  try {
    run("corepack", ["yarn", "vitest", "run", test], root, { TRACK3_COMPAT_MODE: "produce" });
    if (existsSync(worktree)) throw new Error(`Existing worktree at ${worktree}`);
    run("git", ["worktree", "add", "--detach", worktree, tag], root);
    added = true;
    run("corepack", ["yarn", "install", "--immutable"], worktree);
    mkdirSync(resolve(worktree, "src/test/compat"), { recursive: true });
    copyFileSync(resolve(root, test), resolve(worktree, test));
    cpSync(fixtures, resolve(worktree, "tests/compat/forward/group-fiat"), { recursive: true });
    run("corepack", ["yarn", "vitest", "run", test], worktree, { TRACK3_COMPAT_MODE: "consume" });
    cpSync(resolve(worktree, "tests/compat/forward/group-fiat"), fixtures, { recursive: true });
    run("corepack", ["yarn", "vitest", "run", test], root, { TRACK3_COMPAT_MODE: "verify" });
    console.log(`group-fiat compat: ${tag} ok`);
  } finally {
    if (added) run("git", ["worktree", "remove", "--force", worktree], root);
    if (!process.env.TRACK3_COMPAT_KEEP) rmSync(fixtures, { recursive: true, force: true });
  }
}
