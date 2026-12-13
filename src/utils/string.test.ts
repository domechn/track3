import { expect, it } from "vitest";
import { insertEllipsis } from "./string";

it("fits the ellipsis within a four character limit", () => {
  expect(insertEllipsis("abcdef", 4)).toBe("a...");
  expect(insertEllipsis("abcdef", 2)).toBe("..");
});
