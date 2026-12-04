import type { ComponentProps } from "react";
import type { Transaction } from "@/middlelayers/types";
import { useTranslation } from "@/i18n";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { toast } from "./ui/use-toast";
import SplitTransactionForm, { type SplitApplied } from "./split-transaction-form";

type FormProps = ComponentProps<typeof SplitTransactionForm>;

// Result copy shared by the desktop dialog and the phone sheet.
export function splitResultToast(result: SplitApplied, t: (key: string) => string) {
  return result.withdrawFailed
    ? { description: t("coin.split.withdrawFailed").replace("{wallet}", result.wallet), variant: "destructive" as const }
    : { description: t("coin.split.success").replace("{count}", String(result.parts)) };
}

// Desktop shell of the split form: one dialog, one commit. `onChanged` reloads the coin page.
export default function SplitTransactionDialog({ transaction, onClose, onChanged, ...form }:
  Omit<FormProps, "transaction" | "onCancel" | "onApplied" | "touch"> & { transaction?: Transaction; onClose: () => void; onChanged: () => void }) {
  const { t } = useTranslation();
  return <Dialog open={!!transaction} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-[560px]">
      <DialogHeader>
        <DialogTitle>{t("coin.split.title")}</DialogTitle>
        <p className="text-sm text-muted-foreground">{t("coin.split.description")}</p>
      </DialogHeader>
      {transaction && <SplitTransactionForm key={transaction.id} {...form} transaction={transaction} onCancel={onClose}
        onApplied={(result) => { onClose(); toast(splitResultToast(result, t)); onChanged(); }} />}
    </DialogContent>
  </Dialog>;
}
