import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./tauri-bridge";

const output = process.env.FIAT_SHOTS_DIR ?? "test-results/others-fiat";

const copy = {
  en: { tab: /^Custom assets \d+$/, addLegacy: "Add Symbol", addWide: "Add custom asset", symbol: "Symbol", code: "Symbol", amount: "Amount",
    saveLegacy: "Save changes", saveWide: "Add asset", yes: "Yes", change: (code: string) => `Fiat: change the type of ${code}`, setAsFiat: "Set CAD as fiat currency",
    question: /Is this the fiat currency TWD \(New Taiwan dollar\)\?/i },
  zh: { tab: /^自定义资产 \d+$/, addLegacy: "新增币种", addWide: "添加自定义资产", symbol: "币种", code: "代码", amount: "数量",
    saveLegacy: "保存修改", saveWide: "添加资产", yes: "是", change: (code: string) => `法币：更改 ${code} 的类型`, setAsFiat: "将 CAD 设为法币",
    question: /这是法币 TWD（.+）吗？/ },
} as const;

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true }).filter({ visible: true });
}

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${output}/${name}.png`, animations: "disabled" });
}

for (const width of [1280, 1600] as const) for (const locale of ["en", "zh"] as const) {
  test(`adds a fiat Others entry on desktop ${width}px (${locale})`, async ({ page }) => {
    mkdirSync(output, { recursive: true });
    const text = copy[locale];
    const wide = width >= 1500;
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript((value) => localStorage.setItem("track3-ui-locale", value), locale);
    const bridge = await installTauriBridge(page, { othersFiatFixture: true });
    await page.goto("/#/settings/configuration?section=sources");
    const tabs = page.locator(wide ? ".t3-fidelity-source-tabs" : ".t3-settings-source-tabs");
    await tabs.getByRole("button", { name: text.tab }).click();

    // The list labels the confirmed fiat row and offers Set as fiat on the unanswered CAD row.
    await expect(button(page, text.setAsFiat)).toBeVisible();
    await expect(button(page, text.change("HKD"))).toBeVisible();
    // The saved row is stored as "HKD..FIAT"; the app only ever shows the plain code.
    await expect(page.getByText(/\.\.FIAT/)).toHaveCount(0);
    await shot(page, `desktop-${width}-${locale}-list`);

    if (wide) {
      await page.locator(".t3-fidelity-source-add").first().click();
      await page.getByLabel(text.code, { exact: true }).fill("twd");
      await page.getByLabel(text.amount, { exact: true }).fill("30000");
      await page.getByRole("button", { name: text.saveWide }).click();
    } else {
      await page.getByRole("button", { name: text.addLegacy }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel(text.symbol, { exact: true }).fill("twd");
      await dialog.getByLabel(text.amount, { exact: true }).fill("30000");
      await dialog.getByRole("button", { name: text.saveLegacy }).click();
    }
    const question = page.locator('[data-testid="fiat-kind-question"][data-state="asking"]');
    await expect(question).toContainText(text.question);
    await shot(page, `desktop-${width}-${locale}-prompt`);
    // Nothing is saved while the question is open.
    expect(bridge.generalConfiguration()).not.toContain("TWD");
    await question.getByRole("button", { name: text.yes, exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect.poll(() => bridge.generalConfiguration()).toMatch(/- symbol: TWD\n\s+amount: 30000\n(?:\s+alias: .*\n)?\s+kind: fiat\n\s+kindSymbol: TWD\n/);

    await button(page, text.setAsFiat).click();
    await expect.poll(() => bridge.generalConfiguration()).toMatch(/- symbol: CAD\n\s+amount: 250\n(?:\s+alias: .*\n)?\s+kind: fiat\n\s+kindSymbol: CAD\n/);
    // Entries that already existed keep their fields; NOVA is untouched.
    expect(bridge.generalConfiguration()).toMatch(/- symbol: NOVA\n\s+amount: 1200\n\s+price:/);
    const nova = bridge.generalConfiguration().split("- symbol: NOVA")[1].split("- symbol:")[0];
    expect(nova).toContain("kind: manual");
    expect(nova).not.toContain("kind: fiat");
    for (const code of ["HKD", "TWD", "CAD"]) await expect(button(page, text.change(code))).toBeVisible();
    await expect(button(page, text.setAsFiat)).toHaveCount(0);
    if (wide) {
      // CAD is valued from the saved rate (1.37 per USD) before any refresh; TWD has no rate and keeps the dash.
      const row = (name: string) => page.locator(".t3-fidelity-source-row.custom").filter({ hasText: name });
      await expect(row("CAD · 250")).toContainText("$182.48");
      await expect(row("TWD · 30,000").locator(".t3-fidelity-source-value")).toHaveText("—");
    }
    await shot(page, `desktop-${width}-${locale}-list-after`);
  });
}
