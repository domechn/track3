import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

// Review screenshots of the sidebar Share item; set SIDEBAR_SHOTS_DIR to keep them somewhere else.
const output = process.env.SIDEBAR_SHOTS_DIR ?? "/tmp/track3-sidebar";

for (const theme of ["light", "dark"] as const) {
  test(`desktop ${theme} sidebar shows Share above Settings collapsed and expanded`, async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    mkdirSync(output, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme, reducedMotion: "reduce", timezoneId: "UTC" });
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date("2026-10-31T09:41:00Z"));
      await page.addInitScript((value) => localStorage.setItem("track3-ui-theme", value), theme);
      await installTauriBridge(page, { fidelitySample: "full" });
      await page.goto("/#/summary");
      await expect(page.locator("[data-boot-state='ready']")).toHaveCount(1, { timeout: 30_000 });
      const rail = page.locator("aside.t3-desktop-rail");
      const share = rail.getByRole("button", { name: "Share", exact: true });
      await share.hover();
      await expect(page.getByRole("tooltip")).toHaveText("Share");
      await page.screenshot({ path: `${output}/desktop-${theme}-collapsed.png` });
      await rail.screenshot({ path: `${output}/desktop-${theme}-collapsed-rail.png` });
      await rail.getByRole("button", { name: "Expand sidebar" }).click();
      await expect(share).toHaveText("Share");
      await page.mouse.move(800, 400);
      await page.screenshot({ path: `${output}/desktop-${theme}-expanded.png` });
      await rail.screenshot({ path: `${output}/desktop-${theme}-expanded-rail.png` });
    } finally {
      await context.close();
    }
  });
}
