import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./tauri-bridge";

// "Combine fiat into USD" on desktop: off by default, display only, one fiat USD row with a
// per-currency detail. Screenshots go to GROUP_FIAT_SHOTS_DIR.
const output = process.env.GROUP_FIAT_SHOTS_DIR ?? "test-results/group-fiat";

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${output}/${name}.png`, animations: "disabled", fullPage: true });
}

const holdingSymbols = (page: Page) => page.locator(".t3-holdings-panel .t3-holdings-row strong").allTextContents();
const fiatSwitch = (page: Page) => page.getByTestId("currency-settings").getByRole("switch", { name: "Combine fiat into USD" });

test("combines fiat cash into one USD row on desktop and leaves stored data unchanged", async ({ page }) => {
  mkdirSync(output, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  const bridge = await installTauriBridge(page, { groupFiatFixture: true });
  const stored = bridge.dumpDatabase([{ table: "configuration", where: "id = 12" }]);
  const general = bridge.generalConfiguration();

  // Off by default: every currency is its own row.
  await page.goto("/#/overview");
  await expect.poll(() => holdingSymbols(page)).toEqual(expect.arrayContaining(["EUR", "JPY", "GBP", "USDT", "AAPL"]));
  await shot(page, "desktop-overview-off");

  await page.goto("/#/settings/configuration?section=currency");
  const control = fiatSwitch(page);
  await expect(control).toHaveAttribute("aria-checked", "false");
  const rows = await page.getByTestId("currency-settings").locator(".setting-row b").allTextContents();
  expect(rows.indexOf("Combine fiat into USD")).toBe(rows.indexOf("Group USD stablecoins") + 1);
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => bridge.generalConfiguration()).toContain("groupFiat: true");
  await shot(page, "desktop-settings-on");

  await page.goto("/#/overview");
  await expect.poll(() => holdingSymbols(page)).toEqual(expect.arrayContaining(["BTC", "USD", "USDT", "AAPL"]));
  const symbols = await holdingSymbols(page);
  for (const code of ["EUR", "JPY", "GBP"]) expect(symbols).not.toContain(code);
  const fiatRow = page.locator(".t3-holdings-row").filter({ has: page.getByTestId("combined-fiat-badge") });
  await expect(fiatRow).toHaveCount(1);
  // 1200 EUR value + 1000 JPY + 500 USD cash + 127 GBP; the 7D move is the euro rate alone.
  await expect(fiatRow).toContainText("$2,827");
  await expect(fiatRow).toContainText("+3.7%");
  await shot(page, "desktop-overview-on");

  await fiatRow.click();
  const detail = page.getByTestId("combined-fiat-detail");
  await expect(detail).toHaveAttribute("data-state", "ready");
  await expect(detail.getByTestId("combined-fiat-part")).toHaveCount(4);
  await expect(detail.getByTestId("combined-fiat-part").first()).toContainText("1,000.00 EUR");
  await expect(detail.getByTestId("combined-fiat-flow")).toHaveText("$0.00");
  await expect(detail.getByTestId("combined-fiat-fx")).toHaveText("+$100.00");
  await shot(page, "desktop-detail");

  await page.goto("/#/comparison");
  await expect(page.locator(".analyze-comparison")).toHaveAttribute("data-state", "loaded");
  await shot(page, "desktop-comparison-on");
  await expect(page.locator(".t3-cmp-table th, table th").filter({ hasText: "Fiat cash" })).toHaveCount(1);
  await page.goto("/#/summary");
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(/Summary/);
  await page.waitForTimeout(1500);
  await shot(page, "desktop-summary-on");
  await page.goto("/#/wallets");
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(/Wallets|Sources/);
  await page.waitForTimeout(1500);
  await shot(page, "desktop-wallets-on");

  await page.goto("/#/settings/configuration?section=currency");
  await fiatSwitch(page).click();
  await expect(fiatSwitch(page)).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => bridge.generalConfiguration()).toBe(general);
  // Everything else in the database is exactly as before the switch was used.
  expect(bridge.dumpDatabase([{ table: "configuration", where: "id = 12" }])).toBe(stored);
  await page.goto("/#/overview");
  await expect.poll(() => holdingSymbols(page)).toEqual(expect.arrayContaining(["EUR", "JPY", "GBP"]));
});
