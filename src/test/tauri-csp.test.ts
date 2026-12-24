import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const root = resolve(__dirname, "../..");
const readConfig = (name: string) =>
  JSON.parse(readFileSync(join(root, "src-tauri", name), "utf8")) as { [key: string]: Json };

// Tauri applies tauri.<platform>.conf.json with json_patch::merge (RFC 7396).
function mergePatch(target: Json, patch: Json): Json {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out: { [key: string]: Json } =
    target !== null && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key] ?? null, value);
  }
  return out;
}

const base = readConfig("tauri.conf.json");
const csp = (config: Json) =>
  ((config as { app: { security: { csp: Record<string, string> } } }).app.security.csp);

describe.each([
  ["tauri.ios.conf.json", ["productName", "identifier", "bundle"]],
  ["tauri.macos.conf.json", []],
])("%s CSP override", (file, otherTopLevelKeys) => {
  const patch = readConfig(file);
  const merged = mergePatch(base, patch) as { [key: string]: Json };

  it("adds 'unsafe-eval' for WebKit without 'wasm-unsafe-eval' and keeps the base directives", () => {
    expect(csp(merged)["script-src"]).toBe("'self' 'wasm-unsafe-eval' 'unsafe-eval'");
    const { "script-src": _base, ...rest } = csp(base);
    const { "script-src": _merged, ...mergedRest } = csp(merged);
    expect(mergedRest).toEqual(rest);
  });

  it("only overrides script-src inside app and leaves the rest of the config untouched", () => {
    expect(patch.app).toEqual({ security: { csp: { "script-src": expect.any(String) } } });
    expect(Object.keys(patch).filter((k) => k !== "app").sort()).toEqual([...otherTopLevelKeys].sort());
    const { app: _app, ...mergedOther } = merged;
    const { app: _baseApp, ...baseOther } = base;
    for (const key of Object.keys(baseOther).filter((k) => !otherTopLevelKeys.includes(k))) {
      expect(mergedOther[key]).toEqual(baseOther[key]);
    }
    const { security: mergedSecurity, ...mergedAppRest } = merged.app as { [key: string]: Json };
    const { security: baseSecurity, ...baseAppRest } = base.app as { [key: string]: Json };
    expect(mergedAppRest).toEqual(baseAppRest);
    const { csp: _a, ...mergedSecRest } = mergedSecurity as { [key: string]: Json };
    const { csp: _b, ...baseSecRest } = baseSecurity as { [key: string]: Json };
    expect(mergedSecRest).toEqual(baseSecRest);
  });
});
