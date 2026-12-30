import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright";

const root = new URL(".", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
// Google's verification token is plain text, not a site page.
const pages = [
  ...readdirSync(root).filter((name) => name.endsWith(".html") && !name.startsWith("google")),
  ...readdirSync(new URL("docs/", root)).filter((name) => name.endsWith(".html")).map((name) => `docs/${name}`),
];

const BASE = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
];
// Cloudflare Web Analytics injects its beacon into every page it serves to browsers; the beacon
// reports to cloudflareinsights.com, or to same-origin /cdn-cgi/rum when the zone sets a version.
// success.html shows a license key, so it keeps blocking all third-party script.
const ANALYTICS = [
  "default-src 'none'",
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self' https://cloudflareinsights.com",
];
const TAIL = ["base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'"];
const EXPECTED = {
  "download.html": [...ANALYTICS, ...TAIL, "trusted-types download-html"],
  "success.html": [...BASE, "connect-src https://api.track3.dev", ...TAIL, "trusted-types 'none'"],
};
const expectedPolicy = (file) => (EXPECTED[file] ?? [...ANALYTICS, ...TAIL, "trusted-types 'none'"]).join("; ");

function head(html) {
  const match = html.match(/<head>([\s\S]*?)<\/head>/);
  assert.ok(match, "page has a head");
  return match[1];
}

test("every page sets the expected CSP and referrer policy first in <head>", () => {
  assert.ok(pages.length >= 16);
  for (const file of pages) {
    const html = read(file);
    const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)" \/>/g)];
    assert.equal(metas.length, 1, `${file}: exactly one CSP meta`);
    assert.equal(metas[0][1], expectedPolicy(file), file);
    assert.doesNotMatch(metas[0][1], /unsafe-|frame-ancestors|report-uri|sandbox|data:|blob:|\*/, file);

    // Only <meta charset> may precede the policy; the referrer policy comes next.
    const tags = [...head(html).matchAll(/<(?:meta|link|script|style|title|base)\b[^>]*>/g)].map(([tag]) => tag);
    assert.match(tags[0], /^<meta charset="utf-8" \/>$/i, file);
    assert.match(tags[1], /^<meta http-equiv="Content-Security-Policy"/, file);
    const referrer = file === "success.html" ? "no-referrer" : "strict-origin-when-cross-origin";
    assert.equal(tags[2], `<meta name="referrer" content="${referrer}" />`, file);
    assert.equal((html.match(/<meta name="referrer"/g) ?? []).length, 1, file);
  }
});

test("pages have no inline script, style, or event handler that the policy would block", () => {
  for (const file of pages) {
    const html = read(file);
    for (const [tag, attrs] of html.matchAll(/<script\b([^>]*)>/g)) {
      const src = attrs.match(/\bsrc="([^"]+)"/)?.[1];
      assert.ok(src, `${file}: inline ${tag}`);
      assert.ok(existsSync(new URL(src, new URL(file, root))), `${file}: ${src} exists`);
      assert.doesNotMatch(src, /^(?:https?:)?\/\//, `${file}: ${src} is same-origin`);
    }
    assert.doesNotMatch(html, /<script\b[^>]*>[^<]+<\/script>/, `${file}: script with a body`);
    assert.doesNotMatch(html, /<style\b/i, `${file}: <style>`);
    assert.doesNotMatch(html, /\sstyle=/i, `${file}: style attribute`);
    assert.doesNotMatch(html, /\son[a-z]+=/i, `${file}: inline event handler`);
    assert.doesNotMatch(html, /javascript:/i, `${file}: javascript: URL`);
  }
});

test("success page strips session_id before any other script or request", () => {
  const tags = [...head(read("success.html")).matchAll(/<(?:meta|link|script)\b[^>]*>/g)].map(([tag]) => tag);
  const first = tags.findIndex((tag) => /^<script|^<link/.test(tag));
  assert.equal(tags[first], '<script src="checkout-session.js">');
  assert.equal(tags[first - 1], '<meta name="referrer" content="no-referrer" />');
});

let browser;
let server;
let origin;
const TYPES = {
  css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json",
  svg: "image/svg+xml", webp: "image/webp", png: "image/png", jpg: "image/jpeg", woff2: "font/woff2",
};

before(async () => {
  server = createServer((request, response) => {
    const file = new URL(`.${decodeURIComponent(request.url.split("?")[0])}`, root);
    try {
      const content = readFileSync(file);
      const type = TYPES[file.pathname.split(".").pop()] ?? "text/html";
      response.writeHead(200, { "Content-Type": type }).end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

/** Opens a page, recording CSP violations, console errors, page errors, and failed loads. */
async function open(file, { routes = {}, init, html } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__csp.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  if (init) await context.addInitScript(init);
  const problems = [];
  const requests = [];
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error" || /Content Security Policy|Trusted Type/i.test(message.text())) {
      problems.push(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("request", (request) => requests.push(request));
  const cancelled = new Set();
  page.on("requestfailed", (request) => {
    if (!cancelled.has(request.url())) problems.push(`failed: ${request.url()} ${request.failure()?.errorText}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  await page.route(/^https?:\/\//, async (route) => {
    const url = route.request().url();
    // Route prefixes may be absolute or relative to the test server.
    for (const [prefix, handler] of Object.entries(routes)) {
      if (url.startsWith(new URL(prefix, origin).href)) {
        return handler(route, () => (cancelled.add(url), route.abort("aborted")));
      }
    }
    if (url.startsWith(origin)) {
      if (!html || route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      return route.fulfill({ response, body: html(await response.text()) });
    }
    problems.push(`unexpected external request: ${url}`);
    return route.abort();
  });
  await page.goto(new URL(file, origin).href, { waitUntil: "networkidle" });
  return {
    page,
    requests,
    async assertClean() {
      // Reach lazy images and run late work before checking.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForLoadState("networkidle");
      const violations = await page.evaluate(() => window.__csp);
      assert.deepEqual(violations, [], `${file}: CSP violations`);
      assert.deepEqual(problems, [], `${file}: console errors or failed loads`);
      await context.close();
    },
  };
}

test("the meta policy is actually enforced in the browser", async () => {
  const { page } = await open("index.html");
  const result = await page.evaluate(async () => {
    window.__csp = [];
    let fetchBlocked = false;
    let htmlBlocked = false;
    try { await fetch("https://example.com/"); } catch { fetchBlocked = true; }
    try { document.createElement("div").innerHTML = "<b>x</b>"; } catch { htmlBlocked = true; }
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { fetchBlocked, htmlBlocked, directives: window.__csp.map((entry) => entry.split(" ")[0]) };
  });
  assert.ok(result.fetchBlocked);
  assert.ok(result.htmlBlocked);
  assert.ok(result.directives.includes("connect-src"), JSON.stringify(result));
  assert.ok(result.directives.includes("require-trusted-types-for"), JSON.stringify(result));
  await page.context().close();
});

test("every page loads without CSP violations or console errors", async () => {
  for (const file of pages) {
    const { page, assertClean } = await open(file);
    // theme.js toggles attributes on the root, favicons, and hero images.
    await page.locator(".theme-control").click();
    await page.locator(".theme-control").click();
    await assertClean();
  }
});

test("download page renders its script and resolves installers under the policy", async () => {
  const { version } = JSON.parse(read("latest.json"));
  const navigations = [];
  // Record the installer navigation and cancel it so the page stays inspectable.
  const github = (route, cancel) => (navigations.push(route.request().url()), cancel());
  const { page, requests, assertClean } = await open("download.html", { routes: { "https://github.com/": github } });
  assert.notEqual((await page.locator("#platformBadge").textContent()).trim(), "");
  assert.ok((await page.locator("#recommendedActions > *").count()) >= 1);
  assert.equal(await page.locator("#manualDownloads .manual-group").count(), 4);
  assert.equal(await page.locator("#manualDownloads [data-download-os]").count(), 9);

  const navigation = page.waitForEvent("requestfailed", (request) => request.url().startsWith("https://github.com/"));
  await page.locator('#manualDownloads [data-download-arch="arm64"][data-download-kind="dmg"]').click();
  await navigation;
  assert.deepEqual(navigations, [
    `https://github.com/domechn/track3/releases/download/app-v${version}/track3_${version}_aarch64.dmg`,
  ]);
  assert.ok(requests.some((request) => request.url() === new URL("latest.json", origin).href));
  await assertClean();
});

test("download page fallback message renders under the policy", async () => {
  const navigations = [];
  const { page, assertClean } = await open("download.html", {
    routes: { "https://github.com/": (route, cancel) => (navigations.push(route.request().url()), cancel()) },
  });
  await page.route(/\/latest\.json$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  const navigation = page.waitForEvent("requestfailed", (request) => request.url().startsWith("https://github.com/"));
  await page.locator('#manualDownloads [data-download-os="windows"][data-download-kind="msi"]').click();
  await navigation;
  await page.locator("#downloadHint p").waitFor();
  assert.match(await page.locator("#downloadHint p").textContent(), /No matching installer found/);
  assert.deepEqual(navigations, ["https://github.com/domechn/track3/releases/latest"]);
  await assertClean();
});

test("success page loads a license for a cs_ session under the policy", async () => {
  const checks = [];
  const api = (route) => {
    checks.push(route.request());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({
        status: "completed",
        license: "T3-TEST-LICENSE",
        planType: "yearly",
        currentPeriodEnd: "2027-06-30T00:00:00Z",
      }),
    });
  };
  const { page, requests, assertClean } = await open("success.html?session_id=cs_test_Fake123&ref=mail#top", {
    routes: { "https://api.track3.dev/": api },
    // Force the copy fallback, which styles a textarea through the CSSOM.
    init: () => Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined }),
  });
  await page.locator("#licenseDetails").waitFor({ state: "visible" });
  assert.equal(await page.locator("#licenseKey").textContent(), "T3-TEST-LICENSE");
  assert.equal(await page.locator("#licensePlan").textContent(), "Plan: Yearly");
  assert.match(await page.locator("#licenseRenewal").textContent(), /^Renewal date: /);

  const url = new URL(page.url());
  assert.equal(url.searchParams.has("session_id"), false);
  assert.equal(url.search, "?ref=mail");
  assert.equal(url.hash, "#top");

  assert.equal(checks.length, 1);
  assert.equal(
    checks[0].url(),
    "https://api.track3.dev/api/stripe?action=checkout-status&session_id=cs_test_Fake123",
  );
  for (const request of requests) {
    const referer = (await request.allHeaders()).referer ?? "";
    assert.doesNotMatch(referer, /cs_test/, `${request.url()} referer`);
  }

  await page.locator("#copyLicense").click();
  await page.locator("#copyFeedback").filter({ hasText: /\S/ }).waitFor();
  await assertClean();
});

// The real Cloudflare Web Analytics beacon, fetched once; these tests skip when it is unreachable.
const BEACON_URL = "https://static.cloudflareinsights.com/beacon.min.js";
let beacon;
async function realBeacon(t) {
  beacon ??= fetch(BEACON_URL, { signal: AbortSignal.timeout(15000) })
    .then((response) => (response.ok ? response.text() : null))
    .catch(() => null);
  const body = await beacon;
  if (!body) t.skip(`could not download ${BEACON_URL}`);
  return body;
}

/** Inserts the beacon tag before </body> the way Cloudflare's edge does for real browsers. */
const injectBeacon = (config) => (html) =>
  html.replace(
    "</body>",
    `<script defer src="${BEACON_URL}/v8c78df7c7c0f484497ecbca7046644da1771523124516" ` +
      `data-cf-beacon='${JSON.stringify({ token: "0123456789abcdef0123456789abcdef", ...config })}' ` +
      `crossorigin="anonymous"></script></body>`,
  );

for (const [label, config, endpoint] of [
  ["cloudflareinsights.com", {}, "https://cloudflareinsights.com/cdn-cgi/rum"],
  ["same-origin /cdn-cgi/rum", { version: "2024.11.0" }, "/cdn-cgi/rum"],
]) {
  test(`the Cloudflare beacon runs and reports under the policy (${label})`, async (t) => {
    const script = await realBeacon(t);
    for (const file of pages.filter((name) => name !== "success.html")) {
      const loads = [];
      const reports = [];
      const { page, assertClean } = await open(file, {
        html: injectBeacon(config),
        routes: {
          [BEACON_URL]: (route) => (loads.push(route.request().url()),
            route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: script })),
          [endpoint]: (route) => (reports.push(route.request().url()),
            // The beacon sends credentials, so a cross-origin endpoint must echo the origin.
            route.fulfill({ status: 204, headers: {
              "Access-Control-Allow-Origin": origin.slice(0, -1),
              "Access-Control-Allow-Credentials": "true",
            } })),
        },
      });
      // The beacon reports page-load metrics and flushes again when the page is hidden.
      await page.waitForFunction(() => window.__cfBeacon !== undefined, null, { timeout: 5000 });
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pagehide"));
      });
      await page.waitForLoadState("networkidle");
      assert.equal(loads.length, 1, `${file}: beacon loaded`);
      assert.ok(reports.length >= 1, `${file}: beacon reported to ${endpoint}`);
      await assertClean();
    }
  });
}

test("success page still blocks the Cloudflare beacon", async (t) => {
  await realBeacon(t);
  const { page } = await open("success.html", { html: injectBeacon({}) });
  const violations = await page.evaluate(() => window.__csp);
  assert.ok(
    violations.some((entry) => entry.startsWith(`script-src-elem ${BEACON_URL}`)),
    JSON.stringify(violations),
  );
  assert.equal(await page.evaluate(() => window.__cfBeacon), undefined);
  await page.context().close();
});
