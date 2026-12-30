document.querySelectorAll(".mobile-menu a").forEach((link) => {
  link.addEventListener("click", () => { link.closest("details").open = false; });
});
const mobilePreviews = matchMedia("(max-width: 767px)");
const updatePreviewFocus = () => {
  document.querySelectorAll(".screen-strip").forEach((strip) => {
    strip.tabIndex = mobilePreviews.matches ? 0 : -1;
    strip.setAttribute("aria-label", `${mobilePreviews.matches ? "Scroll to explore the " : ""}${strip.getAttribute("aria-label").replace(/^Scroll to explore the /, "")}`);
  });
};
mobilePreviews.addEventListener("change", updatePreviewFocus);
updatePreviewFocus();
