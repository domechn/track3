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

// Largest size (at most `size`) at which the text fits. Leaves ctx.font set to it.
function fitSize(ctx: ShareCanvas, text: string, maxWidth: number, weight: number, size: number) {
  ctx.font = font(weight, size)
  const width = ctx.measureText(text).width
  if (width <= maxWidth) return size
  let current = Math.max(1, Math.floor(size * maxWidth / width))
  ctx.font = font(weight, current)
  while (current > 1 && ctx.measureText(text).width > maxWidth) {
    current -= 1
    ctx.font = font(weight, current)
  }
  return current
}

// Free text (titles, coin names, labels): shrink a little, then truncate with an ellipsis.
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

function textWidth(ctx: ShareCanvas, text: string, weight: number, size: number) {
  ctx.font = font(weight, size)
  return ctx.measureText(text).width
}

// With maxWidth, amounts, percentages and dates ("shrink", the default) only ever get a smaller
// font so they are drawn in full; only free text passes overflow: "ellipsis".
function drawText(ctx: ShareCanvas, text: string, x: number, y: number, options: {
  weight?: number; size: number; color: string; align?: CanvasTextAlign; maxWidth?: number; overflow?: "shrink" | "ellipsis"
}) {
  const weight = options.weight ?? 400
  ctx.textAlign = options.align ?? "left"
  ctx.fillStyle = options.color
  let shown = text
  if (options.maxWidth === undefined) ctx.font = font(weight, options.size)
  else if (options.overflow === "ellipsis") shown = fitText(ctx, text, options.maxWidth, weight, options.size)
  else fitSize(ctx, text, options.maxWidth, weight, options.size)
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

const VALUE_WEIGHT = 650
// Below this share of the intended size, metrics placed side by side get a row each instead.
const SIDE_BY_SIDE_MIN = 0.7

// inset: horizontal padding inside each block.
function fitsSideBySide(ctx: ShareCanvas, metrics: ShareCardModel["metrics"], width: number, gap: number, size: number, inset = 0) {
  const each = (width - gap * (metrics.length - 1)) / metrics.length - inset
  return metrics.every((metric) => fitSize(ctx, metric.value, each, VALUE_WEIGHT, size) >= size * SIDE_BY_SIDE_MIN)
}

// One metric block: label, value, optional wrapped note. Returns the block height.
function drawMetric(ctx: ShareCanvas, metric: ShareCardModel["metrics"][number], x: number, y: number, width: number, size: number, palette: Palette, dryRun = false) {
  const labelY = y + 26
  const valueY = labelY + 12 + Math.round(size * 0.8)
  let height = valueY - y + 12
  if (!dryRun) {
    drawText(ctx, metric.label, x, labelY, { size: 26, color: palette.muted, weight: 500, maxWidth: width, overflow: "ellipsis" })
    drawText(ctx, metric.value, x, valueY, { size, weight: VALUE_WEIGHT, color: toneColor(metric.tone, palette), maxWidth: width })
  }
  if (metric.note) {
    height += dryRun ? wrapLines(ctx, metric.note, width, 400, 21, 2).length * 28 + 10
      : drawNote(ctx, metric.note, x, valueY + 36, width, palette) + 10
  }
  return height
}

// Primary metric across the full width (or primaryWidth), the others side by side underneath,
// or one per row when side by side would shrink an amount too far.
function drawMetricStack(ctx: ShareCanvas, model: ShareCardModel, box: Pick<Box, "x" | "y" | "width"> & { primaryWidth?: number }, palette: Palette, sizes: MetricLayout, dryRun = false) {
  const [first, ...rest] = model.metrics
  if (!first) return 0
  let height = drawMetric(ctx, first, box.x, box.y, box.primaryWidth ?? box.width, sizes.primary, palette, dryRun)
  if (!rest.length) return height
  const gap = 28
  if (fitsSideBySide(ctx, rest, box.width, gap, sizes.secondary)) {
    const width = (box.width - gap * (rest.length - 1)) / rest.length
    const top = box.y + height + 20
    const heights = rest.map((metric, index) => drawMetric(ctx, metric, box.x + index * (width + gap), top, width, sizes.secondary, palette, dryRun))
    return height + 20 + Math.max(...heights)
  }
  for (const metric of rest) height += 16 + drawMetric(ctx, metric, box.x, box.y + height + 16, box.width, sizes.secondary, palette, dryRun)
  return height
}

const TILE_ROW = 92
const TILE_NOTE_ROW = 120

// Metric tiles side by side, or one full-width row each when the amounts would get too small.
// Returns the height used.
function drawMetricTiles(ctx: ShareCanvas, model: ShareCardModel, box: Box, palette: Palette) {
  const metrics = model.metrics
  const gap = 20
  const size = metrics.length === 1 ? 64 : 50
  if (fitsSideBySide(ctx, metrics, box.width, gap, size, 56)) {
    const width = (box.width - gap * (metrics.length - 1)) / metrics.length
    metrics.forEach((metric, index) => {
      const x = box.x + index * (width + gap)
      ctx.fillStyle = palette.panel
      roundRect(ctx, x, box.y, width, box.height, 24)
      drawText(ctx, metric.label, x + 28, box.y + 52, { size: 26, color: palette.muted, weight: 500, maxWidth: width - 56, overflow: "ellipsis" })
      drawText(ctx, metric.value, x + 28, box.y + 122, { size, weight: VALUE_WEIGHT, color: toneColor(metric.tone, palette), maxWidth: width - 56 })
      if (metric.note) drawNote(ctx, metric.note, x + 28, box.y + 162, width - 56, palette, 19)
    })
    return box.height
  }
  let y = box.y
  for (const metric of metrics) {
    const height = metric.note ? TILE_NOTE_ROW : TILE_ROW
    ctx.fillStyle = palette.panel
    roundRect(ctx, box.x, y, box.width, height, 20)
    const inner = box.width - 56
    const labelWidth = Math.min(textWidth(ctx, metric.label, 500, 26), inner * 0.4)
    drawText(ctx, metric.label, box.x + 28, y + 56, { size: 26, color: palette.muted, weight: 500, maxWidth: labelWidth, overflow: "ellipsis" })
    drawText(ctx, metric.value, box.x + box.width - 28, y + 62, { size: 46, weight: VALUE_WEIGHT, color: toneColor(metric.tone, palette), align: "right", maxWidth: inner - labelWidth - 24 })
    if (metric.note) {
      const lines = wrapLines(ctx, metric.note, inner * 0.5, 400, 19, 1)
      drawText(ctx, lines[0] ?? "", box.x + 28, y + 92, { size: 19, color: palette.faint })
    }
    y += height + 12
  }
  return y - 12 - box.y
}

// Height drawMetricTiles will use, without drawing.
function metricTilesHeight(ctx: ShareCanvas, model: ShareCardModel, width: number, height: number) {
  const metrics = model.metrics
  const size = metrics.length === 1 ? 64 : 50
  if (fitsSideBySide(ctx, metrics, width, 20, size, 56)) return height
  return metrics.reduce((sum, metric) => sum + (metric.note ? TILE_NOTE_ROW : TILE_ROW), 0) + 12 * (metrics.length - 1)
}

type ColumnKey = "pnl" | "ret" | "share"
const COLUMN_WIDTH: Record<ColumnKey, number> = { share: 140, ret: 165, pnl: 215 }
const COLUMN_GAP = 24
const columnText = (row: ShareRow, key: ColumnKey) => key === "share" ? row.share : key === "ret" ? row.returnText : row.pnlText
const columnWeight = (key: ColumnKey) => key === "share" ? 500 : 600

const ROW_SCALE_MAX = 1.6

// A list with nothing but coin names: a grid of tinted tiles filling the box, as many columns
// as keep each tile close to a 2.6 : 1 shape. The last row's tiles stretch to the full width.
export function namesOnly(model: ShareCardModel) {
  return !model.columns.share && !model.columns.ret && !model.columns.pnl && !model.allocation
    && model.rows.length > 0 && !model.rows.some((row) => row.details)
}

export function chipGrid(count: number, width: number, height: number, gap: number) {
  let best = { columns: 1, rows: count, score: -1 }
  for (let columns = 1; columns <= Math.min(4, count); columns++) {
    const rows = Math.ceil(count / columns)
    const tileWidth = (width - gap * (columns - 1)) / columns
    const tileHeight = (height - gap * (rows - 1)) / rows
    const score = Math.min(tileWidth / 2.6, tileHeight)
    if (score > best.score) best = { columns, rows, score }
  }
  return { columns: best.columns, rows: best.rows }
}

function drawChips(ctx: ShareCanvas, model: ShareCardModel, box: Box, palette: Palette) {
  const rows = model.rows
  const gap = 20
  const grid = chipGrid(rows.length, box.width, box.height, gap)
  const tileHeight = (box.height - gap * (grid.rows - 1)) / grid.rows
  const size = Math.round(Math.max(30, Math.min(84, tileHeight * 0.34)))
  ctx.textBaseline = "alphabetic"
  rows.forEach((row, index) => {
    const line = Math.floor(index / grid.columns)
    const inLine = line === grid.rows - 1 ? rows.length - line * grid.columns : grid.columns
    const tileWidth = (box.width - gap * (inLine - 1)) / inLine
    const x = box.x + (index % grid.columns) * (tileWidth + gap)
    const y = box.y + line * (tileHeight + gap)
    ctx.fillStyle = row.others ? palette.panel : `${row.color}1f`
    roundRect(ctx, x, y, tileWidth, tileHeight, 24)
    ctx.fillStyle = row.color
    roundRect(ctx, x + 22, y + tileHeight * 0.22, 10, tileHeight * 0.56, 5)
    drawText(ctx, row.symbol, x + 58, y + tileHeight / 2 + size * 0.36, {
      size: row.others ? Math.round(size * 0.8) : size, weight: row.others ? 500 : 700,
      color: row.others ? palette.muted : palette.text, maxWidth: tileWidth - 58 - 24, overflow: "ellipsis",
    })
  })
}

// Metrics in a panel filling the box, centred vertically; or top-aligned without the panel
// when they do not fit inside it.
function drawMetricPanel(ctx: ShareCanvas, model: ShareCardModel, box: Box, palette: Palette, sizes: MetricLayout) {
  const inset = 36
  // A lone metric gets a larger value; it has the panel to itself.
  if (model.metrics.length === 1) sizes = { ...sizes, primary: 100 }
  const inner = { x: box.x + inset, y: box.y, width: box.width - inset * 2 }
  const height = drawMetricStack(ctx, model, inner, palette, sizes, true)
  if (height > box.height - inset * 2) {
    drawMetricStack(ctx, model, { x: box.x, y: box.y, width: box.width }, palette, sizes)
    return
  }
  ctx.fillStyle = palette.panel
  roundRect(ctx, box.x, box.y, box.width, box.height, 28)
  drawMetricStack(ctx, model, { ...inner, y: box.y + (box.height - height) / 2 }, palette, sizes)
}

function drawRows(ctx: ShareCanvas, model: ShareCardModel, box: Box, palette: Palette) {
  const rows = model.rows
  const headerHeight = 40
  ctx.textBaseline = "alphabetic"
  const empty = model.emptyNote && rows.length <= 1
  const listTop = box.y + headerHeight + (empty ? 80 : 0)
  // Rows share the whole box, so a short list is spread over the body instead of leaving the
  // bottom blank; type grows with the row up to ROW_SCALE_MAX.
  const rowHeight = empty ? Math.min(84, box.y + box.height - listTop) : (box.y + box.height - listTop) / Math.max(rows.length, 1)
  // Details sit under the symbol when there is room, otherwise on the same line.
  const hasDetails = rows.some((row) => row.details)
  const twoLine = hasDetails && rowHeight >= 56
  const scale = Math.max(0.5, Math.min(ROW_SCALE_MAX, rowHeight / (twoLine ? 80 : 72)))
  const valueSize = Math.round(30 * scale)
  const bars = model.allocation === "bars"
  const minName = 170 + (bars ? 60 : 0)

  // Numeric columns grow to fit their widest value. If they would crowd out the asset names,
  // they share the space and each column's values get one smaller font.
  const keys = (["pnl", "ret", "share"] as const).filter((key) => model.columns[key])
  const wanted = keys.map((key) => Math.max(COLUMN_WIDTH[key],
    ...rows.map((row) => columnText(row, key)).filter((text): text is string => !!text)
      .map((text) => textWidth(ctx, text, columnWeight(key), valueSize) + COLUMN_GAP)))
  const room = box.width - 24 - minName
  const total = wanted.reduce((sum, width) => sum + width, 0)
  const factor = total > room ? room / total : 1
  const columns: { key: ColumnKey; x: number; width: number; size: number }[] = []
  let cursor = box.x + box.width
  keys.forEach((key, index) => {
    const width = wanted[index] * factor
    const size = Math.min(valueSize, ...rows.map((row) => columnText(row, key)).filter((text): text is string => !!text)
      .map((text) => fitSize(ctx, text, width - COLUMN_GAP, columnWeight(key), valueSize)))
    columns.push({ key, x: cursor, width, size })
    cursor -= width
  })
  const numbersLeft = cursor
  const available = numbersLeft - box.x - 24
  const symbolSize = Math.round(32 * scale)
  // The dot grows a little with the type; the name starts after it.
  const dot = 9 * Math.max(0.8, Math.min(1.3, scale))
  const indent = Math.round(dot * 2 + 12)
  const detailSize = twoLine ? Math.round(21 * scale) : Math.max(14, Math.round(24 * scale))
  // Amount × price is never cut: in bars mode the bar gives up width so it fits.
  const detailsNeed = hasDetails ? Math.max(...rows.filter((row) => row.details).map((row) => {
    const text = textWidth(ctx, row.details!, 400, detailSize)
    return indent + text + (twoLine ? 0 : Math.min(textWidth(ctx, row.symbol, 650, symbolSize), 240) + 12)
  })) : 0
  const nameWidth = bars ? Math.min(available - 60, Math.max(170, Math.min(320, available * 0.5), detailsNeed)) : available
  const barX = box.x + nameWidth + 12
  const barWidth = Math.max(0, numbersLeft - 36 - barX)

  drawText(ctx, model.columns.asset, box.x, box.y + 26, { size: 22, color: palette.faint, weight: 500 })
  for (const column of columns) {
    drawText(ctx, model.columns[column.key]!, column.x, box.y + 26, { size: 22, color: palette.faint, weight: 500, align: "right", maxWidth: column.width - 20, overflow: "ellipsis" })
  }
  ctx.fillStyle = palette.line
  ctx.fillRect(box.x, box.y + headerHeight, box.width, 2)
  if (empty) drawText(ctx, model.emptyNote!, box.x, box.y + headerHeight + 56, { size: 26, color: palette.muted, maxWidth: box.width, overflow: "ellipsis" })
  rows.forEach((row, index) => {
    const top = listTop + index * rowHeight
    const center = top + rowHeight / 2
    const nameY = row.details && twoLine ? center - 2 * scale : center + 11 * scale
    ctx.fillStyle = row.color
    ctx.beginPath()
    ctx.arc(box.x + dot, nameY - 11 * scale, dot, 0, Math.PI * 2)
    ctx.fill()
    const symbolStyle = { size: symbolSize, weight: row.others ? 500 : 650, color: row.others ? palette.muted : palette.text, overflow: "ellipsis" as const }
    if (row.details && twoLine) {
      drawText(ctx, row.symbol, box.x + indent, nameY, { ...symbolStyle, maxWidth: nameWidth - indent })
      drawText(ctx, row.details, box.x + indent, nameY + 28 * scale, { size: detailSize, color: palette.muted, maxWidth: nameWidth - indent })
    } else if (row.details) {
      // The coin name may be cut, the amount × price after it may not.
      const detailsWidth = Math.min(textWidth(ctx, row.details, 400, detailSize), nameWidth - indent - 12 - 40)
      const symbolWidth = Math.min(textWidth(ctx, row.symbol, 650, symbolSize), nameWidth - indent - 12 - detailsWidth)
      drawText(ctx, row.symbol, box.x + indent, nameY, { ...symbolStyle, maxWidth: symbolWidth })
      drawText(ctx, row.details, box.x + indent + symbolWidth + 12, nameY, { size: detailSize, color: palette.muted, maxWidth: nameWidth - indent - symbolWidth - 12 })
    } else {
      drawText(ctx, row.symbol, box.x + indent, nameY, { ...symbolStyle, maxWidth: nameWidth - indent })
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
      const text = columnText(row, column.key)
      if (!text) continue
      const color = column.key === "share" ? palette.text : toneColor(column.key === "ret" ? row.returnTone : row.pnlTone, palette)
      drawText(ctx, text, column.x, valueY, { size: column.size, weight: columnWeight(column.key), color: text === "—" ? palette.faint : color, align: "right", maxWidth: column.width - COLUMN_GAP })
    }
    if (index < rows.length - 1) {
      ctx.fillStyle = palette.line
      ctx.fillRect(box.x + indent, top + rowHeight - 1, box.width - indent, 1)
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
  // The date is drawn in full; the brand gives up nothing, the date shrinks if it must.
  const brandRight = pad + 76 + textWidth(ctx, model.brand, 700, 34) + 32
  drawText(ctx, model.asOf, width - pad, pad + 32, { size: 24, color: palette.muted, align: "right", maxWidth: width - pad - brandRight })
  const titleY = pad + 128
  drawText(ctx, model.title, pad, titleY, { size: 54, weight: 700, color: palette.text, maxWidth: width - pad * 2, overflow: "ellipsis" })
  if (model.partialNote) drawText(ctx, model.partialNote, pad, titleY + 40, { size: 22, color: palette.faint, maxWidth: width - pad * 2, overflow: "ellipsis" })
  const contentTop = titleY + (model.partialNote ? 76 : 50)
  const footerTop = height - pad - 34
  const pie = model.allocation === "pie"

  if (model.orientation === "portrait") {
    const inner = width - pad * 2
    let listTop = contentTop + 24
    const bodyBottom = footerTop - 44
    if (pie) {
      const hasMetrics = model.metrics.length > 0
      // The donut takes the room the list does not need (about 84 px a row).
      const spare = bodyBottom - (contentTop + 20) - 40 - 24 - (model.rows.length || 1) * 84 - 40
      const radius = Math.round(Math.max(150, Math.min(hasMetrics ? 180 : 240, spare / 2)))
      const sizes = { primary: 76, secondary: 44 }
      const stackBox = { x: pad, y: contentTop + 20, width: inner - radius * 2 - 48 }
      const stackHeight = hasMetrics ? drawMetricStack(ctx, model, stackBox, palette, sizes, true) : 0
      const heroHeight = Math.max(radius * 2 + 40, stackHeight + 40)
      drawDonut(ctx, model.rows, hasMetrics ? width - pad - radius : width / 2, contentTop + 20 + radius, radius, palette)
      // Metrics shorter than the donut are centred beside it rather than leaving a gap below.
      if (hasMetrics) drawMetricStack(ctx, model, { ...stackBox, y: stackBox.y + Math.max(0, (radius * 2 - stackHeight) / 2) }, palette, sizes)
      listTop = contentTop + heroHeight + 24
    } else if (model.metrics.length) {
      const tilesHeight = metricTilesHeight(ctx, model, inner, 220)
      drawMetricTiles(ctx, model, { x: pad, y: contentTop + 20, width: inner, height: tilesHeight }, palette)
      listTop = contentTop + 20 + tilesHeight + 40
    }
    const listBox = { x: pad, y: listTop, width: inner, height: bodyBottom - listTop }
    if (namesOnly(model)) drawChips(ctx, model, { ...listBox, y: listBox.y + 16, height: listBox.height - 16 }, palette)
    else drawRows(ctx, model, listBox, palette)
  } else {
    const wide = !!model.columns.pnl
    const leftWidth = wide ? 470 : 540
    const rightX = pad + leftWidth + 64
    const bottom = footerTop - 48
    const sizes = { primary: 76, secondary: 46 }
    const stackBox: Pick<Box, "x" | "y" | "width"> & { primaryWidth?: number } = { x: pad, y: contentTop + 10, width: leftWidth }
    const hasMetrics = model.metrics.length > 0
    const minRadius = 64
    if (pie && hasMetrics && bottom - (stackBox.y + drawMetricStack(ctx, model, stackBox, palette, sizes, true)) - 40 < minRadius * 2) {
      // No room under the metrics: the donut sits beside the primary metric instead.
      const radius = 72
      stackBox.primaryWidth = leftWidth - radius * 2 - 28
      drawDonut(ctx, model.rows, pad + leftWidth - radius, stackBox.y + radius + 6, radius, palette)
      drawMetricStack(ctx, model, stackBox, palette, sizes)
    } else {
      let stackEnd = contentTop
      if (hasMetrics && !pie) drawMetricPanel(ctx, model, { x: pad, y: contentTop + 10, width: leftWidth, height: bottom - contentTop - 10 }, palette, sizes)
      else if (hasMetrics) stackEnd += 10 + drawMetricStack(ctx, model, stackBox, palette, sizes)
      if (pie) {
        const radius = Math.max(minRadius, Math.min(hasMetrics ? 150 : 220, (bottom - stackEnd - 40) / 2))
        const cy = hasMetrics ? Math.max(stackEnd + 30 + radius, (stackEnd + bottom) / 2) : (contentTop + bottom) / 2
        drawDonut(ctx, model.rows, pad + leftWidth / 2, Math.min(cy, bottom - radius), radius, palette)
      }
    }
    const hasLeft = pie || hasMetrics
    const listX = hasLeft ? rightX : pad
    const listBox = { x: listX, y: contentTop + 10, width: width - pad - listX, height: bottom - contentTop - 10 }
    if (namesOnly(model)) drawChips(ctx, model, { ...listBox, y: listBox.y + 16, height: listBox.height - 16 }, palette)
    else drawRows(ctx, model, listBox, palette)
  }

  // Footer: always present.
  ctx.fillStyle = palette.line
  ctx.fillRect(pad, footerTop - 20, width - pad * 2, 2)
  drawText(ctx, model.footer[0], pad, footerTop + 26, { size: 24, weight: 600, color: palette.muted })
  drawText(ctx, model.footer[1], width - pad, footerTop + 26, { size: 24, weight: 600, color: palette.accent, align: "right" })
  ctx.restore()
}
