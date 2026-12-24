import { useState } from "react";
import { Share1Icon } from "@radix-ui/react-icons";
import type { CurrencyRateDetail, QuoteColor } from "@/middlelayers/types";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import ShareOptionsPanel, { type ShareToggleProps } from "./share-options";
import SharePreview from "./share-preview";
import { useShareCard } from "./use-share-card";
import { copyShareCard, exportShareCard } from "./export";

export type ShareAction = "idle" | "working" | "copied" | "exported" | "failed";

function DesktopToggle({ id, label, checked, onCheckedChange, disabled }: ShareToggleProps) {
  return <Switch id={id} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />;
}

function ShareDialogBody({ currency, quoteColor }: { currency: CurrencyRateDetail; quoteColor: QuoteColor }) {
  const { t, locale } = useTranslation();
  const card = useShareCard({ t, locale, currency, quoteColor, orientation: "landscape" });
  const [action, setAction] = useState<ShareAction>("idle");
  const run = async (task: () => Promise<boolean | void>, done: ShareAction) => {
    if (!card.model || !card.exportable) return;
    setAction("working");
    try {
      const result = await task();
      setAction(result === false ? "idle" : done);
    } catch {
      setAction("failed");
    }
  };
  const message = action === "copied" ? t("share.status.copied") : action === "exported" ? t("share.status.exported")
    : action === "failed" ? t("share.status.failed") : "";
  return <div className="t3-share-layout" data-state={card.state} data-action={action}>
    <ShareOptionsPanel options={card.options} onChange={(next) => { setAction("idle"); card.setOptions(next); }}
      holdings={card.holdings} t={t} Toggle={DesktopToggle} disabled={action === "working"} />
    <div className="t3-share-stage">
      {card.state === "failed"
        ? <div className="t3-share-preview" role="alert"><span>{t("share.status.loadFailed")}</span></div>
        : <SharePreview model={card.model} loadingLabel={t("share.card.loading")} />}
      <div className="t3-share-actions">
        <span role="status" aria-live="polite">{message}</span>
        <Button variant="outline" disabled={!card.exportable || action === "working"}
          onClick={() => void run(() => copyShareCard(card.model!), "copied")}>{t("share.action.copy")}</Button>
        <Button disabled={!card.exportable || action === "working"}
          onClick={() => void run(() => exportShareCard(card.model!, card.fileName), "exported")}>{t("share.action.export")}</Button>
      </div>
    </div>
  </div>;
}

export default function ShareDialog({ currency, quoteColor }: { currency: CurrencyRateDetail; quoteColor: QuoteColor }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="outline" size="sm" className="t3-share-button" onClick={() => setOpen(true)}>
      <Share1Icon aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />{t("share.button")}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="t3-share-dialog">
        <DialogHeader>
          <DialogTitle>{t("share.title")}</DialogTitle>
          <DialogDescription>{t("share.description")}</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so the options reset to their defaults on every opening. */}
        {open && <ShareDialogBody currency={currency} quoteColor={quoteColor} />}
      </DialogContent>
    </Dialog>
  </>;
}
