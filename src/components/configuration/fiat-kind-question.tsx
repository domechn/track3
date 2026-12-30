import { useCallback, useRef, useState } from "react";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { OtherKind } from "@/middlelayers/datafetch/types";
import { fiatCurrencyName, needsFiatKindAnswer, withOtherKind } from "@/middlelayers/others-fiat";
import type { OtherRow } from "./types";

// States of the "is this the fiat currency?" question (docs/state-machines/app.md).
export type FiatKindQuestionState = "idle" | "asking";
export const fiatKindQuestionStates: readonly FiatKindQuestionState[] = ["idle", "asking"];

type Pending = { entry: OtherRow; save: (entry: OtherRow) => void; cancel?: () => void };

export type FiatKindQuestion = {
  state: FiatKindQuestionState;
  code?: string;
  // Saves at once unless the entry has a fiat code without an answer; then asks first.
  request: (entry: OtherRow, save: (entry: OtherRow) => void, cancel?: () => void) => void;
  // Asks again for an entry that already has an answer, to change it.
  change: (entry: OtherRow, save: (entry: OtherRow) => void) => void;
  answer: (kind: OtherKind) => void;
  dismiss: () => void;
};

export function useFiatKindQuestion(): FiatKindQuestion {
  const [pending, setPending] = useState<Pending>();
  const current = useRef<Pending>();
  const open = (next?: Pending) => { current.current = next; setPending(next); };
  const request = useCallback((entry: OtherRow, save: (entry: OtherRow) => void, cancel?: () => void) => {
    if (needsFiatKindAnswer(entry)) open({ entry, save, cancel });
    else save(entry);
  }, []);
  const change = useCallback((entry: OtherRow, save: (entry: OtherRow) => void) => {
    open({ entry, save });
  }, []);
  const answer = useCallback((kind: OtherKind) => {
    const asked = current.current;
    if (!asked) return;
    open(undefined);
    asked.save(withOtherKind(asked.entry, kind));
  }, []);
  const dismiss = useCallback(() => {
    const asked = current.current;
    open(undefined);
    asked?.cancel?.();
  }, []);
  return {
    state: pending ? "asking" : "idle",
    code: pending?.entry.symbol.trim().toUpperCase(),
    request, change, answer, dismiss,
  };
}

export function fiatQuestionText(t: (key: string) => string, locale: string, code: string) {
  return {
    title: t("config.others.fiat.question").replace("{code}", code).replace("{name}", fiatCurrencyName(code, locale)),
    detail: t("config.others.fiat.detail").replace("{code}", code),
  };
}

// The question, its detail and the two answers. Add dialogs show it in place of their form.
export function FiatKindQuestionBody({ question, t, locale, Title, Description, Footer }: {
  question: FiatKindQuestion;
  t: (key: string) => string;
  locale: string;
  Title: React.ElementType;
  Description: React.ElementType;
  Footer: React.ElementType;
}) {
  const text = fiatQuestionText(t, locale, question.code ?? "");
  return <div data-testid="fiat-kind-question" data-state={question.state} className="grid gap-4">
    <div className="flex flex-col space-y-2 text-center sm:text-left">
      <Title>{text.title}</Title>
      <Description>{text.detail}</Description>
    </div>
    <Footer>
      <Button variant="outline" onClick={() => question.answer("crypto")}>{t("config.others.fiat.no")}</Button>
      <Button onClick={() => question.answer("fiat")}>{t("config.others.fiat.yes")}</Button>
    </Footer>
  </div>;
}

// Standalone question for list actions (rename, change), where no dialog is open yet.
export function FiatKindDialog({ question, t, locale }: {
  question: FiatKindQuestion;
  t: (key: string) => string;
  locale: string;
}) {
  return <AlertDialog open={question.state === "asking"} onOpenChange={(open) => { if (!open) question.dismiss(); }}>
    <AlertDialogContent className="sm:max-w-[425px]">
      <FiatKindQuestionBody question={question} t={t} locale={locale}
        Title={AlertDialogTitle} Description={AlertDialogDescription} Footer={AlertDialogFooter} />
    </AlertDialogContent>
  </AlertDialog>;
}
