import { recordOptionalSourceFailure } from "../../utils/source-failure";
import { Exchanger } from "./cex";
import CryptoJS from "crypto-js";
import { sendHttpRequest } from "../../utils/http";
import qs from "qs";
import { addToBalanceMap, mergeBalances } from "./balance-utils";

type WalletBalanceResp = {
  retCode: number;
  retMsg: string;
  result: {
    list: {
      coin: {
        coin: string;
        equity?: string;
        walletBalance: string;
        availableToWithdraw: string;
      }[];
    }[];
  };
};

type FundBalanceResp = {
  retCode: number;
  retMsg: string;
  result: {
    accountType: string;
    balance: { coin: string; walletBalance: string; transferBalance: string; bonus: string }[];
  };
};

type TickerResp = {
  retCode: number;
  retMsg: string;
  result: {
    list: {
      symbol: string;
      lastPrice: string;
    }[];
  };
};

type EarnPositionResp = {
  retCode: number;
  retMsg: string;
  result: {
    list: {
      coin: string;
      productId: string;
      amount: string;
      totalPnl?: string;
      claimableYield?: string;
      id?: string;
      status?: string;
      orderId?: string;
      estimateRedeemTime?: string;
      estimateStakeTime?: string;
      estimateInterestCalculationTime?: string;
      settlementTime?: string;
    }[];
  };
};

type AdvanceEarnPositionResp = {
  retCode: number;
  retMsg: string;
  result: {
    list: {
      investCoin: string;
      amount: string;
      orderId?: string;
      productId?: string;
      status?: string;
    }[];
  };
};

export class BybitExchange implements Exchanger {
  private readonly apiKey: string;
  private readonly secret: string;
  private readonly alias?: string;

  private readonly endpoint = "https://api.bybit.com";
  private readonly apiPrefix = "/v5";

  constructor(apiKey: string, secret: string, alias?: string) {
    this.apiKey = apiKey;
    this.secret = secret;
    this.alias = alias;
  }

  getExchangeName(): string {
    return "Bybit";
  }

  getIdentity(): string {
    return "bybit-" + this.apiKey;
  }

  getAlias(): string | undefined {
    return this.alias;
  }

  async fetchTotalBalance(): Promise<{ [k: string]: number }> {
    const [walletBalance, fundBalance, earnBalance, advanceEarnBalance] = await Promise.all([
      this.fetchWalletBalance(),
      this.fetchFundBalance().catch((e) => {
        recordOptionalSourceFailure(this, e, "Funding", true, true);
        return {};
      }),
      this.fetchEarnBalance().catch((e) => {
        console.error("Fetch Bybit earn balance failed:");
        recordOptionalSourceFailure(this, e, "Earn");
        return {};
      }),
      this.fetchAdvanceEarnBalance().catch((e) => {
        console.error("Fetch Bybit advance earn balance failed:");
        recordOptionalSourceFailure(this, e, "Advanced Earn");
        return {};
      }),
    ]);

    // Merge wallet, contract, earn and advance earn (dual asset) balances
    return mergeBalances([walletBalance, fundBalance, earnBalance, advanceEarnBalance]);
  }

  private async fetchFundBalance(): Promise<{ [k: string]: number }> {
    const resp = await this.fetch<FundBalanceResp>("GET", "/asset/transfer/query-account-coins-balance", {
      accountType: "FUND",
    });
    if (resp.retCode !== 0 || resp.result?.accountType !== "FUND" || !Array.isArray(resp.result.balance)) {
      throw new Error(`Bybit FUND API error: ${resp.retCode} ${resp.retMsg}`);
    }
    const balances: { [k: string]: number } = {};
    for (const coin of resp.result.balance) {
      const amount = Number(coin.walletBalance);
      if (!coin.coin?.trim() || !coin.walletBalance?.trim() || !Number.isFinite(amount)) {
        throw new Error("Invalid Bybit FUND balance");
      }
      addToBalanceMap(balances, coin.coin, amount);
    }
    return balances;
  }

  private async fetchWalletBalance(): Promise<{ [k: string]: number }> {
    // Bybit unified account includes spot, derivatives, and options
    const path = "/account/wallet-balance";
    const params = {
      accountType: "UNIFIED",
    };
    const resp = await this.fetch<WalletBalanceResp>("GET", path, params);

    if (resp.retCode !== 0) {
      throw new Error(`Bybit API error: ${resp.retMsg}`);
    }

    const balances: { [k: string]: number } = {};

    resp.result.list.forEach((account) => {
      account.coin.forEach((coin) => {
        addToBalanceMap(balances, coin.coin, parseFloat(coin.equity?.trim() ? coin.equity : coin.walletBalance) || 0);
      });
    });

    return balances;
  }

  private async fetchEarnBalance(): Promise<{ [k: string]: number }> {
    // Fetch both FlexibleSaving and OnChain positions
    const [flexibleResp, onchainResp] = await Promise.all([
      this.fetchEarnPosition("FlexibleSaving").catch((e) => {
        console.error("Fetch Bybit FlexibleSaving failed:");
        recordOptionalSourceFailure(this, e, "Flexible saving");
        return {
          retCode: 0,
          retMsg: "",
          result: { list: [] },
        } as EarnPositionResp;
      }),
      this.fetchEarnPosition("OnChain").catch((e) => {
        console.error("Fetch Bybit OnChain failed:");
        recordOptionalSourceFailure(this, e, "On-chain Earn");
        return {
          retCode: 0,
          retMsg: "",
          result: { list: [] },
        } as EarnPositionResp;
      }),
    ]);

    // Merge both results by coin
    const balances: { [k: string]: number } = {};

    flexibleResp.result.list.forEach((position) => {
      addToBalanceMap(balances, position.coin, parseFloat(position.amount) || 0);
    });

    onchainResp.result.list.forEach((position) => {
      addToBalanceMap(balances, position.coin, parseFloat(position.amount) || 0);
    });

    return balances;
  }

  private async fetchAdvanceEarnBalance(): Promise<{ [k: string]: number }> {
    const path = "/earn/advance/position";
    const params = {
      category: "DualAssets",
    };
    const resp = await this.fetch<AdvanceEarnPositionResp>("GET", path, params);

    if (resp.retCode !== 0) {
      throw new Error(`Bybit API error: ${resp.retMsg}`);
    }

    const balances: { [k: string]: number } = {};

    resp.result.list.forEach((position) => {
      addToBalanceMap(balances, position.investCoin, parseFloat(position.amount) || 0);
    });

    return balances;
  }

  private async fetchEarnPosition(
    category: "FlexibleSaving" | "OnChain",
  ): Promise<EarnPositionResp> {
    const path = "/earn/position";
    const params = {
      category,
    };
    const resp = await this.fetch<EarnPositionResp>("GET", path, params);

    if (resp.retCode !== 0) {
      throw new Error(`Bybit API error: ${resp.retMsg}`);
    }

    return resp;
  }

  async fetchCoinsPrice(): Promise<{ [k: string]: number }> {
    const path = "/market/tickers";
    const params = {
      category: "spot",
    };
    const resp = await this.fetch<TickerResp>("GET", path, params);

    if (resp.retCode !== 0) {
      throw new Error(`Bybit API error: ${resp.retMsg}`);
    }

    const suffix = "USDT";
    return Object.fromEntries(
      resp.result.list
        .filter((p) => p.symbol.endsWith(suffix))
        .map(
          (p) =>
            [
              p.symbol.replace(suffix, "").toUpperCase(),
              parseFloat(p.lastPrice),
            ] as const,
        )
        .filter(([, price]) => Number.isFinite(price) && price > 0),
    );
  }

  async verifyConfig(): Promise<boolean> {
    return this.fetchTotalBalance()
      .then(() => true)
      .catch((e) => {
        console.error("Bybit config verification failed:");
        return false;
      });
  }

  private async fetch<T>(
    method: "GET" | "POST",
    path: string,
    params?: Record<string, any>,
  ): Promise<T> {
    const timestamp = Date.now().toString();
    const recvWindow = "5000";
    const queryString = params
      ? qs.stringify(params, { sort: this.alphabeticalSort })
      : "";
    const requestPath = this.apiPrefix + path;

    const signature = this.generateSignature(
      timestamp,
      recvWindow,
      queryString,
      "",
    );

    const headers = {
      "Content-Type": "application/json",
      "X-BAPI-API-KEY": this.apiKey,
      "X-BAPI-TIMESTAMP": timestamp,
      "X-BAPI-RECV-WINDOW": recvWindow,
      "X-BAPI-SIGN": signature,
    };

    const url = `${this.endpoint}${requestPath}${queryString ? `?${queryString}` : ""}`;
    return sendHttpRequest<T>(method, url, 5000, headers);
  }

  private generateSignature(
    timestamp: string,
    recvWindow: string,
    queryString: string,
    requestBody: string,
  ): string {
    const message =
      timestamp + this.apiKey + recvWindow + queryString + requestBody;
    const hmac = CryptoJS.HmacSHA256(message, this.secret);
    return hmac.toString(CryptoJS.enc.Hex);
  }

  private alphabeticalSort(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
  }
}
