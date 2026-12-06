import { render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { chooseSelect } from "@/test/radix-select";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ModalPage } from "@/mobile/components/mobile/overlays";
import { useTranslation } from "@/i18n";
import { CustomPriceFields, priceDraft, type PriceDraft } from "./custom-price-fields";

it("changes the followed asset type inside the price dialog", async () => {
  function Editor() {
    const { t } = useTranslation();
    const [draft, setDraft] = useState<PriceDraft>({ ...priceDraft(), kind: "follow" });
    return <Dialog open><DialogContent><DialogTitle>Custom price</DialogTitle>
      <CustomPriceFields draft={draft} onChange={setDraft} t={t} />
    </DialogContent></Dialog>;
  }
  render(<Editor />);
  const trigger = screen.getByRole("combobox", { name: "Listed asset type" });
  await chooseSelect(trigger, "Stock");
  expect(trigger).toHaveTextContent("Stock");
});

it("opens the followed asset type menu inside the phone editor", async () => {
  function Editor() {
    const { t } = useTranslation();
    const [draft, setDraft] = useState<PriceDraft>({ ...priceDraft(), kind: "follow" });
    return <ModalPage title="Custom asset">
      <CustomPriceFields draft={draft} onChange={setDraft} t={t} />
    </ModalPage>;
  }
  render(<Editor />);
  const trigger = screen.getByRole("combobox", { name: "Listed asset type" });
  await chooseSelect(trigger, "Stock");
  expect(trigger).toHaveTextContent("Stock");
});
