import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render } from "@testing-library/react"
import { useRef } from "react"
import { STATUS_POPOVER_ANCHORS, anchoredPopoverPosition, useAnchoredPopover } from "./refresh-popover-anchor"

const viewport = { width: 1600, height: 900 }

describe("anchoredPopoverPosition", () => {
  it("aligns the left edge with the trigger and opens just below it", () => {
    expect(anchoredPopoverPosition({ left: 290, bottom: 36 }, 392, viewport))
      .toEqual({ left: 290, top: 42, maxHeight: 900 - 42 - 16 })
  })

  it("clamps a trigger near the right edge inside the viewport margin", () => {
    expect(anchoredPopoverPosition({ left: 1500, bottom: 40 }, 392, viewport).left).toBe(1600 - 16 - 392)
  })

  it("clamps a trigger near the left edge to the margin", () => {
    expect(anchoredPopoverPosition({ left: 4, bottom: 40 }, 392, viewport).left).toBe(16)
  })

  it("keeps the left margin when the popover is wider than the viewport allows", () => {
    expect(anchoredPopoverPosition({ left: 100, bottom: 40 }, 400, { width: 360, height: 740 }).left).toBe(16)
  })

  it("never returns a negative max height", () => {
    expect(anchoredPopoverPosition({ left: 100, bottom: 890 }, 392, viewport).maxHeight).toBe(0)
  })
})

// Top bar during a refresh: the status trigger on the left, the progress pill that replaced Refresh on the right.
function TopBar({ pill }: { pill: boolean }) {
  const scope = useRef<HTMLElement>(null)
  const popover = useAnchoredPopover(true, scope, STATUS_POPOVER_ANCHORS)
  return <header ref={scope}>
    <button className="t3-refresh-source-trigger" data-left="194" />
    {pill && <button className="t3-refresh-progress-pill" data-left="1290" />}
    <div ref={popover} data-testid="popover" />
  </header>
}

describe("status popover anchor", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function mockLayout() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const left = Number(this.getAttribute("data-left") ?? 0)
      const size = this.hasAttribute("data-left") ? 32 : 0
      return { left, x: left, top: 4, y: 4, bottom: 4 + size, right: left + size, width: size, height: size, toJSON: () => ({}) } as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(392)
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} })
  }

  it("stays under the status trigger while the progress pill is shown", () => {
    mockLayout()
    const { getByTestId } = render(<TopBar pill />)
    expect(getByTestId("popover").style.left).toBe("194px")
    expect(getByTestId("popover").style.top).toBe(`${36 + 6}px`)
  })

  it("keeps the same anchor after the refresh ends", () => {
    mockLayout()
    const { getByTestId, rerender } = render(<TopBar pill />)
    rerender(<TopBar pill={false} />)
    expect(getByTestId("popover").style.left).toBe("194px")
  })
})
