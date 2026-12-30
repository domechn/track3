import {
  Analyzer,
  GlobalConfig,
  OtherAttachment,
  TokenConfig,
  WalletCoin,
} from "../types";
import { validateCustomPrice } from "@/middlelayers/custom-price";
import { listAllCurrencyRates, listStoredCurrencyRates } from "@/middlelayers/configuration";
import { isFiatOther } from "@/middlelayers/others-fiat";
import { recordOptionalSourceFailure } from "../utils/source-failure";

// Static map from chain analyzer type to the `chain` value the matching
// analyzer emits. Used only as informational metadata on the merged entry.
const WALLET_TYPE_TO_CHAIN: { [k: string]: string } = {
  btc: "bitcoin",
  erc20: "ethereum",
  sol: "sol",
  doge: "dogecoin",
  trc20: "tron",
  ton: "ton",
  sui: "sui",
};

export class OthersAnalyzer implements Analyzer {
  private readonly config: Pick<TokenConfig, "others">;
  private readonly fullConfig: GlobalConfig;

  public static wallet = "others";

  constructor(config: GlobalConfig) {
    this.fullConfig = config;
    this.config = { others: config.others };
  }

  getAnalyzeName(): string {
    return "Others Analyzer";
  }

  async preLoad(): Promise<void> {}

  async postLoad(): Promise<void> {}

  async verifyConfigs(): Promise<boolean> {
    return true;
  }

  // Resolve an attachment to the wallet identity the matching analyzer uses.
  // Returns null when the target CEX or wallet is no longer configured.
  private resolveAttachTo(
    attachTo: OtherAttachment,
  ): { wallet: string; chain: string } | null {
    if (attachTo.kind === "cex") {
      const ex = (this.fullConfig.exchanges ?? []).find(
        (e) =>
          e.name === attachTo.type &&
          e.initParams.apiKey === attachTo.identity,
      );
      if (!ex) {
        return null;
      }
      // Match CexAnalyzer / CEX Exchanger.getIdentity() format: `<type>-<apiKey>`.
      return {
        wallet: `${attachTo.type}-${attachTo.identity}`,
        chain: "unknown",
      };
    }

    // attachTo.kind === "wallet"
    const chain = this.fullConfig[attachTo.type as keyof GlobalConfig] as
      | { addresses?: Array<string | { address: string }> }
      | undefined;
    if (!chain || !chain.addresses) {
      return null;
    }
    const found = (chain.addresses ?? []).some((a) => {
      if (typeof a === "string") {
        return a === attachTo.identity;
      }
      return a.address === attachTo.identity;
    });
    if (!found) {
      return null;
    }
    // Chain analyzers use the address itself as the `wallet` identity.
    return {
      wallet: attachTo.identity,
      chain: WALLET_TYPE_TO_CHAIN[attachTo.type] ?? "unknown",
    };
  }

  // USD per unit for each fiat code, from fresh rates, else the last stored rate (with a
  // source warning). A code with no rate at all has no price here.
  private async fiatPrices(codes: string[]): Promise<Map<string, number>> {
    const prices = new Map<string, number>();
    if (!codes.length) return prices;
    const usable = (rates: { currency: string; rate: number }[]) => new Map(rates
      .filter((rate) => Number.isFinite(rate.rate) && rate.rate > 0)
      .map((rate) => [rate.currency.toUpperCase(), 1 / rate.rate]));
    let failure: unknown;
    const fresh = await listAllCurrencyRates().then(usable, (error: unknown) => {
      failure = error;
      return new Map<string, number>();
    });
    const missing = codes.filter((code) => code !== "USD" && !fresh.has(code));
    const stored = missing.length
      ? await listStoredCurrencyRates().then(usable, () => new Map<string, number>())
      : new Map<string, number>();
    for (const code of codes) {
      const price = code === "USD" ? 1 : fresh.get(code) ?? stored.get(code);
      if (price !== undefined) prices.set(code, price);
    }
    if (missing.length) {
      const error = failure ?? new Error("Fiat rate unavailable");
      recordOptionalSourceFailure(this, error, "Fiat rate");
      if (codes.some((code) => !prices.has(code))) recordOptionalSourceFailure(this, error, "Fiat rate missing");
    }
    return prices;
  }

  async loadPortfolio(): Promise<WalletCoin[]> {
    const others = this.config.others ?? [];
    const customSymbols = others.map((item) => item.symbol);
    const fiatPrices = await this.fiatPrices(Array.from(new Set(
      others.filter(isFiatOther).map((o) => o.symbol.trim().toUpperCase()))));
    return others
      .flatMap((o): WalletCoin[] => {
        const attached = o.attachTo
          ? this.resolveAttachTo(o.attachTo)
          : null;
        const location = {
          wallet: attached?.wallet ?? OthersAnalyzer.wallet,
          chain: attached?.chain ?? "unknown",
        };
        if (isFiatOther(o)) {
          const symbol = o.symbol.trim().toUpperCase();
          const value = fiatPrices.get(symbol);
          // Never value fiat at zero. Without any rate the holding goes out unpriced: the
          // refresh then keeps the latest snapshot price for it (a missing quote, so no
          // transaction), and without one it is left out of the snapshot.
          return [{
            symbol, assetType: "fiat", amount: +o.amount, ...location,
            ...(value === undefined ? {} : { price: { base: "usd" as const, value } }),
          }];
        }
        return [{
          symbol: o.symbol,
          assetType: "crypto" as const,
          amount: +o.amount,
          ...location,
          ...(o.attachTo || !o.price || !validateCustomPrice(o.price, customSymbols, o.symbol)
            ? {} : { customPrice: o.price }),
        }];
      });
  }

  // Expose attached wallet identities so the data-source fallback can
  // treat failed CEX/wallet analyzers the same as if these entries were
  // loaded from the matching analyzer.
  getWalletIdentities(): string[] {
    return Array.from(
      new Set(
        (this.config.others ?? [])
          .map((o) => (o.attachTo ? this.resolveAttachTo(o.attachTo) : null))
          .filter((a): a is NonNullable<typeof a> => a !== null)
          .map((a) => a.wallet),
      ),
    );
  }
}
