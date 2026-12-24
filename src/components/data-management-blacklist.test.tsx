import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DataManagement from "@/components/data-management";
import { Toast, ToastProvider, ToastViewport } from "@/components/ui/toast";
import {
  I18nProvider,
  localeLocalStorageKey,
} from "@/i18n";
import {
  resetEncryptionWriteGateForTests,
  runWithEncryptionWriteGate,
} from "@/middlelayers/encryption-write-gate";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  addToBlacklist: vi.fn(),
  checkIfDuplicatedHistoricalData: vi.fn(),
  cleanAutoBackupDirectory: vi.fn(),
  exportHistoricalData: vi.fn(),
  getAutoBackupDirectory: vi.fn(),
  getBlacklistCoins: vi.fn(),
  getLastAutoBackupAt: vi.fn(),
  getLastAutoImportAt: vi.fn(),
  importHistoricalData: vi.fn(),
  invoke: vi.fn(),
  readHistoricalDataFromFile: vi.fn(),
  listBackupClients: vi.fn(),
  readBackupClient: vi.fn(),
  previewImport: vi.fn(),
  importSelected: vi.fn(),
  queryBackupSummary: vi.fn(),
  removeFromBlacklist: vi.fn(),
  saveAutoBackupDirectory: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock("@/middlelayers/data", () => ({
  checkIfDuplicatedHistoricalData: mocks.checkIfDuplicatedHistoricalData,
  exportHistoricalData: mocks.exportHistoricalData,
  importHistoricalData: mocks.importHistoricalData,
  readHistoricalDataFromFile: mocks.readHistoricalDataFromFile,
  previewImport: mocks.previewImport,
  importSelected: mocks.importSelected,
}));

vi.mock("@/middlelayers/backup-folder", () => ({
  listBackupClients: mocks.listBackupClients,
  readBackupClient: mocks.readBackupClient,
}));

vi.mock("@/middlelayers/backup-summary", () => ({
  queryBackupSummary: mocks.queryBackupSummary,
}));

vi.mock("@/middlelayers/configuration", () => ({
  addToBlacklist: mocks.addToBlacklist,
  cleanAutoBackupDirectory: mocks.cleanAutoBackupDirectory,
  getAutoBackupDirectory: mocks.getAutoBackupDirectory,
  getBlacklistCoins: mocks.getBlacklistCoins,
  getLastAutoImportAt: mocks.getLastAutoImportAt,
  getLastAutoBackupAt: mocks.getLastAutoBackupAt,
  removeFromBlacklist: mocks.removeFromBlacklist,
  saveAutoBackupDirectory: mocks.saveAutoBackupDirectory,
}));

beforeEach(() => {
  resetEncryptionWriteGateForTests();
  vi.clearAllMocks();
  localStorage.removeItem(localeLocalStorageKey);
  mocks.getAutoBackupDirectory.mockResolvedValue(undefined);
  mocks.listBackupClients.mockResolvedValue([]);
  mocks.readBackupClient.mockResolvedValue({ client: "own-device", clientVersion: "0.9.4", exportAt: "2024-03-01T00:00:00Z", historicalData: [{ createdAt: "2024-02-01T00:00:00Z", total: 42, assets: [{ uuid: "snapshot-one" }], transactions: [] }], md5V2: "" });
  mocks.previewImport.mockResolvedValue({ rows: [{ uuid: "snapshot-one", createdAt: "2024-02-01T00:00:00Z", total: 42, assetCount: 1, status: "new", choice: "import", transactionIdCollisions: 0 }] });
  mocks.importSelected.mockResolvedValue({ imported: 1, replaced: 0, skipped: 0, failures: [] });
  mocks.getLastAutoBackupAt.mockResolvedValue(
    new Date("2024-04-16T00:00:00.000Z"),
  );
  mocks.getLastAutoImportAt.mockResolvedValue(
    new Date("2024-04-15T00:00:00.000Z"),
  );
  mocks.getBlacklistCoins.mockResolvedValue(["BTC"]);
  mocks.queryBackupSummary.mockResolvedValue({ snapshots: 12, assets: 3, transactions: 9 });
  mocks.invoke.mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(Promise.resolve(true) as unknown as boolean);
  mocks.removeFromBlacklist.mockResolvedValue(undefined);
  mocks.addToBlacklist.mockResolvedValue(undefined);
  mocks.cleanAutoBackupDirectory.mockResolvedValue(undefined);
  mocks.saveAutoBackupDirectory.mockResolvedValue(undefined);
});

function confirmKeyRotation() {
  const dialog = screen.getByRole("alertdialog", { name: "Update Encryption Key" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Update Encryption Key" }));
}

describe("Data Management", () => {
  it("handles a rejected backup directory load without an unhandled rejection", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getAutoBackupDirectory.mockRejectedValueOnce(new Error("offline"));
    try {
      render(<DataManagement />);
      await waitFor(() => expect(warning).toHaveBeenCalledWith("backup directory load failed"));
    } finally {
      warning.mockRestore();
    }
  });
  it("shows the shared default key warning and status in Settings Data", async () => {
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "encryption_key_kind" ? { kind: "default", unreadable: false } : undefined);
    render(<DataManagement />);
    expect(await screen.findByText("Default key")).toBeInTheDocument();
    expect(screen.getByText(/Default key is shared by all Track3 installs/)).toBeInTheDocument();
  });

  it("confirms replacing a custom key with a device key and shows the device status afterward", async () => {
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "encryption_key_kind" ? { kind: "custom", unreadable: false } : undefined);
    render(<DataManagement />);
    expect(await screen.findByText("Custom key")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use a device key" }));
    expect(screen.getByRole("alertdialog", { name: "Use a device key" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.invoke).not.toHaveBeenCalledWith("reset_encryption_key");
    fireEvent.click(screen.getByRole("button", { name: "Use a device key" }));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "Use a device key" }))
      .getByRole("button", { name: "Use a device key" }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("reset_encryption_key"));
    expect(await screen.findByText("Device key")).toBeInTheDocument();
    expect(screen.queryByText("Default key")).not.toBeInTheDocument();
    expect(screen.queryByText(/Default key is shared by all Track3 installs/)).not.toBeInTheDocument();
  });

  it("shows a device key and the lost-key notice from the backend state", async () => {
    mocks.invoke.mockImplementation(async (command: string) =>
      command === "encryption_key_kind" ? { kind: "device", unreadable: true } : undefined);
    render(<DataManagement />);
    expect(await screen.findByText("Device key")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be decrypted with this device's key/);
    expect(screen.queryByRole("button", { name: "Use a device key" })).not.toBeInTheDocument();
  });

  it("does not rotate a key when the asynchronous storage warning is cancelled", async () => {
    render(<DataManagement />);
    fireEvent.change(screen.getByPlaceholderText("New encryption key (min 8 chars)"), {
      target: { value: "new-key-123" },
    });
    fireEvent.change(screen.getByPlaceholderText("Confirm new encryption key"), {
      target: { value: "new-key-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update Encryption Key" }));
    expect(screen.getByRole("alertdialog", { name: "Update Encryption Key" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.invoke).not.toHaveBeenCalledWith("rotate_encryption_key", expect.anything());
  });

  it("shows an empty restore list for a configured folder without backup copies", async () => {
    mocks.getAutoBackupDirectory.mockResolvedValue("/cloud");
    render(<DataManagement />);
    expect(await screen.findByText("No backup copies found in this folder.")).toBeInTheDocument();
  });

  it("reviews its own device copy through the per-snapshot merge preview", async () => {
    mocks.getAutoBackupDirectory.mockResolvedValue("/cloud");
    mocks.listBackupClients.mockResolvedValue([{ client: "own-device", exportAt: "2024-03-01T00:00:00Z", months: 1, snapshots: 1 }]);
    render(<DataManagement />);
    fireEvent.click(await screen.findByRole("button", { name: "Review backup from own-device" }));
    expect(await screen.findByText("2024-02: 1 snapshot")).toBeInTheDocument();
    expect(screen.getByText("New: 1 · Same: 0 · Different: 0")).toBeInTheDocument();
    expect(screen.getByText("Snapshot dates: Feb 1, 2024 – Feb 1, 2024")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply selected choices" }));
    await waitFor(() => expect(mocks.importSelected).toHaveBeenCalledWith(expect.objectContaining({ client: "own-device" }), { "snapshot-one": "import" }));
    expect(mocks.importHistoricalData).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith({ description: "Import data successfully", tone: "success" });
  });
  it("reports a completed export with a success tone", async () => {
    mocks.exportHistoricalData.mockResolvedValue(true);
    render(<DataManagement />);
    fireEvent.click(screen.getByRole("button", { name: /^Export$/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      description: "Export data successfully", tone: "success",
    }));
  });
  it("reports an export failure without displaying sensitive error details", async () => {
    mocks.exportHistoricalData.mockRejectedValue(new Error("secret export failure"));
    render(<DataManagement />);
    fireEvent.click(screen.getByRole("button", { name: /^Export$/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      description: "Could not export data. Please try again.", variant: "destructive",
    }));
  });
  it("uses an in-app passphrase for a checked configuration export and stops on Cancel", async () => {
    mocks.exportHistoricalData.mockResolvedValue(true);
    render(<DataManagement />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Include configuration" }));
    fireEvent.click(screen.getByRole("button", { name: /^Export$/ }));
    const dialog = await screen.findByRole("dialog");
    expect(mocks.exportHistoricalData).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mocks.exportHistoricalData).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Export$/ }));
    fireEvent.change(within(await screen.findByRole("dialog")).getByLabelText("Passphrase"), {
      target: { value: "export passphrase" },
    });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.exportHistoricalData).toHaveBeenCalledWith(true, "export passphrase"));
  });
  it("asks for an import passphrase inside the app", async () => {
    const data = { configuration: "!ent:v3:encrypted", historicalData: [] };
    mocks.readHistoricalDataFromFile.mockResolvedValue(data);
    mocks.checkIfDuplicatedHistoricalData.mockResolvedValue(false);
    mocks.importHistoricalData.mockImplementation(async (_mode, _data, request) =>
      (await request("import")) === "import passphrase");
    render(<DataManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Passphrase"), {
      target: { value: "import passphrase" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      description: "Import data successfully", tone: "success",
    }));
  });
  it("shows local history counts and names the two export categories", async () => {
    render(<DataManagement />);
    const summary = await screen.findByRole("region", { name: "On this device" });
    expect(within(summary).getByText("12")).toBeInTheDocument();
    expect(within(summary).getByText("3")).toBeInTheDocument();
    expect(within(summary).getByText("9")).toBeInTheDocument();
    expect(screen.getByText("Portfolio history")).toBeInTheDocument();
    expect(screen.getByText("Configuration")).toBeInTheDocument();
  });
  it("keeps the blacklist setting limited to existing removal actions", async () => {
    render(<DataManagement />);
    await screen.findByText("BTC");
    expect(screen.queryByRole("textbox", { name: "Token symbol" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hide token" })).not.toBeInTheDocument();
  });

  it("loads blacklisted tokens and removes one from the list", async () => {
    render(<DataManagement />);

    expect(await screen.findByText("BTC")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /remove btc from blacklist/i }),
    );
    expect(mocks.removeFromBlacklist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("BTC")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /remove btc from blacklist/i }));
    fireEvent.click(screen.getByRole("button", { name: /^remove$/i }));

    await waitFor(() => {
      expect(mocks.removeFromBlacklist).toHaveBeenCalledWith("BTC");
    });
    expect(screen.queryByText("BTC")).not.toBeInTheDocument();
    expect(screen.getByText("No blacklisted tokens")).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Removed BTC from the blacklist",
      description: "It will show up again after the next refresh.",
      duration: 5000,
    }));
    const toastView = render(<ToastProvider><Toast defaultOpen duration={Infinity}>
      {mocks.toast.mock.lastCall?.[0].action}
    </Toast><ToastViewport /></ToastProvider>);
    fireEvent.click(toastView.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mocks.addToBlacklist).toHaveBeenCalledWith("BTC"));
    expect(screen.getByText("BTC")).toBeInTheDocument();
  });

  it("restores a blacklist chip when removal fails", async () => {
    mocks.removeFromBlacklist.mockRejectedValueOnce(new Error("disk failed"));
    render(<DataManagement />);
    await screen.findByText("BTC");
    fireEvent.click(screen.getByRole("button", { name: /remove btc from blacklist/i }));
    fireEvent.click(screen.getByRole("button", { name: /^remove$/i }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      description: "disk failed",
      variant: "destructive",
    }));
    expect(screen.getByText("BTC")).toBeInTheDocument();
  });

  it("shows an undone blacklist entry in the order saved by addToBlacklist", async () => {
    mocks.getBlacklistCoins.mockResolvedValue(["BTC", "ETH", "SOL"]);
    render(<DataManagement />);
    await screen.findByText("BTC");
    fireEvent.click(screen.getByRole("button", { name: /remove btc from blacklist/i }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(mocks.removeFromBlacklist).toHaveBeenCalledOnce());
    const undoAction = mocks.toast.mock.lastCall?.[0].action;
    const toastView = render(<ToastProvider><Toast defaultOpen duration={Infinity}>{undoAction}</Toast><ToastViewport /></ToastProvider>);
    fireEvent.click(toastView.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mocks.addToBlacklist).toHaveBeenCalledWith("BTC"));
    expect(screen.getAllByRole("button", { name: /remove .* from blacklist/i }).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Remove ETH from blacklist", "Remove SOL from blacklist", "Remove BTC from blacklist",
    ]);
  });

  it("keeps blacklist order when removing the first entry fails", async () => {
    mocks.getBlacklistCoins.mockResolvedValue(["BTC", "ETH", "SOL"]);
    mocks.removeFromBlacklist.mockRejectedValueOnce(new Error("storage failed"));
    render(<DataManagement />);
    await screen.findByText("BTC");
    fireEvent.click(screen.getByRole("button", { name: /remove btc from blacklist/i }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({
      description: "storage failed", variant: "destructive",
    }));
    expect(screen.getAllByRole("button", { name: /remove .* from blacklist/i }).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Remove BTC from blacklist", "Remove ETH from blacklist", "Remove SOL from blacklist",
    ]);
  });

  it("confirms clearing the backup folder and can undo it", async () => {
    mocks.getAutoBackupDirectory.mockResolvedValue("/backups");
    render(<DataManagement />);
    await screen.findByText("/backups");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(mocks.cleanAutoBackupDirectory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("/backups")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(mocks.cleanAutoBackupDirectory).toHaveBeenCalledOnce());
    expect(screen.queryByText("/backups")).not.toBeInTheDocument();
    const toastView = render(<ToastProvider><Toast defaultOpen duration={Infinity}>
      {mocks.toast.mock.lastCall?.[0].action}
    </Toast><ToastViewport /></ToastProvider>);
    fireEvent.click(toastView.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mocks.saveAutoBackupDirectory).toHaveBeenCalledWith("/backups"));
    expect(screen.getByText("/backups")).toBeInTheDocument();
  });

  it.each([
    ["empty keys", "", ""],
    ["mismatched keys", "new-key-123", "different-key"],
    ["a short key", "short", "short"],
  ])("does not invoke rotation for %s", async (_label, key, confirmation) => {
    render(<DataManagement />);

    fireEvent.change(
      screen.getByPlaceholderText("New encryption key (min 8 chars)"),
      { target: { value: key } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Confirm new encryption key"),
      { target: { value: confirmation } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Update Encryption Key" }),
    );

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "destructive" }),
      );
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("rotate_encryption_key", expect.anything());
  });

  it.each([" leading-key", "trailing-key "])(
    "rejects surrounding whitespace in %j",
    async (key) => {
      render(<DataManagement />);

      fireEvent.change(
        screen.getByPlaceholderText("New encryption key (min 8 chars)"),
        { target: { value: key } },
      );
      fireEvent.change(
        screen.getByPlaceholderText("Confirm new encryption key"),
        { target: { value: key } },
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Update Encryption Key" }),
      );

      await waitFor(() => {
        expect(mocks.toast).toHaveBeenCalledWith({
          description:
            "Encryption key must not have leading or trailing whitespace",
          variant: "destructive",
        });
      });
      expect(mocks.invoke).not.toHaveBeenCalledWith("rotate_encryption_key", expect.anything());
    },
  );

  it("uses translated copy for surrounding-whitespace validation", async () => {
    localStorage.setItem(localeLocalStorageKey, "zh");
    render(
      <I18nProvider>
        <DataManagement />
      </I18nProvider>,
    );

    expect(screen.getByText("加密密钥")).toBeInTheDocument();
    expect(
      screen.getByText(
        "更改用于在应用层加密敏感配置值和聊天消息正文的密钥。保存时，现有加密数据会使用新密钥重新加密。资产与交易仍以未经过应用层加密的形式存储在本地 SQLite 数据库中。",
      ),
    ).toBeInTheDocument();
    fireEvent.change(
      screen.getByPlaceholderText("新加密密钥（至少 8 个字符）"),
      { target: { value: " leading-key" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("确认新加密密钥"),
      { target: { value: " leading-key" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "更新加密密钥" }),
    );

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith({
        description: "加密密钥首尾不能包含空格",
        variant: "destructive",
      });
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("rotate_encryption_key", expect.anything());
  });

  it("invokes the atomic rotation command and clears fields on success", async () => {
    render(<DataManagement />);
    const keyInput = screen.getByPlaceholderText(
      "New encryption key (min 8 chars)",
    );
    const confirmationInput = screen.getByPlaceholderText(
      "Confirm new encryption key",
    );

    fireEvent.change(keyInput, { target: { value: "new-key-123" } });
    fireEvent.change(confirmationInput, {
      target: { value: "new-key-123" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Update Encryption Key" }),
    );
    confirmKeyRotation();

    await waitFor(() => {
      expect(mocks.invoke.mock.calls.filter(([command]) => command === "rotate_encryption_key")).toHaveLength(1);
      expect(mocks.invoke).toHaveBeenCalledWith("rotate_encryption_key", {
        newKey: "new-key-123",
      });
      expect(keyInput).toHaveValue("");
      expect(confirmationInput).toHaveValue("");
    });
    expect(await screen.findByText("Custom key")).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith({
      description:
        "Encryption key updated. Sensitive configuration and chat message content were re-encrypted; assets and transactions remain unchanged.",
      tone: "success",
    });
  });

  it("waits for sensitive writes and blocks late writers until rotation returns", async () => {
    let releaseActiveWrite: (() => void) | undefined;
    const activeWriteBlocked = new Promise<void>((resolve) => {
      releaseActiveWrite = resolve;
    });
    const activeWrite = runWithEncryptionWriteGate(() => activeWriteBlocked);
    let releaseRotation: (() => void) | undefined;
    mocks.invoke.mockImplementation((command: string) => command === "rotate_encryption_key"
      ? new Promise<void>((resolve) => { releaseRotation = resolve; })
      : Promise.resolve(undefined));

    render(<DataManagement />);
    fireEvent.change(
      screen.getByPlaceholderText("New encryption key (min 8 chars)"),
      { target: { value: "new-key-123" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Confirm new encryption key"),
      { target: { value: "new-key-123" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Update Encryption Key" }),
    );
    confirmKeyRotation();

    const lateWriter = vi.fn();
    const lateWrite = runWithEncryptionWriteGate(async () => {
      lateWriter();
    });
    await Promise.resolve();
    expect(mocks.invoke).not.toHaveBeenCalledWith("rotate_encryption_key", expect.anything());
    expect(lateWriter).not.toHaveBeenCalled();

    releaseActiveWrite?.();
    await activeWrite;
    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("rotate_encryption_key", {
        newKey: "new-key-123",
      });
    });
    expect(lateWriter).not.toHaveBeenCalled();

    releaseRotation?.();
    await lateWrite;
    expect(lateWriter).toHaveBeenCalledOnce();
  });

  it("retains fields and shows a destructive toast when rotation fails", async () => {
    mocks.invoke.mockImplementation((command: string) => command === "rotate_encryption_key"
      ? Promise.reject(new Error("rotation failed")) : Promise.resolve(undefined));
    render(<DataManagement />);
    const keyInput = screen.getByPlaceholderText(
      "New encryption key (min 8 chars)",
    );
    const confirmationInput = screen.getByPlaceholderText(
      "Confirm new encryption key",
    );

    fireEvent.change(keyInput, { target: { value: "new-key-123" } });
    fireEvent.change(confirmationInput, {
      target: { value: "new-key-123" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Update Encryption Key" }),
    );
    confirmKeyRotation();

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith({
        description: "Error: rotation failed",
        variant: "destructive",
      });
    });
    expect(keyInput).toHaveValue("new-key-123");
    expect(confirmationInput).toHaveValue("new-key-123");
  });

  it("requires restart when rotation recovery cannot roll back", async () => {
    mocks.invoke.mockImplementation((command: string) => command === "rotate_encryption_key" ? Promise.reject({
      code: "recovery_required",
      message: "backend recovery message",
    }) : Promise.resolve(undefined));
    render(<DataManagement />);

    fireEvent.change(
      screen.getByPlaceholderText("New encryption key (min 8 chars)"),
      { target: { value: "new-key-123" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Confirm new encryption key"),
      { target: { value: "new-key-123" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Update Encryption Key" }),
    );
    confirmKeyRotation();

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith({
        description:
          "Encryption key recovery is required. Restart Track3 before making further changes.",
        variant: "destructive",
      });
    });
  });

  it("disables repeat submission while rotation is saving", async () => {
    let resolveRotation: (() => void) | undefined;
    mocks.invoke.mockImplementation((command: string) => command === "rotate_encryption_key"
      ? new Promise<void>((resolve) => { resolveRotation = resolve; })
      : Promise.resolve(undefined));
    render(<DataManagement />);

    fireEvent.change(
      screen.getByPlaceholderText("New encryption key (min 8 chars)"),
      { target: { value: "new-key-123" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Confirm new encryption key"),
      { target: { value: "new-key-123" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Update Encryption Key" }),
    );
    confirmKeyRotation();

    const savingButton = within(screen.getByRole("alertdialog", { name: "Update Encryption Key" }))
      .getByRole("button", { name: "Update Encryption Key" });
    await waitFor(() => expect(savingButton).toBeDisabled());
    fireEvent.click(savingButton);
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "rotate_encryption_key")).toHaveLength(1);

    resolveRotation?.();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Update Encryption Key" }),
      ).toBeEnabled();
    });
  });
});
