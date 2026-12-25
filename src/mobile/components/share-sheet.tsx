import { useState } from "react";
import { Share1Icon } from "@radix-ui/react-icons";
import type { CurrencyRateDetail, QuoteColor } from "@/middlelayers/types";
import { useTranslation } from "@/mobile/i18n";
import { BottomSheet, SegmentedControl, Switch } from "@/mobile/components/mobile";
import ShareOptionsPanel, { type ShareChoiceProps, type ShareToggleProps } from "@/components/share-card/share-options";
import SharePreview from "@/components/share-card/share-preview";
import { useShareCard } from "@/components/share-card/use-share-card";
import { canShareShareCard, copyShareCard, shareShareCard } from "@/components/share-card/export";
import type { ShareAction } from "@/components/share-card/share-dialog";

function MobileToggle({ id, label, checked, onCheckedChange, disabled }: ShareToggleProps) {
  return <Switch id={id} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />;
}

function MobileChoice<T extends string>({ label, value, options, onChange, disabled }: ShareChoiceProps<T>) {
  return <SegmentedControl label={label} value={value} options={options} onChange={onChange} disabled={disabled} />;
}

function ShareSheetBody({ currency, quoteColor }: { currency: CurrencyRateDetail; quoteColor: QuoteColor }) {
  const { t, locale } = useTranslation();
  const card = useShareCard({ t, locale, currency, quoteColor, orientation: "portrait" });
  const [action, setAction] = useState<ShareAction | "shared">("idle");
  const nativeShare = canShareShareCard();
  const run = async (task: () => Promise<ShareAction | "shared" | "cancelled">) => {
    if (!card.model || !card.exportable) return;
    setAction("working");
    try {
      const result = await task();
      setAction(result === "cancelled" ? "idle" : result);
    } catch {
      setAction("failed");
    }
  };
  const message = action === "copied" ? t("share.status.copied") : action === "exported" ? t("share.status.exported")
    : action === "failed" ? t("share.status.failed") : "";
  return <div className="t3-share-layout t3-share-mobile" data-state={card.state} data-action={action}>
    {card.state === "failed"
      ? <div className="t3-share-preview" role="alert"><span>{t("share.status.loadFailed")}</span></div>
      : <SharePreview model={card.model} loadingLabel={t("share.card.loading")} />}
    <div className="t3-share-actions">
      <button type="button" className="mobile-primary-button" disabled={!card.exportable || action === "working"}
        onClick={() => void run(async () => {
          const result = await shareShareCard(card.model!, card.fileName);
          return result === "saved" ? "exported" : result;
        })}>{nativeShare ? t("share.action.share") : t("share.action.export")}</button>
      <button type="button" className="mobile-secondary-button" disabled={!card.exportable || action === "working"}
        onClick={() => void run(async () => { await copyShareCard(card.model!); return "copied"; })}>{t("share.action.copy")}</button>
      <span role="status" aria-live="polite">{message}</span>
    </div>
    <ShareOptionsPanel options={card.options} onChange={(next) => { setAction("idle"); card.setOptions(next); }}
      holdings={card.holdings} t={t} Toggle={MobileToggle} Choice={MobileChoice} disabled={action === "working"} />
  </div>;
}

export function ShareButton({ className = "", onClick }: { className?: string; onClick: () => void }) {
  const { t } = useTranslation();
  return <button type="button" className={`t3-share-mobile-button ${className}`} onClick={onClick}>
    <Share1Icon aria-hidden="true" /><span>{t("share.button")}</span>
  </button>;
}

// Controlled sheet without a trigger: on iPad the Share item in the sidebar opens it from any page.
export function ShareSheetPanel({ currency, quoteColor, open, onOpenChange }: {
  currency: CurrencyRateDetail; quoteColor: QuoteColor; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return <BottomSheet open={open} onOpenChange={onOpenChange} title={t("share.title")} detents={["large"]} className="t3-share-sheet">
    {/* Mounted only while open, so the options reset to their defaults on every opening. */}
    {open && <ShareSheetBody currency={currency} quoteColor={quoteColor} />}
  </BottomSheet>;
}

// Phone: the Overview header button and its sheet.
export default function ShareSheet({ currency, quoteColor, className }: { currency: CurrencyRateDetail; quoteColor: QuoteColor; className?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <ShareButton className={className} onClick={() => setOpen(true)} />
    <ShareSheetPanel currency={currency} quoteColor={quoteColor} open={open} onOpenChange={setOpen} />
  </>;
}
