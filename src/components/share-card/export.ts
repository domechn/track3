import { drawShareCard, shareCardSize, type ShareCanvas } from "./render"
import type { ShareCardModel } from "./model"
import { exportFile } from "@/utils/export-file"
import { shareExport } from "@/utils/share-export"
import { writePngFile } from "@/utils/png-file"
import { isIOS } from "@/utils/platform"
import { isTauri } from "@tauri-apps/api/core"

// Everything here stays on the device: the PNG is drawn locally and handed to the clipboard,
// a save dialog or the iOS share sheet. Nothing is uploaded.

export async function waitForCardFonts() {
  const fonts = typeof document !== "undefined" ? document.fonts : undefined
  if (!fonts?.load) return
  await Promise.all([
    fonts.load(`400 24px "Public Sans Variable"`),
    fonts.load(`700 24px "Public Sans Variable"`),
  ]).catch(() => undefined)
}

export function paintShareCard(canvas: HTMLCanvasElement, model: ShareCardModel) {
  const { width, height } = shareCardSize(model)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) return false
  drawShareCard(ctx as unknown as ShareCanvas, model)
  return true
}

export async function renderShareCardBlob(model: ShareCardModel): Promise<Blob> {
  await waitForCardFonts()
  const canvas = document.createElement("canvas")
  if (!paintShareCard(canvas, model)) throw new Error("Canvas 2D context is unavailable")
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png"))
}

async function blobBytes(blob: Blob) {
  return new Uint8Array(await blob.arrayBuffer())
}

export async function copyShareCard(model: ShareCardModel): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("Image clipboard is unavailable")
  // Passing the promise keeps the user gesture alive in WebKit while the PNG encodes.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": renderShareCardBlob(model) })])
}

export async function exportShareCard(model: ShareCardModel, fileName: string): Promise<boolean> {
  const bytes = await blobBytes(await renderShareCardBlob(model))
  if (!isTauri()) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }))
    const link = document.createElement("a")
    link.href = url
    link.download = fileName
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  }
  return exportFile(fileName, ["png"], (path) => writePngFile(path, bytes), "PNG")
}

// The iOS share sheet receives the PNG itself (UIActivityViewController via ios_share_file);
// elsewhere this falls back to saving the file.
export function canShareShareCard() {
  return isIOS() && isTauri()
}

export async function shareShareCard(model: ShareCardModel, fileName: string): Promise<"shared" | "saved" | "cancelled"> {
  if (!canShareShareCard()) return await exportShareCard(model, fileName) ? "saved" : "cancelled"
  const bytes = await blobBytes(await renderShareCardBlob(model))
  await shareExport((path) => writePngFile(path, bytes), fileName)
  return "shared"
}
