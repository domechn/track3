import {
  detectPlatform,
  resolveLatestDownloadUrl,
} from "./download-page.mjs";

// The page CSP requires Trusted Types for DOM HTML sinks. Every string passed
// here is built from this file's templates with dynamic values run through
// escapeHtml(), so the policy only marks it as reviewed markup.
const htmlPolicy = window.trustedTypes?.createPolicy("download-html", {
  createHTML: (markup) => markup,
}) ?? { createHTML: (markup) => markup };

const latestMetadataUrl = new URL("./latest.json", window.location.href);
const releasesPageUrl =
  "https://github.com/domechn/track3/releases/latest";

const platformBadge = document.getElementById("platformBadge");
const statusBadge = document.getElementById("statusBadge");
const recommendedText = document.getElementById("recommendedText");
const recommendedActions = document.getElementById("recommendedActions");
const downloadHint = document.getElementById("downloadHint");
const manualDownloads = document.getElementById("manualDownloads");

const platform = detectPlatform();
platformBadge.textContent = platform.label;
let latestMetadataPromise = null;

const kindLabels = {
  dmg: "DMG installer",
  "app-tar-gz": ".app archive",
  exe: "EXE setup",
  msi: "MSI package",
  appimage: "AppImage",
  deb: "DEB package",
  rpm: "RPM package",
};

const manualGroups = [
  {
    title: "macOS (Apple Silicon)",
    copy: "Best for Apple Silicon Macs.",
    options: [
      {
        label: "DMG installer",
        target: { os: "macos", arch: "arm64", kind: "dmg" },
      },
      {
        label: ".app archive",
        target: { os: "macos", arch: "arm64", kind: "app-tar-gz" },
      },
    ],
  },
  {
    title: "macOS (Intel)",
    copy: "For Intel-based Macs.",
    options: [
      {
        label: "DMG installer",
        target: { os: "macos", arch: "x64", kind: "dmg" },
      },
      {
        label: ".app archive",
        target: { os: "macos", arch: "x64", kind: "app-tar-gz" },
      },
    ],
  },
  {
    title: "Windows",
    copy: "Choose the standard installer or the MSI package.",
    options: [
      {
        label: "EXE setup",
        target: { os: "windows", arch: "x64", kind: "exe" },
      },
      {
        label: "MSI package",
        target: { os: "windows", arch: "x64", kind: "msi" },
      },
    ],
  },
  {
    title: "Linux",
    copy: "Start with AppImage, or choose DEB or RPM instead.",
    options: [
      {
        label: "AppImage",
        target: { os: "linux", arch: "x64", kind: "appimage" },
      },
      {
        label: "DEB package",
        target: { os: "linux", arch: "x64", kind: "deb" },
      },
      {
        label: "RPM package",
        target: { os: "linux", arch: "x64", kind: "rpm" },
      },
    ],
  },
];

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatAssetLabel(kind) {
  return kindLabels[kind] ?? kind;
}

function renderDownloadButton(target, label, className, meta = "") {
  const kindAttr = target.kind
    ? ` data-download-kind="${escapeHtml(target.kind)}"`
    : "";
  return `
    <button
      type="button"
      class="${className}"
      data-download-os="${escapeHtml(target.os)}"
      data-download-arch="${escapeHtml(target.arch)}"${kindAttr}
    >
      <span>${escapeHtml(label)}</span>
      ${meta ? `<span class="download-option__meta">${escapeHtml(meta)}</span>` : ""}
    </button>
  `;
}

function renderExternalLink(label, className = "download-button--ghost") {
  return `<a class="${className}" href="${releasesPageUrl}">${escapeHtml(label)}</a>`;
}

function getRecommendedView(detectedPlatform) {
  if (detectedPlatform.os === "ios") {
    return {
      title: "Track3 for iPhone and iPad",
      text: "iPhone and iPad are coming soon. Track3 is available for macOS, Windows, and Linux today.",
      actions: [
        '<a class="download-button--ghost" href="#ios">iOS coming soon</a>',
      ],
    };
  }
  if (
    detectedPlatform.os === "macos" &&
    detectedPlatform.arch === "arm64"
  ) {
    return {
      title: `Recommended for ${detectedPlatform.label}`,
      text: "We will fetch the latest Apple Silicon DMG after you click the button below.",
      actions: [
        renderDownloadButton(
          { os: "macos", arch: "arm64", kind: "dmg" },
          "Download DMG for Apple Silicon",
          "download-button",
        ),
      ],
    };
  }

  if (
    detectedPlatform.os === "macos" &&
    detectedPlatform.arch === "x64"
  ) {
    return {
      title: `Recommended for ${detectedPlatform.label}`,
      text: "We will fetch the latest Intel Mac DMG after you click the button below.",
      actions: [
        renderDownloadButton(
          { os: "macos", arch: "x64", kind: "dmg" },
          "Download DMG for Intel Mac",
          "download-button",
        ),
      ],
    };
  }

  if (detectedPlatform.os === "macos") {
    return {
      title: "Choose your Mac download",
      text: "Your browser did not clearly expose your Mac chip type, so choose Apple Silicon or Intel before we resolve the latest installer.",
      actions: [
        renderDownloadButton(
          { os: "macos", arch: "arm64", kind: "dmg" },
          "Download DMG for Apple Silicon",
          "download-button",
        ),
        renderDownloadButton(
          { os: "macos", arch: "x64", kind: "dmg" },
          "Download DMG for Intel Mac",
          "download-button--ghost",
        ),
      ],
    };
  }

  if (detectedPlatform.os === "windows") {
    return {
      title: "Recommended for Windows",
      text: "We will fetch the latest Windows setup installer after you click. An MSI option is also available below.",
      actions: [
        renderDownloadButton(
          { os: "windows", arch: "x64", kind: "exe" },
          "Download Windows Setup",
          "download-button",
        ),
        renderDownloadButton(
          { os: "windows", arch: "x64", kind: "msi" },
          "Use MSI instead",
          "download-button--ghost",
        ),
      ],
    };
  }

  if (
    detectedPlatform.os === "linux" &&
    detectedPlatform.arch === "x64"
  ) {
    return {
      title: "Recommended for Linux",
      text: "We will fetch the latest AppImage after you click. DEB and RPM packages are still available below.",
      actions: [
        renderDownloadButton(
          { os: "linux", arch: "x64", kind: "appimage" },
          "Download AppImage",
          "download-button",
        ),
        renderDownloadButton(
          { os: "linux", arch: "x64", kind: "deb" },
          "Use DEB instead",
          "download-button--ghost",
        ),
      ],
    };
  }

  if (detectedPlatform.os === "linux") {
    return {
      title: "Choose your Linux package",
      text: "Track3 currently publishes Linux x64 packages. Use one of the manual format buttons below if that matches your machine.",
      actions: [
        renderExternalLink(
          "Open latest GitHub release",
          "download-button",
        ),
      ],
    };
  }

  return {
    title: "Choose your download",
    text: "We could not confidently detect your system. Use the package buttons below or open the latest GitHub release.",
    actions: [
      renderExternalLink("Open latest GitHub release", "download-button"),
    ],
  };
}

function renderManualDownloads() {
  return manualGroups
    .map(
      (group) => `
        <section class="manual-group">
          <div class="manual-group__header">
            <h3 class="manual-group__title">${escapeHtml(group.title)}</h3>
            <p class="manual-group__copy">${escapeHtml(group.copy)}</p>
          </div>
          <div class="manual-group__actions">
            ${group.options
              .map((option) =>
                renderDownloadButton(
                  option.target,
                  option.label,
                  "download-option",
                  "Resolve on click",
                ),
              )
              .join("")}
          </div>
        </section>
      `,
    )
    .join("");
}

async function getLatestMetadata() {
  if (!latestMetadataPromise) {
    latestMetadataPromise = fetch(latestMetadataUrl, {
      cache: "no-store",
    })
      .then((response) => {
        if (!response.ok) {
          throw new Error(
            `Site latest.json responded with ${response.status}`,
          );
        }

        return response.json();
      })
      .catch((error) => {
        latestMetadataPromise = null;
        throw error;
      });
  }

  return latestMetadataPromise;
}

function applyRecommendedView() {
  const view = getRecommendedView(platform);
  recommendedText.textContent = view.text;
  recommendedActions.innerHTML = htmlPolicy.createHTML(view.actions.join(""));
  if (platform.os === "ios") {
    statusBadge.textContent = "Coming soon";
    downloadHint.textContent =
      "iPhone and iPad are coming soon. The desktop installers are listed below.";
  }
}

async function handleDownloadClick(event) {
  const button = event.target.closest("[data-download-os]");
  if (!button) {
    return;
  }

  event.preventDefault();

  const target = {
    os: button.dataset.downloadOs,
    arch: button.dataset.downloadArch,
    kind: button.dataset.downloadKind || undefined,
  };
  const previousStatus = statusBadge.textContent;
  const previousText = recommendedText.textContent;

  statusBadge.textContent = "Finding latest release…";
  recommendedText.textContent =
    "Reading the latest Track3 version metadata from this site, then redirecting you to the requested installer.";
  button.disabled = true;

  try {
    const latestMetadata = await getLatestMetadata();
    const downloadUrl = resolveLatestDownloadUrl(latestMetadata, target);

    if (!downloadUrl) {
      throw new Error(
        "No matching installer found in the latest release.",
      );
    }

    statusBadge.textContent = "Starting download…";
    recommendedText.textContent = `Opening ${formatAssetLabel(
      target.kind,
    )} from v${latestMetadata.version}.`;
    window.location.href = downloadUrl;
  } catch (error) {
    statusBadge.textContent = "Opening GitHub fallback";
    recommendedText.textContent =
      "We could not read the latest installer metadata from this site, so the latest GitHub release page will open instead.";
    downloadHint.innerHTML = htmlPolicy.createHTML(`<p>${escapeHtml(
      error.message,
    )}. The latest GitHub release page is opening as a fallback.</p>`);
    window.location.href = releasesPageUrl;
  } finally {
    setTimeout(() => {
      button.disabled = false;
      statusBadge.textContent = previousStatus;
      recommendedText.textContent = previousText;
    }, 1200);
  }
}

applyRecommendedView();
manualDownloads.innerHTML = htmlPolicy.createHTML(renderManualDownloads());
document.addEventListener("click", handleDownloadClick);
