import { useLayoutEffect, useState, type RefObject } from "react"

export const POPOVER_MARGIN = 16
export const POPOVER_GAP = 6

// The source status trigger first: during a refresh the progress pill replaces Refresh on the right of the
// top bar, but the popover still belongs under the trigger on the left. The pill is the fallback for layouts
// that hide the trigger while refreshing.
export const STATUS_POPOVER_ANCHORS = [".t3-refresh-source-trigger", ".t3-refresh-progress-pill"]

type Rect = { left: number; bottom: number }
type Viewport = { width: number; height: number }

// Left edge follows the anchor, clamped inside the viewport; the popover sits just below it.
export function anchoredPopoverPosition(anchor: Rect, popoverWidth: number, viewport: Viewport) {
  const maxLeft = viewport.width - POPOVER_MARGIN - popoverWidth
  const left = Math.max(POPOVER_MARGIN, Math.min(anchor.left, maxLeft))
  const top = anchor.bottom + POPOVER_GAP
  return { left, top, maxHeight: Math.max(0, viewport.height - top - POPOVER_MARGIN) }
}

function visible(element: Element) {
  const box = element.getBoundingClientRect()
  return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden"
}

const anchoredProperties = ["left", "top", "right", "max-height"]

/**
 * Pins an open popover under the first visible element matching `selectors` inside `scope`.
 * Without a visible anchor the inline position is cleared and the stylesheet position applies.
 * Returns a callback ref for the popover content.
 */
export function useAnchoredPopover(open: boolean, scope: RefObject<HTMLElement | null>, selectors: string[]) {
  const [node, setNode] = useState<HTMLElement | null>(null)
  const key = selectors.join("|")
  useLayoutEffect(() => {
    const container = scope.current
    if (!open || !node || !container) return
    const clear = () => {
      anchoredProperties.forEach((property) => node.style.removeProperty(property))
      delete node.dataset.anchored
    }
    const place = () => {
      const anchor = selectors.map((selector) => container.querySelector(selector))
        .find((element): element is Element => !!element && visible(element))
      if (!anchor) return clear()
      const box = anchor.getBoundingClientRect()
      const position = anchoredPopoverPosition(box, node.offsetWidth,
        { width: window.innerWidth, height: window.innerHeight })
      node.style.setProperty("left", `${position.left}px`)
      node.style.setProperty("top", `${position.top}px`)
      node.style.setProperty("right", "auto")
      node.style.setProperty("max-height", `${position.maxHeight}px`)
      node.dataset.anchored = ""
    }
    place()
    const resize = new ResizeObserver(place)
    resize.observe(container)
    resize.observe(node)
    const mutation = new MutationObserver(place)
    mutation.observe(container, { attributes: true, attributeFilter: ["style", "class"], childList: true, subtree: true })
    window.addEventListener("resize", place)
    window.addEventListener("scroll", place, true)
    return () => {
      resize.disconnect()
      mutation.disconnect()
      window.removeEventListener("resize", place)
      window.removeEventListener("scroll", place, true)
      clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, node, scope, key])
  return setNode
}
