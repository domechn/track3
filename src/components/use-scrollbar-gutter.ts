import { useLayoutEffect, type RefObject } from "react";

/**
 * Publishes the width of a scroll container's vertical scrollbar as `--t3-main-gutter` on the element.
 * The desktop main column subtracts it from its right padding, so page content and title-row actions
 * end at the same x as the top bar's bell whether or not a classic scrollbar takes up room.
 */
export function useScrollbarGutterVar(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => {
      const style = getComputedStyle(node);
      const borders = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
      const gutter = Math.max(0, node.offsetWidth - node.clientWidth - borders);
      node.style.setProperty("--t3-main-gutter", `${gutter}px`);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    // The content box shrinks when a scrollbar appears, so this also fires when content starts to overflow.
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
}
