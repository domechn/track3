import { createElement, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

type FitTextProps = {
  as?: "span" | "strong" | "small" | "b" | "p" | "div";
  className?: string;
  title?: string;
  style?: CSSProperties;
  /** Smallest font size in pixels before the value wraps instead. */
  minSize?: number;
  children: ReactNode;
};

/**
 * Shows a single-line value (usually money) whole: when it is wider than its box the font
 * shrinks until it fits, and if it still does not fit at `minSize` it wraps. It never clips
 * or ellipsises. The element needs a bounded width (`max-width: 100%` or a block box).
 */
export function FitText({ as = "span", className, title, style, minSize = 11, children }: FitTextProps) {
  const ref = useRef<HTMLElement>(null);
  const text = typeof children === "string" || typeof children === "number" ? String(children) : undefined;

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const fit = () => {
      element.style.fontSize = "";
      delete element.dataset.fit;
      if (element.scrollWidth <= element.clientWidth) return;
      const base = parseFloat(getComputedStyle(element).fontSize);
      if (!Number.isFinite(base) || base <= 0) return;
      let size = Math.max(minSize, Math.floor(base * element.clientWidth / element.scrollWidth * 10) / 10);
      element.style.fontSize = `${size}px`;
      element.dataset.fit = "shrunk";
      // Glyph widths do not scale exactly linearly; step down until it fits.
      while (element.scrollWidth > element.clientWidth && size > minSize) {
        size = Math.max(minSize, size - 0.5);
        element.style.fontSize = `${size}px`;
      }
      if (element.scrollWidth > element.clientWidth) element.dataset.fit = "wrap";
    };
    fit();
    let frame = 0;
    const refit = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(refit);
    observer?.observe(element.parentElement ?? element);
    void document.fonts?.ready.then(refit);
    return () => { observer?.disconnect(); cancelAnimationFrame(frame); };
  }, [text, minSize, className]);

  return createElement(as, { ref, className: className ? `t3-fit-text ${className}` : "t3-fit-text", title, style }, children);
}
