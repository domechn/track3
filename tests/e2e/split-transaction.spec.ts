import { expect, test } from "@playwright/test";
import { installTauriBridge } from "./fidelity-desktop-scenes";

const btc = (page: import("@playwright/test").Page) => page.evaluate(() => (window as any).__e2eInvoke("plugin:sql|select", {
  query: "SELECT id, amount, price, txnType, wallet, uuid, txnCreatedAt FROM transactions WHERE symbol = 'BTC' ORDER BY id",
  values: [],
}) as Promise<Array<{ id: number; amount: number; price: number; txnType: string; wallet: string; uuid: string; txnCreatedAt: string }>>);

test("a transaction is split into parts in one commit from the edit dialog", async ({ page }) => {
  await installTauriBridge(page, { fidelityDesktop: "full" });
  await page.goto("/#/coins/BTC");
  const firstRow = page.locator(".coin-fidelity-transactions tbody tr").first();
  await expect(firstRow).toBeVisible({ timeout: 40_000 });
  const before = await btc(page);
  await firstRow.getByRole("button", { name: /Edit.*transaction/i }).click();
  await page.getByRole("dialog", { name: "Edit transaction" }).getByRole("button", { name: "Split" }).click();
  const dialog = page.getByRole("dialog", { name: "Split transaction" });
  const form = dialog.locator("form.split-transaction");
  await expect(form).toHaveAttribute("data-state", "idle");
  await expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled();
  const total = (await dialog.getByRole("textbox", { name: "Part 2 amount" }).inputValue());
  const original = before.find((row) => String(row.amount) === total)!;
  expect(original).toBeTruthy();

  await dialog.getByRole("textbox", { name: "Part 1 amount" }).fill("999999");
  await expect(form).toHaveAttribute("data-state", "invalid");
  await expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Part 1 amount" }).fill("0.01");
  await dialog.getByRole("combobox", { name: "Part 1 type" }).click();
  await page.getByRole("option", { name: "deposit", exact: true }).click();
  await expect(form).toHaveAttribute("data-state", "editing");
  await expect(dialog.getByRole("status")).toHaveAttribute("data-balanced", "true");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Transaction split into 2 parts.").first()).toBeVisible();

  const after = await btc(page);
  expect(after).toHaveLength(before.length + 1);
  expect(after.some((row) => row.id === original.id)).toBe(false);
  const parts = after.filter((row) => !before.some((old) => old.id === row.id));
  expect(parts.map((row) => row.txnType)).toEqual(["deposit", original.txnType]);
  expect(parts[0].amount).toBe(0.01);
  expect(parts[0].amount + parts[1].amount).toBeCloseTo(original.amount, 12);
  for (const part of parts) {
    expect([part.wallet, part.uuid, part.txnCreatedAt, part.price]).toEqual([original.wallet, original.uuid, original.txnCreatedAt, original.price]);
  }
  await expect(page.locator(".coin-fidelity-transactions")).toContainText(`All ${after.length}`);
});
