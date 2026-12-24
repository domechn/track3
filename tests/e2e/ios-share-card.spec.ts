import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

test.beforeEach(({}, info) => test.skip(info.project.name !== "mobile"));

const output = process.env.SHARE_SHOTS_DIR ?? "/tmp/track3-share-card";
const userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const sourceStrings = ["Ledger cold wallet", "bc1qfidelityledgerwallet", "0x4f", "Binance", "OKX", "Interactive Brokers", "wallet"];
const money = /[$¥€£₩]\s?\d/;
const moneySwitches = ["Total value", "Profit/loss amount", "Per-coin amount and price"];

async function choose(page: Page, group: string, option: string) {
  await page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option, exact: true }).click();
}

test("Phone Overview shares a locally drawn PNG through the iOS share sheet", async ({ browser }) => {
  test.setTimeout(180_000);
  mkdirSync(output, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, userAgent, isMobile: true, hasTouch: true,
    colorScheme: "dark", reducedMotion: "reduce", timezoneId: "UTC",
  });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-10-31T12:00:00Z"));
    await page.addInitScript(() => localStorage.setItem("track3-ui-theme", "dark"));
    const bridge = await installTauriBridge(page, { fidelitySample: "full" });
    await page.goto("/#/overview");
    await expect(page.locator(".fd-overview-hero .fd-overview-value")).toHaveText("$763,809.27", { timeout: 30_000 });
    await page.locator(".fd-overview-head").getByRole("button", { name: "Share" }).click();
    const sheet = page.getByRole("dialog", { name: "Share image" });
    const layout = sheet.locator(".t3-share-layout");
    await expect(layout).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    for (const name of moneySwitches) await expect(sheet.getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    const canvas = sheet.getByTestId("share-card-canvas");
    await expect(canvas).toHaveAttribute("aria-label", /Return · 30D: (?:[+−]\d|—)/);
    const alt = (await canvas.getAttribute("aria-label"))!;
    expect(alt).not.toMatch(money);
    for (const text of sourceStrings) expect(alt).not.toContain(text);
    await page.screenshot({ path: `${output}/phone-sheet.png` });

    const capture = async (name: string) => {
      const shares = bridge.shares();
      await sheet.getByRole("button", { name: "Share image" }).click();
      await expect(layout).toHaveAttribute("data-action", "shared");
      expect(bridge.shares()).toBe(shares + 1);
      const png = bridge.lastPng();
      expect(png?.path).toMatch(/^\/e2e\/cache\/[0-9a-f-]{36}\/track3-share-\d{4}-\d{2}-\d{2}\.png$/);
      expect(png!.bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
      writeFileSync(`${output}/${name}.png`, png!.bytes);
    };
    for (const theme of ["Dark", "Light"]) {
      await choose(page, "Theme", theme);
      for (const orientation of ["Portrait", "Landscape"]) {
        await choose(page, "Orientation", orientation);
        await capture(`phone-${theme.toLowerCase()}-${orientation.toLowerCase()}-money-hidden`);
      }
    }
    for (const name of moneySwitches) await sheet.getByRole("switch", { name }).click();
    await choose(page, "Chart", "Bars");
    await choose(page, "Range", "7D");
    await expect(canvas).toHaveAttribute("aria-label", /Total value: \$763,809\.27/);
    for (const text of sourceStrings) expect(await canvas.getAttribute("aria-label")).not.toContain(text);
    for (const theme of ["Dark", "Light"]) {
      await choose(page, "Theme", theme);
      for (const orientation of ["Portrait", "Landscape"]) {
        await choose(page, "Orientation", orientation);
        await capture(`phone-${theme.toLowerCase()}-${orientation.toLowerCase()}-money-shown`);
      }
    }
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);
    await page.locator(".fd-overview-head").getByRole("button", { name: "Share" }).click();
    await expect(layout).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    for (const name of moneySwitches) await expect(sheet.getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
  } finally {
    await context.close();
  }
});
