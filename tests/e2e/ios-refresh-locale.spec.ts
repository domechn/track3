import { expect, test } from "@playwright/test";
import { installTauriBridge } from "./fidelity-scenes";

test.beforeEach(({}, info) => test.skip(info.project.name !== "mobile"));

const userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

for (const [locale, label] of [["en", "Refresh"], ["zh", "刷新"]] as const) {
  test(`top bar refresh keeps its touch target in ${locale}`, async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, userAgent, isMobile: true, hasTouch: true,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await page.addInitScript((language) => localStorage.setItem("track3-ui-locale", language), locale);
      await installTauriBridge(page, { fidelitySample: "full" });
      await page.goto("/#/overview");
      const refresh = page.locator("#app-top-bar .t3-refresh-button");
      await expect(refresh).toHaveAttribute("aria-label", label);
      await expect(refresh.locator("..")).toBeVisible();
      // The compact fidelity top bar hides this control; reveal that same control to check its touch target.
      const box = await refresh.evaluate((button) => {
        const topBar = button.closest("#app-top-bar");
        if (!topBar) throw new Error("Missing top bar");
        topBar.classList.remove("fidelity-overview-topbar");
        const { width, height } = button.getBoundingClientRect();
        topBar.classList.add("fidelity-overview-topbar");
        return { width, height };
      });
      expect(box.width).toBe(44);
      expect(box.height).toBe(44);
    } finally {
      await context.close();
    }
  });
}
