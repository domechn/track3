import { memo, useState } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import ConfirmDeleteDialog from "@/components/common/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Link2Icon,
  PlusIcon,
  TrashIcon,
} from "@radix-ui/react-icons";
import { useTranslation } from "@/i18n";
import type { OthersSectionProps, OtherDraft } from "./types";
import { CustomPriceFields, parsePriceDraft, priceDraft } from "./custom-price-fields";
import type { PriceDraft } from "./custom-price-fields";
import { validateCustomPrice } from "@/middlelayers/custom-price";
import { BackpackIcon } from "@radix-ui/react-icons";
import EmptyState from "@/components/empty-state";
import { AliasRename } from "./alias-rename";
import { sourceAliasFallback } from "@/components/source-display-name";
import { canSetAsFiat, isFiatOther, withOtherKind, withOtherSymbol } from "@/middlelayers/others-fiat";
import { FiatKindDialog, FiatKindQuestionBody, useFiatKindQuestion } from "./fiat-kind-question";
import type { OtherRow } from "./types";

const CONFIG_LIST_PAGE_SIZE = 30;

const OthersSection = memo(function OthersSection({
  others,
  renameNames,
  renameOffset = 0,
  baseCurrency,
  othersPage,
  othersPageCount,
  pagedOthers,
  pagedOthersStartIndex,
  otherAmountDraftMap,
  onAdd,
  onPriceChange,
  onOthersChange,
  onOtherAmountInputChange,
  onCommitOtherAmountInput,
  onOthersPageChange,
  onRemove,
  onRename,
  onOtherUpdate,
  onOpenAttachModal,
  getAttachDisplayLabel,
}: OthersSectionProps) {
  const { t, locale } = useTranslation();
  const question = useFiatKindQuestion();
  // The symbol is committed on blur or Enter, so the fiat question is asked once per rename.
  const [symbolDrafts, setSymbolDrafts] = useState<Record<number, string>>({});
  const applyRow = (idx: number, row: OtherRow) => {
    if (onOtherUpdate) onOtherUpdate(idx, row);
    else onOthersChange(idx, "symbol", row.symbol);
  };
  function commitSymbol(idx: number) {
    const draft = symbolDrafts[idx];
    if (draft === undefined) return;
    setSymbolDrafts((current) => {
      const next = { ...current };
      delete next[idx];
      return next;
    });
    const row = others[idx];
    if (!row || draft === row.symbol) return;
    question.request(withOtherSymbol(row, draft), (saved) => applyRow(idx, saved));
  }
  const [priceEditor, setPriceEditor] = useState<number | null>(null);
  const [priceValue, setPriceValue] = useState<PriceDraft>(priceDraft());
  const [priceError, setPriceError] = useState(false);
  const editedOther = priceEditor === null ? undefined : others[priceEditor];
  const customSymbols = others.map((row) => row.symbol);

  function commitPrice() {
    if (!editedOther || priceEditor === null) return;
    const parsed = parsePriceDraft(priceValue, others, editedOther.symbol, editedOther.price, baseCurrency?.rate);
    if (!parsed.valid) { setPriceError(true); return; }
    onPriceChange(priceEditor, parsed.price);
    setPriceEditor(null);
  }

  return (
    <TooltipProvider>
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-4 touch:flex-wrap">
            <div>
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {t("config.others")}
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("config.addOtherDesc")}
              </p>
            </div>

            <AddOtherDialog
              t={t}
              onAdd={onAdd}
              others={others}
              baseCurrency={baseCurrency}
              locale={locale}
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {others.length === 0 ? (
            <EmptyState icon={BackpackIcon} title={t("config.sources.empty.custom")}
              hint={t("fidelity.source.emptyBody")} />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("config.alias")}</TableHead>
                    <TableHead>{t("config.symbol")}</TableHead>
                    <TableHead>{t("config.amount")}</TableHead>
                    <TableHead className="w-[84px] touch:w-[120px] text-right">
                      {t("config.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedOthers.map((o, idx) => {
                    const globalIdx = pagedOthersStartIndex + idx;
                    const priceLabel = t(!o.price ? "config.customPrice.market" :
                      validateCustomPrice(o.price, customSymbols, o.symbol)
                        ? `config.customPrice.${o.price.kind}` : "config.customPrice.invalidRule");
                    return (
                      <TableRow
                        key={"other" + globalIdx}
                        className="h-[42px] group align-middle"
                      >
                        <TableCell>
                          <Input
                            type="text"
                            maxLength={100}
                            name="alias"
                            aria-label={t("config.alias")}
                            placeholder={t("config.placeholder.alias")}
                            value={o.alias ?? ""}
                            autoComplete="off"
                            onChange={(e) => onOthersChange(globalIdx, "alias", e.target.value)}
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="text"
                            maxLength={50}
                            name="symbol"
                            placeholder={t("config.placeholder.symbol")}
                            value={symbolDrafts[globalIdx] ?? o.symbol}
                            autoComplete="off"
                            onChange={(e) => {
                              const value = e.target.value;
                              setSymbolDrafts((current) => ({ ...current, [globalIdx]: value }));
                            }}
                            onBlur={() => commitSymbol(globalIdx)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitSymbol(globalIdx);
                            }}
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="text"
                            inputMode="decimal"
                            name="amount"
                            placeholder="0"
                            value={
                              otherAmountDraftMap[globalIdx] ?? `${o.amount}`
                            }
                            onChange={(e) =>
                              onOtherAmountInputChange(
                                globalIdx,
                                e.target.value,
                              )
                            }
                            onBlur={() => onCommitOtherAmountInput(globalIdx)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-0">
                            <AliasRename alias={o.alias} name={o.alias || o.symbol} fallback={sourceAliasFallback("custom", o.symbol)}
                              names={renameNames ?? others.map((item) => item.alias || item.symbol)} index={renameOffset + globalIdx}
                              onRename={(alias) => onRename?.(globalIdx, alias)} />
                            {o.attachTo ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-7 w-7"
                                    onClick={() => onOpenAttachModal(globalIdx)}
                                  >
                                    <Link2Icon className="h-4 w-4 text-primary" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                  <p>
                                    {t("config.others.attachedTo")}{" "}
                                    {getAttachDisplayLabel(o.attachTo)}
                                  </p>
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                onClick={() => onOpenAttachModal(globalIdx)}
                                title={t("config.others.attachTo")}
                              >
                                <Link2Icon className="h-4 w-4 text-muted-foreground/50 hover:text-muted-foreground" />
                              </Button>
                            )}
                            {isFiatOther(o) && <Button size="sm" variant="ghost" className="min-h-11"
                              aria-label={t("config.others.fiat.change").replace("{code}", o.symbol)}
                              onClick={() => question.change(o, (saved) => applyRow(globalIdx, saved))}>
                              {t("config.others.fiat.label")}
                            </Button>}
                            {canSetAsFiat(o) && <Button size="sm" variant="ghost" className="min-h-11"
                              aria-label={t("config.others.fiat.setAsFiatFor").replace("{code}", o.symbol)}
                              onClick={() => applyRow(globalIdx, withOtherKind(o, "fiat"))}>
                              {t("config.others.fiat.setAsFiat")}
                            </Button>}
                            {!o.attachTo && !isFiatOther(o) && <Button size="sm" variant="ghost" className="min-h-11"
                              aria-label={`${t("config.customPrice.editFor").replace("{symbol}", o.symbol)}, ${priceLabel}`}
                              onClick={() => { setPriceEditor(globalIdx); setPriceValue(priceDraft(o.price, baseCurrency?.rate)); setPriceError(false); }}>
                              {priceLabel}
                            </Button>}
                            <ConfirmDeleteDialog
                              trigger={<Button size="icon" variant="ghost" className="h-7 w-7" title={t("common.delete")}>
                                <TrashIcon className="h-4 w-4 text-muted-foreground" />
                              </Button>}
                              title={t("config.removeDialogTitle")}
                              description={t("config.removeDialogDesc")}
                              cancelLabel={t("common.cancel")}
                              actions={[{ label: t("common.delete"), onClick: () => onRemove(globalIdx) }]}
                            />
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {others.length > CONFIG_LIST_PAGE_SIZE && (
                <div className="flex items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onOthersPageChange(Math.max(othersPage - 1, 0))
                    }
                    disabled={othersPage <= 0}
                  >
                    <ChevronLeftIcon />
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {othersPage + 1} / {othersPageCount}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onOthersPageChange(
                        Math.min(othersPage + 1, othersPageCount - 1),
                      )
                    }
                    disabled={othersPage >= othersPageCount - 1}
                  >
                    <ChevronRightIcon />
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      <FiatKindDialog question={question} t={t} locale={locale} />
      <Dialog open={priceEditor !== null} onOpenChange={(open) => { if (!open) setPriceEditor(null); }}>
        <DialogContent className="t3-source-editor sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>{t("config.customPrice.title")}</DialogTitle>
            <DialogDescription>{t("config.customPrice.description")}</DialogDescription>
          </DialogHeader>
          <CustomPriceFields draft={priceValue} onChange={setPriceValue} t={t}
            currency={baseCurrency?.currency} rate={baseCurrency?.rate} />
          {priceError && <p role="alert" className="text-sm text-destructive">{t("config.customPrice.invalid")}</p>}
          <DialogFooter><Button onClick={commitPrice}>{t("common.save")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
});

// Internal sub-component for the Add Other dialog
function AddOtherDialog({
  t,
  onAdd,
  others,
  baseCurrency,
  locale,
}: {
  t: (key: string) => string;
  onAdd: (val: OtherDraft) => void;
  others: OthersSectionProps["others"];
  baseCurrency?: OthersSectionProps["baseCurrency"];
  locale: string;
}) {
  const question = useFiatKindQuestion();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<OtherDraft>({
    symbol: "",
    amount: 0,
  });
  const [amountDraft, setAmountDraft] = useState("");
  const [priceValue, setPriceValue] = useState<PriceDraft>(priceDraft());
  const [priceError, setPriceError] = useState(false);

  function handleSubmit() {
    if (!draft.symbol) {
      return;
    }
    const parsed = parsePriceDraft(priceValue, others, draft.symbol, undefined, baseCurrency?.rate);
    if (!parsed.valid) { setPriceError(true); return; }
    question.request({
      ...draft,
      amount: parseAmountInput(amountDraft),
      ...(parsed.price ? { price: parsed.price } : {}),
    }, (entry) => {
      onAdd(entry);
      setDraft({ symbol: "", amount: 0 });
      setAmountDraft("");
      setPriceValue(priceDraft());
      setPriceError(false);
      setOpen(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <PlusIcon className="h-4 w-4 mr-1" />
          {t("config.addSymbol")}
        </Button>
      </DialogTrigger>
      <DialogContent className="t3-source-editor sm:max-w-[425px]" onEscapeKeyDown={(event) => {
        // Escape on the fiat question goes back to the form with its values.
        if (question.state === "asking") { event.preventDefault(); question.dismiss(); }
      }}>
        {question.state === "asking" ? <FiatKindQuestionBody question={question} t={t} locale={locale}
          Title={DialogTitle} Description={DialogDescription} Footer={DialogFooter} /> : <>
        <DialogHeader>
          <DialogTitle>{t("config.addOther")}</DialogTitle>
          <DialogDescription>
            {t("config.addOtherDialogDesc")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-4">
          <div className="grid grid-cols-4 items-center gap-4">
            <Label htmlFor="alias" className="text-right">
              {t("config.formAlias")}
            </Label>
            <Input
              id="alias"
              value={draft.alias ?? ""}
              autoComplete="off"
              onChange={(e) => setDraft({ ...draft, alias: e.target.value })}
              className="col-span-3"
            />
          </div>
          <div className="grid grid-cols-4 items-center gap-4">
            <Label htmlFor="symbol" className="text-right">
              {t("config.formSymbol")}
            </Label>
            <Input
              id="symbol"
              value={draft.symbol}
              autoComplete="off"
              onChange={(e) => setDraft({ ...draft, symbol: e.target.value })}
              className="col-span-3"
            />
          </div>
          <div className="grid grid-cols-4 items-center gap-4">
            <Label htmlFor="amount" className="text-right">
              {t("config.formAmount")}
            </Label>
            <Input
              id="amount"
              type="text"
              inputMode="decimal"
              value={amountDraft}
              onChange={(e) => setAmountDraft(e.target.value)}
              onBlur={() =>
                setDraft({
                  ...draft,
                  amount: parseAmountInput(amountDraft),
                })
              }
              className="col-span-3"
            />
          </div>
          <CustomPriceFields draft={priceValue} onChange={setPriceValue} t={t}
            currency={baseCurrency?.currency} rate={baseCurrency?.rate} />
          {priceError && <p role="alert" className="text-sm text-destructive">{t("config.customPrice.invalid")}</p>}
        </div>
        <DialogFooter>
          <Button type="submit" onClick={handleSubmit}>
            {t("config.saveChanges")}
          </Button>
        </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  );
}

function parseAmountInput(raw: string): number {
  if (!raw.trim()) {
    return 0;
  }
  const parsed = Number(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export { OthersSection };
