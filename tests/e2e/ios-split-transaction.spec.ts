import { expect, test } from "@playwright/test";
import { installTauriBridge } from "./fidelity-scenes";

test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

test("the phone splits a transaction from the edit sheet with 44px controls", async ({ page }) => {
  await installTauriBridge(page, { fidelitySample: "BTC" });
  await page.goto("/#/coins/BTC");
  await expect(page.locator(".fd-coin")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  const count = () => page.evaluate(async () => (await (window as any).__e2eInvoke("plugin:sql|select", {
    query: "SELECT COUNT(*) AS n, SUM(amount) AS total FROM transactions WHERE symbol = 'BTC'", values: [],
  }))[0] as { n: number; total: number });
  const before = await count();
  await page.locator(".fd-tx-row").first().click();
  await page.getByRole("button", { name: "Edit type or price" }).click();
  await page.locator(".fd-edit-footer").getByRole("button", { name: "Split" }).click();
  const sheet = page.getByRole("dialog", { name: "Split transaction" });
  const form = sheet.locator("form.split-transaction");
  await expect(form).toHaveAttribute("data-state", "idle");
  for (const box of await form.locator("input:not([type=checkbox]), select, button").evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
  await sheet.getByRole("textbox", { name: "Part 1 amount" }).fill("0.001");
  await expect(form).toHaveAttribute("data-state", "editing");
  await sheet.getByRole("button", { name: "Apply" }).click();
  await expect(sheet).toHaveCount(0);
  const after = await count();
  expect(after.n).toBe(before.n + 1);
  expect(after.total).toBeCloseTo(before.total, 9);
});
