import { useMemo, useState } from "react"
import type { CurrencyRateDetail, QuoteColor } from "@/middlelayers/types"
import { buildShareCardModel, defaultShareOptions, shareFileName, type ShareOptions, type Translate } from "./model"
import { useShareData } from "./use-share-data"

export function currentAppTheme(): "light" | "dark" {
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light"
}

// Mount this only while the dialog is open: options are plain component state, so every
// opening starts from defaultShareOptions() with all money options OFF. Nothing is persisted.
export function useShareCard({ t, locale, currency, quoteColor, orientation }: {
  t: Translate
  locale: string
  currency: CurrencyRateDetail
  quoteColor: QuoteColor
  orientation: "portrait" | "landscape"
}) {
  const [options, setOptions] = useState<ShareOptions>(() => defaultShareOptions(currentAppTheme(), orientation))
  const { input, failed } = useShareData(true, options.range, options.showReturn || options.showPnl)
  const model = useMemo(() => input
    ? buildShareCardModel({ input, options, currency, quoteColor, t, locale })
    : null, [input, options, currency, quoteColor, t, locale])
  const state: "loading" | "ready" | "failed" = failed ? "failed" : model ? "ready" : "loading"
  // Copy and Save wait for the returns, so a PNG never contains "— Loading…".
  const needsReturns = options.showReturn || options.showPnl
  const exportable = !!model && !(needsReturns && input?.returns.status === "loading")
  return {
    options,
    setOptions,
    holdings: input?.holdings ?? [],
    model,
    state,
    exportable,
    fileName: shareFileName(input?.asOf ?? null),
  }
}
