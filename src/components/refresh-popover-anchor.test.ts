import { describe, expect, it } from "vitest"
import { anchoredPopoverPosition } from "./refresh-popover-anchor"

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
