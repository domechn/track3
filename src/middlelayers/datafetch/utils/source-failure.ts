import type { PartialSourceFailure, SourceErrorCategory } from "../../portfolio-baseline";
import { PRO_API_ENDPOINT } from "../../configuration";
import { HttpRequestError } from "./http";

const safeMessages: Record<SourceErrorCategory, string> = {
  auth: "Authentication or invalid key",
  service: "Pro service error",
  network: "Network or timeout",
  rateLimit: "Rate limit",
  quota: "Monthly refresh limit reached",
  unsupported: "Unsupported source",
  other: "Source provider failed",
};

export class SanitizedSourceError extends Error {
  readonly category: SourceErrorCategory;
  readonly detail?: string;

  constructor(cause: unknown) {
    const category = classifySourceError(cause);
    super(safeMessages[category]);
    this.category = category;
    const detail = serviceSourceDetail(cause);
    if (detail) this.detail = detail;
  }
}

export class SourceStatusError extends Error {
  constructor(
    readonly category: SourceErrorCategory,
    readonly detail: string,
  ) {
    super(safeMessages[category]);
  }
}

export function serviceSourceDetail(error: unknown): string | undefined {
  if (error instanceof SourceStatusError) return error.detail;
  if (error instanceof SanitizedSourceError) return error.detail;
  if (!(error instanceof HttpRequestError) || classifySourceError(error) !== "service") return;
  return error.serverMessage === "ERC20 balance provider is not configured" ||
    error.serverMessage === "Upstream provider error"
    ? error.serverMessage : undefined;
}

export function classifySourceError(error: unknown): SourceErrorCategory {
  if (error instanceof SourceStatusError) return error.category;
  if (error instanceof SanitizedSourceError) return error.category;
  const status = (error as { status?: number })?.status;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 429 && message.includes("USAGE_LIMIT_EXCEEDED")) return "quota";
  if (status === 429) return "rateLimit";
  if (status === 401 || status === 403) return "auth";
  if (status === 408 || status === 504) return "network";
  if (status && status >= 500) {
    if (error instanceof HttpRequestError &&
      (error.endpoint === PRO_API_ENDPOINT || error.endpoint?.startsWith(`${PRO_API_ENDPOINT}/`)) &&
      !error.serverMessage?.startsWith("UPSTREAM_TIMEOUT")) return "service";
    return "network";
  }
  const detail = message.replace(/https?:\/\/[^\s)]+/gi, "");
  if (/rate.?limit|too many requests/i.test(detail)) return "rateLimit";
  if (/unauthoriz|forbidden|invalid.?key|invalid.?token|signature|credential|passphrase|password/i.test(detail)) return "auth";
  if (/unsupported|unknown exchange|unknown broker|not implemented/i.test(message)) return "unsupported";
  if (/request failed|request timed out|timeout|timed out|network|connect|offline|unavailable|fetch failed/i.test(detail)) return "network";
  return "other";
}

// Optional provider calls may return partial holdings. Keep their most
// actionable error until the owning source finishes.
const failures = new WeakMap<object, { error: unknown; priority: number }>();
const optionalFailures = new WeakMap<object, PartialSourceFailure>();
export const partialEndpointKeys: Record<string, string> = {
  Earn: "earn", "Fixed-term Earn": "fixedTermEarn", Staking: "staking",
  "Dual investment": "dualInvestment", Portfolio: "portfolio", Margin: "margin",
  "Wallet total": "walletTotal", Futures: "futures", "Cross margin": "crossMargin",
  "Isolated margin": "isolatedMargin", "USDT isolated swap": "usdtIsolatedSwap",
  "USDT cross swap": "usdtCrossSwap", "Coin swap": "coinSwap",
  "Coin delivery": "coinDelivery",
  "Flexible saving": "flexibleSaving", "On-chain Earn": "onChainEarn",
  "Advanced Earn": "advancedEarn", Savings: "savings", Funding: "funding",
  "ETH staking": "ethStaking", "DeFi staking": "defiStaking", Lending: "lending",
  "Solana Earn": "solanaEarn", "SUI DeFi": "suiDefi",
  "Portfolio INTX": "portfolioIntx", "Some assets": "assets",
  "USD-M Futures": "usdMFutures", "USD-M isolated positions": "usdMIsolatedPositions",
  "COIN-M Futures": "coinMFutures",
  Spot: "spot", "USDT-FUTURES": "usdtFutures", "COIN-FUTURES": "coinFutures",
  "USDC-FUTURES": "usdcFutures",
  "IBKR cash": "ibkrCash",
  "IBKR cash rate": "ibkrCashRate",
  "Fiat rate": "fiatRate",
  "Fiat rate missing": "fiatRateMissing",
};

export function safePartialEndpoint(label: string): string | undefined {
  if (label.length <= 240 && /^IBKR positions: [A-Z]{1,16} x[1-9]\d{0,4}(?:, [A-Z]{1,16} x[1-9]\d{0,4})*$/.test(label)) return label;
  if (/^Portfolio [A-Z_]+$/.test(label)) return label === "Portfolio DEFAULT" ? undefined : label;
  return Object.keys(partialEndpointKeys).find((name) => name.toLowerCase() === label.toLowerCase());
}

export function partialEndpointText(name: string, t: (key: string) => string): string {
  if (name.startsWith("IBKR positions: ")) {
    const categories = name.slice("IBKR positions: ".length);
    const count = categories.split(", ").reduce((sum, entry) => sum + Number(entry.split(" x")[1]), 0);
    return t("refresh.endpoint.ibkrUnvaluedPositions")
      .replace("{count}", String(count)).replace("{categories}", categories);
  }
  return t(`refresh.endpoint.${partialEndpointKeys[name] ?? "other"}`);
}
const priority: Record<SourceErrorCategory, number> = {
  quota: 5,
  rateLimit: 4,
  auth: 3,
  service: 2.5,
  network: 2,
  unsupported: 1,
  other: 0,
};

export function recordSourceFailure(source: object, error: unknown): void {
  const nextPriority = priority[classifySourceError(error)];
  if (!failures.has(source) || nextPriority > failures.get(source)!.priority) {
    failures.set(source, {
      error: new SanitizedSourceError(error ?? new Error("Source provider failed")),
      priority: nextPriority,
    });
  }
}

export function recordOptionalSourceFailure(
  source: object, error: unknown, label: string, includeAuth = false, reportUnavailable = false,
): void {
  const endpoint = safePartialEndpoint(label) ?? "Some assets";
  const status = (error as { status?: number })?.status;
  const reportAuth = includeAuth && (status === 401 || status === 403);
  if ((status === 401 || status === 403) && !reportAuth) return;
  const message = error instanceof Error ? error.message : String(error);
  const detail = message.replace(/https?:\/\/[^\s)]+/gi, "");
  if (!reportAuth && !reportUnavailable &&
    /\b(?:code\s*700011|not (?:enabled|opened|activated|allowed|supported)|permission denied|no (?:margin|futures|earn|portfolio) account)\b/i.test(detail)) return;
  const category = reportUnavailable && /permission denied/i.test(detail) ? "auth" : classifySourceError(error);
  const current = optionalFailures.get(source);
  if (!current) {
    optionalFailures.set(source, { category, endpoints: [endpoint] });
  } else {
    if (priority[category] > priority[current.category]) current.category = category;
    if (!current.endpoints.includes(endpoint)) current.endpoints.push(endpoint);
  }
}

export function takeOptionalSourceFailures(source: object): PartialSourceFailure | undefined {
  const partial = optionalFailures.get(source);
  optionalFailures.delete(source);
  return partial;
}

export function transferOptionalSourceFailures(from: object, to: object): boolean {
  const partial = takeOptionalSourceFailures(from);
  if (!partial) return false;
  const current = optionalFailures.get(to);
  if (!current) optionalFailures.set(to, partial);
  else {
    if (priority[partial.category] > priority[current.category]) current.category = partial.category;
    for (const endpoint of partial.endpoints) {
      if (!current.endpoints.includes(endpoint)) current.endpoints.push(endpoint);
    }
  }
  return true;
}

export function takeSourceFailure(source: object): Error | undefined {
  const error = failures.get(source)?.error;
  failures.delete(source);
  return error === undefined ? undefined : new SanitizedSourceError(error);
}
