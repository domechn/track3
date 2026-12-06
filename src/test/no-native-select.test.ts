import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

function violations(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return violations(path);
    if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) return [];
    return readFileSync(path, "utf8").split("\n").flatMap((line, index) =>
      /<select\b/.test(line) && !/\/\/ native-select-ok: \S/.test(line) ? [`${path}:${index + 1}`] : []);
  });
}

it("keeps native selects out of app TSX unless a line explains the exception", () => {
  expect(violations(join(process.cwd(), "src"))).toEqual([]);
});
