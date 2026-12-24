import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = resolve(__dirname, "../..");
type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string> };
const files = [
  ...readdirSync(join(root, ".github/workflows")).filter((name) => /\.ya?ml$/.test(name)).map((name) => join(".github/workflows", name)),
  ".github/actions/setup-web/action.yml",
];

describe("GitHub workflows", () => {
  it("pin every third-party action to a full commit SHA", () => {
    for (const file of files) {
      for (const [, ref] of readFileSync(join(root, file), "utf8").matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
        if (ref.startsWith("./")) continue;
        expect(ref, `${file}: ${ref}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("builds the frontend before the signing step, without the signing key", () => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/publish.yaml"), "utf8"));
    const steps: Step[] = workflow.jobs["publish-tauri"].steps;
    const signing = steps.findIndex((step) => step.env?.TAURI_SIGNING_PRIVATE_KEY !== undefined);
    const build = steps.findIndex((step) => step.run?.trim() === "corepack yarn build");
    expect(signing).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(0);
    expect(build).toBeLessThan(signing);
    steps.forEach((step, index) => {
      if (index !== signing) expect(JSON.stringify(step), step.name ?? step.uses).not.toContain("TAURI_PRIVATE_KEY");
    });
    // The release config removes beforeBuildCommand, so `tauri build` does not run the npm build again with the key set.
    expect(steps[signing].with?.args).toContain("--config src-tauri/tauri.release.conf.json");
    const release = JSON.parse(readFileSync(join(root, "src-tauri/tauri.release.conf.json"), "utf8"));
    expect(release.build).toEqual({ beforeBuildCommand: null });
    expect(JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).build.beforeBuildCommand).toBe("yarn build");
  });
});
