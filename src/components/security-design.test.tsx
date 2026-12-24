import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SecurityDesign } from "./security-design";

vi.mock("@/components/settings/sync-recovery", () => ({ SyncRecoveryExport: () => null }));

it("shows stored secret categories and opens key rotation", () => {
  render(<SecurityDesign syncReady encKeyInput="" setEncKeyInput={vi.fn()} encKeyConfirm=""
    setEncKeyConfirm={vi.fn()} encKeySaving={false} keyRotated={false}
    keyState={{ kind: "default", unreadable: false }} onReset={vi.fn()}
    secretInventory={{ exchanges: ["Binance"], brokers: [], assistant: "openrouter.ai" }} onRotate={vi.fn()} />);
  expect(screen.getByText("Binance")).toBeInTheDocument();
  expect(screen.getByText("Default key")).toBeInTheDocument();
  expect(screen.getByText(/Default key is shared by all Track3 installs/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Rotate encryption key/ }));
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  expect(screen.getByText(/Losing it makes encrypted data unrecoverable/)).toBeInTheDocument();
});

it("shows a custom-key badge and offers switching to a device key", () => {
  const onReset = vi.fn();
  render(<SecurityDesign syncReady encKeyInput="" setEncKeyInput={vi.fn()} encKeyConfirm=""
    setEncKeyConfirm={vi.fn()} encKeySaving={false} keyRotated={false}
    keyState={{ kind: "custom", unreadable: false }} onReset={onReset} onRotate={vi.fn()} />);
  expect(screen.getByText("Custom key")).toBeInTheDocument();
  expect(screen.queryByText(/Default key is shared by all Track3 installs/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Use a device key" }));
  expect(onReset).toHaveBeenCalledOnce();
});

it("shows a device key without the shared-key warning or a switch action", () => {
  render(<SecurityDesign syncReady encKeyInput="" setEncKeyInput={vi.fn()} encKeyConfirm=""
    setEncKeyConfirm={vi.fn()} encKeySaving={false} keyRotated={false}
    keyState={{ kind: "device", unreadable: false }} onReset={vi.fn()} onRotate={vi.fn()} />);
  expect(screen.getByText("Device key")).toBeInTheDocument();
  expect(screen.getByText(/Track3 created a random key for this device/)).toBeInTheDocument();
  expect(screen.queryByText(/Default key is shared by all Track3 installs/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use a device key" })).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("tells the user what to do when saved secrets cannot be decrypted", () => {
  render(<SecurityDesign syncReady encKeyInput="" setEncKeyInput={vi.fn()} encKeyConfirm=""
    setEncKeyConfirm={vi.fn()} encKeySaving={false} keyRotated={false}
    keyState={{ kind: "default", unreadable: true }} onReset={vi.fn()} onRotate={vi.fn()} />);
  expect(screen.getByRole("alert")).toHaveTextContent(/put the original \.ent-key file back/);
});

it("says a restart is needed when the startup key migration left a journal", () => {
  render(<SecurityDesign syncReady encKeyInput="" setEncKeyInput={vi.fn()} encKeyConfirm=""
    setEncKeyConfirm={vi.fn()} encKeySaving={false} keyRotated={false}
    keyState={{ kind: "device", unreadable: false, recoveryRequired: true }} onReset={vi.fn()} onRotate={vi.fn()} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Encryption key recovery is required. Restart Track3");
});

// Mirrors the page binding: saving goes true then false around every attempt, the banner flag is set only on success.
function RotationHarness({ rotated = false, rotate }: { rotated?: boolean; rotate: () => Promise<boolean> }) {
  const [saving, setSaving] = useState(false);
  const [keyRotated, setKeyRotated] = useState(rotated);
  return <SecurityDesign syncReady encKeyInput="" setEncKeyInput={vi.fn()} encKeyConfirm="" setEncKeyConfirm={vi.fn()}
    encKeySaving={saving} keyRotated={keyRotated} keyState={{ kind: "default", unreadable: false }} onReset={vi.fn()}
    onRotate={async () => {
      setSaving(true);
      const ok = await rotate();
      if (ok) setKeyRotated(true);
      setSaving(false);
      return ok;
    }} />;
}

function startRotation(rotated = false) {
  let finish!: (ok: boolean) => void;
  render(<RotationHarness rotated={rotated} rotate={() => new Promise<boolean>((resolve) => { finish = resolve; })} />);
  fireEvent.click(screen.getByRole("button", { name: /Rotate encryption key/ }));
  const action = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Rotate key" });
  fireEvent.click(action);
  return { action, finish: (ok: boolean) => act(async () => { finish(ok); }) };
}

it("disables the rotation action while saving and closes the dialog after success", async () => {
  const { action, finish } = startRotation();
  expect(action).toBeDisabled();
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  await finish(true);
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("keeps the rotation dialog open when the first rotation fails", async () => {
  const { action, finish } = startRotation();
  await finish(false);
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  expect(action).toBeEnabled();
});

it("keeps the rotation dialog open when a rotation fails after an earlier success", async () => {
  const { finish } = startRotation(true);
  await finish(false);
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
});
