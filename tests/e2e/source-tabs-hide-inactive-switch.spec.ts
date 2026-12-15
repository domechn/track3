import { expect, test, type Page } from "@playwright/test";
import { seedSettingsA, settingsASql } from "./fidelity-settings-a-scenes";

const sourceRoute = "/#/settings/configuration?section=sources";

async function seedHiddenExchanges(page: Page, count: number) {
  const exchanges = Array.from({ length: count + 1 }, (_, index) => ({
    name: "binance",
    alias: `Exchange ${index}`,
    initParams: { apiKey: `fixture-key-${index}`, secret: "fixture-secret" },
    active: index === 0,
  }));
  await settingsASql(page, "UPDATE configuration SET data = ? WHERE id = 10",
    [`!ent:e2e:${JSON.stringify({ exchanges })}`]);
}

async function expectCountFits(page: Page, count: number, mobile: boolean) {
  const toolbar = page.locator(mobile ? ".t3-mobile-hide-inactive-source-control"
    : ".t3-fidelity-source-tabs:visible, .t3-settings-source-tabs:visible");
  const label = toolbar.locator(mobile ? "#mobileHiddenInactiveSourceCount" : "#hiddenInactiveSourceCount");
  await expect(label).toHaveText(new RegExp(`${count}$`));
  const bounds = await toolbar.evaluate((element, isMobile) => {
    const count = element.querySelector(isMobile ? "#mobileHiddenInactiveSourceCount" : "#hiddenInactiveSourceCount")!;
    const countBox = count.getBoundingClientRect();
    const toolbarBox = element.getBoundingClientRect();
    return {
      countRight: countBox.right,
      toolbarRight: toolbarBox.right,
      countScroll: count.scrollWidth,
      countClient: count.clientWidth,
      toolbarScroll: element.scrollWidth,
      toolbarClient: element.clientWidth,
      documentScroll: document.documentElement.scrollWidth,
      viewport: innerWidth,
    };
  }, mobile);
  expect(bounds.countRight).toBeLessThanOrEqual(bounds.toolbarRight - (mobile ? 0 : 2));
  expect(bounds.countScroll).toBeLessThanOrEqual(bounds.countClient);
  expect(bounds.toolbarScroll).toBeLessThanOrEqual(bounds.toolbarClient);
  expect(bounds.documentScroll).toBeLessThanOrEqual(bounds.viewport);
  return bounds;
}

async function measureSwitch(page: Page, mobile: boolean) {
  const control = page.locator(mobile ? ".t3-mobile-hide-inactive-source-control #hideInactive"
    : ".t3-fidelity-source-tabs:visible #hideInactive, .t3-settings-source-tabs:visible #hideInactive");
  await expect(control).toBeVisible();
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const thumb = element.querySelector("span")!;
    const thumbBox = thumb.getBoundingClientRect();
    const style = getComputedStyle(element);
    const track = getComputedStyle(element, "::before");
    return {
      width: box.width, height: box.height,
      thumbWidth: thumbBox.width, thumbHeight: thumbBox.height,
      thumbDisplay: getComputedStyle(thumb).display,
      thumbRadius: getComputedStyle(thumb).borderRadius,
      padding: style.padding,
      trackWidth: track.width, trackHeight: track.height,
    };
  });
}

function expectDesktopPill(box: Awaited<ReturnType<typeof measureSwitch>>) {
  expect(box.width).toBeCloseTo(34, 3);
  expect(box.height).toBeCloseTo(20, 3);
  expect(box.padding).toBe("0px");
  expect(box.thumbWidth).toBeCloseTo(16, 3);
  expect(box.thumbHeight).toBeCloseTo(16, 3);
  expect(box.thumbDisplay).not.toBe("none");
  expect(["50%", "9999px"]).toContain(box.thumbRadius);
}

test.describe("desktop source toolbar", () => {
  test("keeps the pill and hidden count inside the toolbar across layouts, locales, and themes", async ({ page }) => {
    test.skip(test.info().project.name !== "desktop");
    test.setTimeout(180_000);
    await seedSettingsA(page, { page: "sources", name: "default" });
    await settingsASql(page, "UPDATE configuration SET data = replace(data, 'hideInactive: false', 'hideInactive: true') WHERE id = 12");
    await seedHiddenExchanges(page, 3);
    await page.goto(sourceRoute);

    const measurements: unknown[] = [];
    for (const width of [800, 1024, 1280, 1440, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      const combinations = [800, 1280, 1600].includes(width)
        ? [["en", "light"], ["en", "dark"], ["zh", "light"], ["zh", "dark"]]
        : [["en", "dark"]];
      for (const [locale, theme] of combinations) {
        await page.addInitScript(({ locale, theme }) => {
          localStorage.setItem("track3-ui-locale", locale);
          localStorage.setItem("track3-ui-theme", theme);
        }, { locale, theme });
        await page.reload();
        const box = await measureSwitch(page, false);
        expectDesktopPill(box);
        const bounds = await expectCountFits(page, 3, false);
        measurements.push({ width, locale, theme, switch: [box.width, box.height],
          thumb: [box.thumbWidth, box.thumbHeight], countRight: bounds.countRight,
          toolbarRight: bounds.toolbarRight, overflow: bounds.documentScroll - bounds.viewport });
      }

      await seedHiddenExchanges(page, 12);
      await page.reload();
      expectDesktopPill(await measureSwitch(page, false));
      await expectCountFits(page, 12, false);

      const tabs = page.locator(width >= 1500 ? ".t3-fidelity-source-tabs" : ".t3-settings-source-tabs");
      await tabs.getByRole("button", { name: /Wallets|钱包/ }).click();
      await expect(page.locator("#hiddenInactiveSourceCount")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await seedHiddenExchanges(page, 3);
    }

    await page.reload();
    await page.locator(".t3-fidelity-source-add").click();
    await expect(page.locator(".t3-fidelity-source-page")).toHaveAttribute("data-editor-open", "true");
    expectDesktopPill(await measureSwitch(page, false));
    console.log("SOURCE_SWITCH_AFTER_DESKTOP", JSON.stringify(measurements));
  });
});

test.describe("phone source filter", () => {
  test.use({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, reducedMotion: "reduce",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });

  test("keeps its touch target, track, thumb, and count visible", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile");
    test.setTimeout(120_000);
    await seedSettingsA(page, { page: "sources", name: "default" });
    await settingsASql(page, "UPDATE configuration SET data = replace(data, 'hideInactive: false', 'hideInactive: true') WHERE id = 12");
    await page.goto(sourceRoute);
    for (const locale of ["en", "zh"]) for (const theme of ["light", "dark"]) {
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem("track3-ui-locale", locale);
        localStorage.setItem("track3-ui-theme", theme);
      }, { locale, theme });
      for (const count of [3, 12]) {
        await seedHiddenExchanges(page, count);
        await page.reload();
        const box = await measureSwitch(page, true);
        expect(box.width).toBeCloseTo(44, 3);
        expect(box.height).toBeCloseTo(44, 3);
        expect(box.trackWidth).toBe("34px");
        expect(box.trackHeight).toBe("20px");
        expect(box.thumbWidth).toBeCloseTo(16, 3);
        expect(box.thumbHeight).toBeCloseTo(16, 3);
        expect(["50%", "9999px"]).toContain(box.thumbRadius);
        await expectCountFits(page, count, true);
      }
    }
    await page.getByRole("tab", { name: /Wallets|钱包/ }).click();
    await expect(page.locator("#mobileHiddenInactiveSourceCount")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
