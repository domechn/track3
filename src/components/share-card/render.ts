import { SHARE_CARD_SIZE, type ShareCardModel, type ShareRow, type Tone } from "./model"
import { trackLogoPeaks, trackLogoStrokeWidth } from "@/components/brand/track-logo-paths"

// Draws a ShareCardModel onto a 2D canvas context. Everything drawn comes from the model, so
// options that hide money keep it off the image. Only the subset of the canvas API used here
// is typed, which lets tests record the drawn text with a fake context.
export type ShareCanvas = Pick<CanvasRenderingContext2D,
  "fillRect" | "fillText" | "measureText" | "beginPath" | "arc" | "closePath" | "fill" | "moveTo" | "lineTo"
  | "stroke" | "save" | "restore" | "roundRect" | "arcTo"> & {
  fillStyle: CanvasRenderingContext2D["fillStyle"]
  strokeStyle: CanvasRenderingContext2D["strokeStyle"]
  lineWidth: number
  font: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
  lineCap: CanvasLineCap
  lineJoin: CanvasLineJoin
}

const FONT = `"Public Sans Variable", "Public Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`

type Palette = { bg: string; panel: string; line: string; text: string; muted: string; faint: string; gain: string; loss: string; accent: string }
const PALETTES: Record<"light" | "dark", Palette> = {
  light: { bg: "#ffffff", panel: "#f4f5f7", line: "#e3e5e9", text: "#16181d", muted: "#5d636f", faint: "#8a909b", gain: "#0f8a3c", loss: "#d23b3b", accent: "#257de0" },
  dark: { bg: "#111318", panel: "#1a1d24", line: "#2a2e37", text: "#f1f2f4", muted: "#a2a7b1", faint: "#767c87", gain: "#35c46a", loss: "#f0605f", accent: "#338ced" },
}

function font(weight: number, size: number) {
  return `${weight} ${size}px ${FONT}`
}

function toneColor(tone: Tone | undefined, palette: Palette) {
  return tone === "gain" ? palette.gain : tone === "loss" ? palette.loss : palette.text
}

// Shrinks the font until the text fits, then truncates with an ellipsis as a last resort.
function fitText(ctx: ShareCanvas, text: string, maxWidth: number, weight: number, size: number, minSize = Math.round(size * 0.6)) {
  let current = size
  ctx.font = font(weight, current)
  while (current > minSize && ctx.measureText(text).width > maxWidth) {
    current -= 1
    ctx.font = font(weight, current)
  }
  if (ctx.measureText(text).width <= maxWidth) return text
  let cut = text
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1)
  return `${cut}…`
}

function drawText(ctx: ShareCanvas, text: string, x: number, y: number, options: {
  weight?: number; size: number; color: string; align?: CanvasTextAlign; maxWidth?: number
}) {
  const weight = options.weight ?? 400
  ctx.textAlign = options.align ?? "left"
  ctx.fillStyle = options.color
  const shown = options.maxWidth ? fitText(ctx, text, options.maxWidth, weight, options.size) : (ctx.font = font(weight, options.size), text)
  ctx.fillText(shown, x, y)
}

function roundRect(ctx: ShareCanvas, x: number, y: number, width: number, height: number, radius: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, Math.max(0, width), height, Math.min(radius, height / 2, Math.max(0, width) / 2))
  ctx.fill()
}

// The Track3 mark as TrackLogo draws it: --accent-data and --track-logo-tint from
// src/style.css for each theme (render.test.ts checks they still match), no background tile.
export const SHARE_LOGO_HSL = {
  light: { primary: "213 63% 43%", tint: "213 63% 65%" },
  dark: { primary: "213 63% 56%", tint: "213 63% 73%" },
} as const

const hsl = (triple: string) => `hsl(${triple.split(" ").join(", ")})`

// Parses a 28 × 28 polygon "x,y x,y …" from track-logo-paths.ts.
export function logoPolygon(points: string): [number, number][] {
  return points.trim().split(/\s+/).map((pair) => pair.split(",").map(Number) as [number, number])
}

function drawLogo(ctx: ShareCanvas, x: number, y: number, size: number, theme: "light" | "dark") {
  const scale = size / 28
  const colors = SHARE_LOGO_HSL[theme]
  ctx.lineWidth = trackLogoStrokeWidth * scale
  ctx.lineJoin = "round"
  trackLogoPeaks.forEach((points, index) => {
    const color = hsl(index === 0 ? colors.primary : colors.tint)
    ctx.fillStyle = color
    ctx.strokeStyle = color
    ctx.beginPath()
    logoPolygon(points).forEach(([px, py], point) => {
      if (point === 0) ctx.moveTo(x + px * scale, y + py * scale)
      else ctx.lineTo(x + px * scale, y + py * scale)
    })
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
  })
}

function drawDonut(ctx: ShareCanvas, rows: ShareRow[], cx: number, cy: number, radius: number, palette: Palette) {
  const slices = rows.filter((row) => (row.slice ?? 0) > 0)
  const total = slices.reduce((sum, row) => sum + (row.slice ?? 0), 0)
  const inner = radius * 0.62
  ctx.fillStyle = palette.panel
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.arc(cx, cy, inner, Math.PI * 2, 0, true)
  ctx.fill()
  if (total <= 0) return
  // Merge folded rows (rank 8+ and "Others") into one neutral slice so no hue repeats.
  const merged: { color: string; value: number }[] = []
  for (const row of slices) {
    const last = merged[merged.length - 1]
    if (last && last.color === row.color) last.value += row.slice ?? 0
    else merged.push({ color: row.color, value: row.slice ?? 0 })
  }
  let angle = -Math.PI / 2
  for (const slice of merged) {
    const sweep = (slice.value / total) * Math.PI * 2
    ctx.fillStyle = slice.color
    ctx.beginPath()
    ctx.arc(cx, cy, radius, angle, angle + sweep)
    ctx.arc(cx, cy, inner, angle + sweep, angle, true)
    ctx.closePath()
    ctx.fill()
    if (merged.length > 1) {
      // 2px surface gap between neighbouring slices.
      ctx.strokeStyle = palette.bg
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(angle) * (inner - 2), cy + Math.sin(angle) * (inner - 2))
      ctx.lineTo(cx + Math.cos(angle) * (radius + 2), cy + Math.sin(angle) * (radius + 2))
      ctx.stroke()
    }
    angle += sweep
  }
}

type Box = { x: number; y: number; width: number; height: number }

// Greedy wrap by words (or by character for CJK text without spaces).
function wrapLines(ctx: ShareCanvas, text: string, maxWidth: number, weight: number, size: number, maxLines: number) {
  ctx.font = font(weight, size)
  const tokens = /\s/.test(text) ? text.split(/(\s+)/) : [...text]
  const lines: string[] = []
  let line = ""
  for (const token of tokens) {
    const next = line + token
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line.trimEnd())
      line = token.trimStart()
    } else line = next
  }
  if (line.trim()) lines.push(line.trim())
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = fitText(ctx, `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`, maxWidth, weight, size, size)
  return kept
}

function drawNote(ctx: ShareCanvas, text: string, x: number, y: number, maxWidth: number, palette: Palette, size = 21) {
  const lines = wrapLines(ctx, text, maxWidth, 400, size, 2)
  lines.forEach((line, index) => drawText(ctx, line, x, y + index * (size + 7), { size, color: palette.faint }))
  return lines.length * (size + 7)
}

type MetricLayout = { primary: number; secondary: number }

// One metric block: label, value, optional wrapped note. Returns the block height.
function drawMetric(ctx: ShareCanvas, metric: ShareCardModel["metrics"][number], x: number, y: number, width: number, size: number, palette: Palette, dryRun = false) {
  const labelY = y + 26
  const valueY = labelY + 12 + Math.round(size * 0.8)
  let height = valueY - y + 12
  if (!dryRun) {
    drawText(ctx, metric.label, x, labelY, { size: 26, color: palette.muted, weight: 500, maxWidth: width })
    drawText(ctx, metric.value, x, valueY, { size, weight: 650, color: toneColor(metric.tone, palette), maxWidth: width })
  }
  if (metric.note) {
    height += dryRun ? wrapLines(ctx, metric.note, width, 400, 21, 2).length * 28 + 10
      : drawNote(ctx, metric.note, x, valueY + 36, width, palette) + 10
  }
  return height
}

// Primary metric across the full width, the others side by side underneath.
function drawMetricStack(ctx: ShareCanvas, model: ShareCardModel, box: Pick<Box, "x" | "y" | "width">, palette: Palette, sizes: MetricLayout, dryRun = false) {
  const [first, ...rest] = model.metrics
  if (!first) return 0
  let height = drawMetric(ctx, first, box.x, box.y, box.width, sizes.primary, palette, dryRun)
  if (rest.length) {
    const gap = 28
    const width = (box.width - gap * (rest.length - 1)) / rest.length
    const top = box.y + height + 20
    const heights = rest.map((metric, index) => drawMetric(ctx, metric, box.x + index * (width + gap), top, width, sizes.secondary, palette, dryRun))
    height += 20 + Math.max(...heights)
  }
  return height
}

function drawMetricTiles(ctx: ShareCanvas, model: ShareCardModel, box: Box, palette: Palette) {
  const metrics = model.metrics
  const gap = 20
  const width = (box.width - gap * (metrics.length - 1)) / metrics.length
  metrics.forEach((metric, index) => {
    const x = box.x + index * (width + gap)
    ctx.fillStyle = palette.panel
    roundRect(ctx, x, box.y, width, box.height, 24)
    drawText(ctx, metric.label, x + 28, box.y + 52, { size: 26, color: palette.muted, weight: 500, maxWidth: width - 56 })
    drawText(ctx, metric.value, x + 28, box.y + 122, { size: metrics.length === 1 ? 64 : 50, weight: 650, color: toneColor(metric.tone, palette), maxWidth: width - 56 })
    if (metric.note) drawNote(ctx, metric.note, x + 28, box.y + 162, width - 56, palette, 19)
  })
}

function drawRows(ctx: ShareCanvas, model: ShareCardModel, box: Box, palette: Palette) {
  const rows = model.rows
  const headerHeight = 40
  ctx.textBaseline = "alphabetic"
  const widths = { share: 140, ret: 165, pnl: 215 } as const
  const columns: { key: "pnl" | "ret" | "share"; x: number; width: number }[] = []
  let cursor = box.x + box.width
  for (const key of ["pnl", "ret", "share"] as const) {
    if (!model.columns[key]) continue
    columns.push({ key, x: cursor, width: widths[key] })
    cursor -= widths[key]
  }
  const numbersLeft = cursor
  const bars = model.allocation === "bars"
  const available = numbersLeft - box.x - 24
  const nameWidth = bars ? Math.max(170, Math.min(320, available * 0.5)) : available
  const barX = box.x + nameWidth + 12
  const barWidth = Math.max(0, numbersLeft - 36 - barX)

  drawText(ctx, model.columns.asset, box.x, box.y + 26, { size: 22, color: palette.faint, weight: 500 })
  for (const column of columns) {
    drawText(ctx, model.columns[column.key]!, column.x, box.y + 26, { size: 22, color: palette.faint, weight: 500, align: "right", maxWidth: column.width - 20 })
  }
  ctx.fillStyle = palette.line
  ctx.fillRect(box.x, box.y + headerHeight, box.width, 2)
  const empty = model.emptyNote && rows.length <= 1
  if (empty) drawText(ctx, model.emptyNote!, box.x, box.y + headerHeight + 56, { size: 26, color: palette.muted, maxWidth: box.width })
  const listTop = box.y + headerHeight + (empty ? 80 : 0)
  const rowHeight = Math.min(84, (box.y + box.height - listTop) / Math.max(rows.length, 1))
  // Details sit under the symbol when there is room, otherwise on the same line.
  const twoLine = rows.some((row) => row.details) && rowHeight >= 56
  const scale = Math.max(0.5, Math.min(1, rowHeight / (twoLine ? 80 : 72)))
  rows.forEach((row, index) => {
    const top = listTop + index * rowHeight
    const center = top + rowHeight / 2
    const nameY = row.details && twoLine ? center - 2 * scale : center + 11 * scale
    const symbolSize = Math.round(32 * scale)
    ctx.fillStyle = row.color
    ctx.beginPath()
    ctx.arc(box.x + 9, nameY - 11 * scale, 9 * Math.max(scale, 0.8), 0, Math.PI * 2)
    ctx.fill()
    drawText(ctx, row.symbol, box.x + 30, nameY, { size: symbolSize, weight: row.others ? 500 : 650, color: row.others ? palette.muted : palette.text, maxWidth: nameWidth - 30 })
    if (row.details && twoLine) {
      drawText(ctx, row.details, box.x + 30, nameY + 28 * scale, { size: Math.round(21 * scale), color: palette.muted, maxWidth: nameWidth - 30 })
    } else if (row.details) {
      ctx.font = font(650, symbolSize)
      const offset = Math.min(ctx.measureText(row.symbol).width, (nameWidth - 30) / 2) + 12
      drawText(ctx, row.details, box.x + 30 + offset, nameY, { size: Math.max(14, Math.round(24 * scale)), color: palette.muted, maxWidth: nameWidth - 30 - offset })
    }
    if (bars && row.barRatio !== undefined && barWidth > 24) {
      const height = 12 * Math.max(scale, 0.8)
      ctx.fillStyle = palette.panel
      roundRect(ctx, barX, center - height / 2, barWidth, height, 4)
      ctx.fillStyle = row.color
      roundRect(ctx, barX, center - height / 2, Math.max(height, barWidth * row.barRatio), height, 4)
    }
    const valueY = center + 11 * scale
    for (const column of columns) {
      const text = column.key === "share" ? row.share : column.key === "ret" ? row.returnText : row.pnlText
      if (!text) continue
      const color = column.key === "share" ? palette.text : toneColor(column.key === "ret" ? row.returnTone : row.pnlTone, palette)
      drawText(ctx, text, column.x, valueY, { size: Math.round(30 * scale), weight: column.key === "share" ? 500 : 600, color: text === "—" ? palette.faint : color, align: "right", maxWidth: column.width - 18 })
    }
    if (index < rows.length - 1) {
      ctx.fillStyle = palette.line
      ctx.fillRect(box.x + 30, top + rowHeight - 1, box.width - 30, 1)
    }
  })
}

export function shareCardSize(model: Pick<ShareCardModel, "orientation">) {
  return SHARE_CARD_SIZE[model.orientation]
}

export function drawShareCard(ctx: ShareCanvas, model: ShareCardModel) {
  const { width, height } = shareCardSize(model)
  const palette = PALETTES[model.theme]
  const pad = 72
  ctx.save()
  ctx.fillStyle = palette.bg
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = palette.accent
  ctx.fillRect(0, 0, width, 10)

  // Header: brand and snapshot date.
  ctx.textBaseline = "alphabetic"
  drawLogo(ctx, pad, pad - 8, 56, model.theme)
  drawText(ctx, model.brand, pad + 76, pad + 34, { size: 34, weight: 700, color: palette.text })
  drawText(ctx, model.asOf, width - pad, pad + 32, { size: 24, color: palette.muted, align: "right", maxWidth: width / 2 - pad })
  const titleY = pad + 128
  drawText(ctx, model.title, pad, titleY, { size: 54, weight: 700, color: palette.text, maxWidth: width - pad * 2 })
  if (model.partialNote) drawText(ctx, model.partialNote, pad, titleY + 40, { size: 22, color: palette.faint, maxWidth: width - pad * 2 })
  const contentTop = titleY + (model.partialNote ? 76 : 50)
  const footerTop = height - pad - 34
  const pie = model.allocation === "pie"

  if (model.orientation === "portrait") {
    const inner = width - pad * 2
    let listTop = contentTop + 24
    if (pie) {
      const radius = 150
      const heroHeight = radius * 2 + 40
      const hasMetrics = model.metrics.length > 0
      drawDonut(ctx, model.rows, hasMetrics ? width - pad - radius : width / 2, contentTop + heroHeight / 2, radius, palette)
      if (hasMetrics) drawMetricStack(ctx, model, { x: pad, y: contentTop + 20, width: inner - radius * 2 - 48 }, palette, { primary: 76, secondary: 44 })
      listTop = contentTop + heroHeight + 24
    } else if (model.metrics.length) {
      drawMetricTiles(ctx, model, { x: pad, y: contentTop + 20, width: inner, height: 220 }, palette)
      listTop = contentTop + 280
    }
    drawRows(ctx, model, { x: pad, y: listTop, width: inner, height: footerTop - listTop - 44 }, palette)
  } else {
    const wide = !!model.columns.pnl
    const leftWidth = wide ? 470 : 540
    const rightX = pad + leftWidth + 64
    const bottom = footerTop - 48
    const sizes = { primary: 76, secondary: 46 }
    let stackEnd = contentTop
    if (model.metrics.length) stackEnd += 10 + drawMetricStack(ctx, model, { x: pad, y: contentTop + 10, width: leftWidth }, palette, sizes)
    if (pie) {
      const radius = Math.max(70, Math.min(model.metrics.length ? 150 : 190, (bottom - stackEnd - 40) / 2))
      const cy = model.metrics.length ? Math.max(stackEnd + 30 + radius, (stackEnd + bottom) / 2) : (contentTop + bottom) / 2
      drawDonut(ctx, model.rows, pad + leftWidth / 2, Math.min(cy, bottom - radius), radius, palette)
    }
    const hasLeft = pie || model.metrics.length > 0
    const listX = hasLeft ? rightX : pad
    drawRows(ctx, model, { x: listX, y: contentTop + 10, width: width - pad - listX, height: bottom - contentTop - 10 }, palette)
  }

  // Footer: always present.
  ctx.fillStyle = palette.line
  ctx.fillRect(pad, footerTop - 20, width - pad * 2, 2)
  drawText(ctx, model.footer[0], pad, footerTop + 26, { size: 24, weight: 600, color: palette.muted })
  drawText(ctx, model.footer[1], width - pad, footerTop + 26, { size: 24, weight: 600, color: palette.accent, align: "right" })
  ctx.restore()
}
