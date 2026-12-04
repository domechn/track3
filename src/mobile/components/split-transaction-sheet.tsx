import type { ComponentProps } from "react";
import type { Transaction } from "@/middlelayers/types";
import SplitTransactionForm from "@/components/split-transaction-form";
import { splitResultToast } from "@/components/split-transaction-dialog";
import { useTranslation } from "@/mobile/i18n";
import { BottomSheet } from "@/mobile/components/mobile";
import { toast } from "@/mobile/components/ui/use-toast";

type FormProps = ComponentProps<typeof SplitTransactionForm>;

// Phone shell of the split form: a bottom sheet with 44px controls. `onChanged` reloads the coin page.
export default function SplitTransactionSheet({ transaction, onClose, onChanged, ...form }:
  Omit<FormProps, "transaction" | "onCancel" | "onApplied" | "touch"> & { transaction?: Transaction | null; onClose: () => void; onChanged: () => void }) {
  const { t } = useTranslation();
  return <BottomSheet open={Boolean(transaction)} onOpenChange={(open) => { if (!open) onClose(); }}
    title={t("coin.split.title")} className="split-transaction-sheet">
    {transaction && <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">{t("coin.split.description")}</p>
      <SplitTransactionForm key={transaction.id} {...form} transaction={transaction} touch onCancel={onClose}
        onApplied={(result) => { onClose(); toast(splitResultToast(result, t)); onChanged(); }} />
    </div>}
  </BottomSheet>;
}
