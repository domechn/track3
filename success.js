(() => {
  const params = new URLSearchParams(location.search);
  const sessionId = window.__t3Session || params.get("session_id");
  if (params.has("session_id")) {
    params.delete("session_id");
    const query = params.toString();
    history.replaceState(
      history.state,
      "",
      location.pathname + (query ? "?" + query : "") + location.hash,
    );
  }
  if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return;

  const status = document.getElementById("checkoutStatus");
  const pageTitle = document.getElementById("pageTitle");
  const heading = document.getElementById("checkoutHeading");
  const title = document.getElementById("checkoutTitle");
  const message = document.getElementById("checkoutMessage");
  const spinner = document.getElementById("statusSpinner");
  const details = document.getElementById("licenseDetails");
  const key = document.getElementById("licenseKey");
  const plan = document.getElementById("licensePlan");
  const renewal = document.getElementById("licenseRenewal");
  const retry = document.getElementById("retryCheckout");
  const issueHelp = document.getElementById("issueHelp");
  const copy = document.getElementById("copyLicense");
  const copyFeedback = document.getElementById("copyFeedback");
  const endpoint =
    "https://api.track3.dev/api/stripe?action=checkout-status&session_id=" +
    encodeURIComponent(sessionId);
  let deadline;
  let failures;
  let timer;

  function show(titleText, messageText, waiting, canRetry) {
    pageTitle.textContent =
      titleText === "Checkout session expired" ||
      titleText === "Checkout could not be completed"
        ? titleText
        : "Track3 Pro checkout";
    title.textContent = titleText;
    message.textContent = messageText;
    spinner.hidden = !waiting;
    retry.hidden = !canRetry;
    issueHelp.hidden = !canRetry;
    details.hidden = titleText !== "Your Track3 Pro license is ready";
    if (!waiting) heading.focus();
  }

  async function poll() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      show(
        "We could not load your license",
        "The check took too long. Try again, or open an issue if you completed checkout and still need your license key.",
        false,
        true,
      );
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      Math.min(8000, remaining),
    );
    try {
      const response = await fetch(endpoint, {
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Checkout status unavailable");
      const result = await response.json();
      if (
        result.status === "completed" &&
        typeof result.license === "string" &&
        result.license.trim()
      ) {
        key.textContent = result.license;
        plan.hidden =
          result.planType !== "monthly" && result.planType !== "yearly";
        if (!plan.hidden)
          plan.textContent =
            "Plan: " +
            (result.planType === "monthly" ? "Monthly" : "Yearly");
        const date =
          result.currentPeriodEnd && new Date(result.currentPeriodEnd);
        renewal.hidden = !date || Number.isNaN(date.getTime());
        if (!renewal.hidden)
          renewal.textContent =
            "Renewal date: " +
            new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(
              date,
            );
        show(
          "Your Track3 Pro license is ready",
          "Copy this key and enter it in Track3 to enable Pro.",
          false,
          false,
        );
        return;
      }
      if (result.status === "expired" || result.status === "failed") {
        show(
          result.status === "expired"
            ? "Checkout session expired"
            : "Checkout could not be completed",
          "We could not confirm this checkout. Try again, or open an issue using the link below and include the email on your Stripe receipt.",
          false,
          true,
        );
        return;
      }
      if (result.status !== "pending")
        throw new Error("Unexpected checkout status");
      failures = 0;
    } catch {
      failures++;
      if (failures >= 3) {
        show(
          "We could not load your license",
          "The status check is unavailable. Try again, or open an issue if you completed checkout and still need your license key.",
          false,
          true,
        );
        return;
      }
    } finally {
      clearTimeout(timeout);
    }
    timer = setTimeout(
      poll,
      Math.min(3000, Math.max(0, deadline - Date.now())),
    );
  }

  function start() {
    clearTimeout(timer);
    deadline = Date.now() + 180000;
    failures = 0;
    copyFeedback.textContent = "";
    show(
      "Checking checkout status…",
      "If checkout completed, your license key will appear here when it is ready.",
      true,
      false,
    );
    poll();
  }

  retry.addEventListener("click", start);
  copy.addEventListener("click", async () => {
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(key.textContent);
    } catch {
      const field = document.createElement("textarea");
      field.value = key.textContent;
      field.style.cssText = "position:fixed;left:-9999px";
      document.body.append(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      copy.focus();
      if (!copied) {
        copyFeedback.textContent =
          "Could not copy automatically. Select the key above to copy it.";
        return;
      }
    }
    copyFeedback.textContent = "Copied to clipboard.";
  });
  status.hidden = false;
  start();
})();
