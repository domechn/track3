import type { ShareCanvas } from "./render"

// A recording stand-in for CanvasRenderingContext2D (jsdom has no canvas). Text width is
// approximated from the font size so the layout code's fitting paths still run.
export function fakeCanvas() {
  const texts: { text: string; x: number; y: number; font: string; align: string; width: number }[] = []
  // Path calls with the styles in effect, so tests can check shapes such as the logo.
  const ops: { op: string; args: number[]; fillStyle: string; strokeStyle: string; lineWidth: number; lineJoin: string }[] = []
  const record = (op: string) => (...args: number[]) => {
    ops.push({ op, args, fillStyle: String(ctx.fillStyle), strokeStyle: String(ctx.strokeStyle), lineWidth: ctx.lineWidth, lineJoin: ctx.lineJoin })
  }
  const ctx = {
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    font: "10px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    lineCap: "butt",
    lineJoin: "miter",
    fillRect: () => {},
    fillText(text: string, x: number, y: number) { texts.push({ text, x, y, font: ctx.font, align: ctx.textAlign, width: ctx.measureText(text).width }) },
    measureText(text: string) {
      const size = Number(/(\d+)px/.exec(ctx.font)?.[1] ?? 10)
      return { width: text.length * size * 0.56 } as TextMetrics
    },
    beginPath: () => {},
    arc: () => {},
    closePath: () => {},
    fill: () => record("fill")(),
    moveTo: (x: number, y: number) => record("moveTo")(x, y),
    lineTo: (x: number, y: number) => record("lineTo")(x, y),
    stroke: () => record("stroke")(),
    save: () => {},
    restore: () => {},
    roundRect: (x: number, y: number, w: number, h: number) => record("roundRect")(x, y, w, h),
    arcTo: () => {},
  }
  return { ctx: ctx as unknown as ShareCanvas, texts, ops }
}
