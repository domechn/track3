import type { ShareCanvas } from "./render"

// A recording stand-in for CanvasRenderingContext2D (jsdom has no canvas). Text width is
// approximated from the font size so the layout code's fitting paths still run.
export function fakeCanvas() {
  const texts: { text: string; x: number; y: number; font: string }[] = []
  const ctx = {
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    font: "10px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    lineCap: "butt",
    fillRect: () => {},
    fillText(text: string, x: number, y: number) { texts.push({ text, x, y, font: ctx.font }) },
    measureText(text: string) {
      const size = Number(/(\d+)px/.exec(ctx.font)?.[1] ?? 10)
      return { width: text.length * size * 0.56 } as TextMetrics
    },
    beginPath: () => {},
    arc: () => {},
    closePath: () => {},
    fill: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    roundRect: () => {},
    arcTo: () => {},
  }
  return { ctx: ctx as unknown as ShareCanvas, texts }
}
