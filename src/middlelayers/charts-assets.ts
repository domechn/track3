import { isHiddenAsset } from "./hidden-symbols";
import { generateRandomColors } from "../utils/color";
import {
  Asset,
  AssetModel,
  AssetReference,
  LatestAssetsPercentageData,
  MaxTotalValueData,
  TDateRange,
  TotalValueData,
} from "./types";
import { getBlacklistCoins } from "./configuration";
import { getAssetType } from "./datafetch/utils/coins";
import { timeToDateStr } from "../utils/date";
import { ASSET_HANDLER } from "./entities/assets";
import { isSnapshotPartial, snapshotExclusionOptions } from "./snapshot-partial";
import { AssetType } from "./datafetch/types";
import { filterByAssetType, toAssetReference } from "./charts-shared";
import { selectFromDatabaseWithSql } from "./database";

// listAllowedSymbols return all symbol names
// returns sort by latest value desc
export async function listAllowedSymbols(): Promise<AssetReference[]> {
  const groupedAssets = await ASSET_HANDLER.listSymbolGroupedAssets(1);
  return (groupedAssets[0] ?? [])
    .filter((asset) => asset.amount !== 0)
    .sort((a, b) => b.value - a.value || a.symbol.localeCompare(b.symbol))
    .map((asset) => toAssetReference(asset));
}

export async function queryAssetMaxAmountBySymbol(
  symbol: string,
  dateRange?: TDateRange,
  assetType?: AssetType,
): Promise<number> {
  const groupedAssets = dateRange
    ? await ASSET_HANDLER.listAssetsBySymbolByDateRange(
        symbol,
        dateRange.start,
        dateRange.end,
      )
    : await ASSET_HANDLER.listAssetsBySymbol(symbol);

  const amounts = groupedAssets
    .map((models) => filterByAssetType(models, assetType))
    .filter((models) => models.length > 0)
    .map((models) => models.reduce((s, m) => s + m.amount, 0));
  return amounts.length > 0 ? Math.max(...amounts) : 0;
}

export async function queryLastAssetsBySymbol(
  symbol: string,
  dateRange?: TDateRange,
  assetType?: AssetType,
): Promise<Asset | undefined> {
  if (dateRange) {
    const models = await ASSET_HANDLER.listAssetsMaxCreatedAt(
      dateRange.start,
      dateRange.end,
      symbol,
    );
    return convertAssetModelsToAsset(filterByAssetType(models, assetType));
  }
  const models = await ASSET_HANDLER.listAssetsBySymbol(symbol, 1);
  return convertAssetModelsToAsset(
    filterByAssetType(models.flat(), assetType),
  );
}

// models: must only contain same symbol and asset type assets
function convertAssetModelsToAsset(models: AssetModel[]): Asset | undefined {
  if (models.length === 0) {
    return;
  }

  const first = models[0];
  const total = models.reduce(
    (acc, cur) => ({
      amount: acc.amount + cur.amount,
      value: acc.value + cur.value,
    }),
    { amount: 0, value: 0 },
  );

  return {
    symbol: first.symbol,
    assetType: getAssetType(first),
    amount: total.amount,
    value: total.value,
    price: first.price,
  };
}

export async function queryAssetsAfterCreatedAt(
  createdAt?: number,
): Promise<AssetModel[]> {
  return ASSET_HANDLER.listAssetsAfterCreatedAt(createdAt);
}

export async function queryAssetsByIDs(ids: number[]): Promise<AssetModel[]> {
  return ASSET_HANDLER.listAssetsByIDs(ids);
}

export async function queryAssetsByUUIDs(
  uuids: string[],
): Promise<AssetModel[]> {
  return ASSET_HANDLER.listAssetsByUUIDs(uuids);
}

export async function queryTotalValue(
  dateRange?: TDateRange,
): Promise<TotalValueData> {
  if (dateRange) {
    const results = await ASSET_HANDLER.listTotalValueRecords(
      dateRange.start,
      dateRange.end,
    );
    const latest = results[results.length - 1];
    const partial = latest ? await isSnapshotPartial(latest.uuid) : false;
    return {
      totalValue: latest?.totalValue || 0,
      ...(partial ? { partial: true } : {}),
      ...(partial ? { excludedSources: await snapshotExclusionOptions(latest.uuid) } : {}),
    };
  }

  const results = await ASSET_HANDLER.listSymbolGroupedAssets(1);

  if (results.length === 0) {
    return {
      totalValue: 0,
    };
  }

  const latest = results[0];

  const latestTotal = latest.reduce((s, a) => s + a.value, 0) || 0;
  const partial = latest[0]?.uuid ? await isSnapshotPartial(latest[0].uuid) : false;

  return {
    totalValue: latestTotal,
    ...(partial ? { partial: true } : {}),
    ...(partial ? { excludedSources: await snapshotExclusionOptions(latest[0].uuid) } : {}),
  };
}

export async function queryMaxTotalValue(
  dateRange: TDateRange,
): Promise<MaxTotalValueData> {
  const record = await ASSET_HANDLER.listMaxTotalValueRecord(
    dateRange.start,
    dateRange.end,
    true,
  );
  if (!record) {
    return {
      uuid: "",
      totalValue: 0,
      date: new Date(),
    };
  }
  return {
    uuid: record.uuid,
    totalValue: record.totalValue,
    date: new Date(record.createdAt),
  };
}

export async function queryLastRefreshAt(): Promise<string | undefined> {
  const lc = await ASSET_HANDLER.getLatestCreatedAt();
  return lc ? timeToDateStr(new Date(lc).getTime(), true) : undefined;
}

export async function queryLatestAssets(dateRange?: TDateRange): Promise<Asset[]> {
  if (dateRange) {
    const rows = await selectFromDatabaseWithSql<{
      symbol: string; assetType: AssetType; amount: number; value: number;
    }>(
      `SELECT symbol, asset_type AS assetType, SUM(amount) AS amount, SUM(value) AS value
       FROM assets_v2 WHERE uuid = (
         SELECT uuid FROM assets_v2 WHERE createdAt >= ? AND createdAt <= ?
         ORDER BY createdAt DESC, uuid DESC LIMIT 1
       )
       GROUP BY asset_type, symbol HAVING SUM(amount) != 0`,
      [dateRange.start.toISOString(), dateRange.end.toISOString()],
    );
    const blacklist = new Set((await getBlacklistCoins()).map((symbol) => symbol.toUpperCase()));
    return rows.filter((row) => !isHiddenAsset(blacklist, row)).map((row) => ({
      ...row, price: row.value / row.amount,
    }));
  }
  const size = 1;

  const assets = await ASSET_HANDLER.listSymbolGroupedAssets(size);
  if (assets.length === 0) {
    return [];
  }

  const blacklist = await getBlacklistCoins();
  const blacklistedSymbols = blacklist.map((s) => s.toUpperCase());
  return assets[0]
    .filter((a) => a.amount !== 0)
    .filter((a) => !isHiddenAsset(blacklistedSymbols, a))
    .map((a) => ({
      symbol: a.symbol,
      assetType: getAssetType(a),
      amount: a.amount,
      value: a.value,
      price: a.value / a.amount,
    }));
}

export async function queryLatestAssetsPercentage(
  dateRange?: TDateRange,
): Promise<LatestAssetsPercentageData> {
  const assets = dateRange
    ? [await selectFromDatabaseWithSql<Pick<AssetModel, "symbol" | "assetType" | "amount" | "value">>(
        `SELECT symbol, asset_type AS assetType, SUM(amount) AS amount, SUM(value) AS value
         FROM assets_v2 WHERE uuid = (
           SELECT uuid FROM assets_v2 WHERE createdAt >= ? AND createdAt <= ?
           ORDER BY createdAt DESC, id DESC LIMIT 1
         ) GROUP BY asset_type, symbol`,
        [dateRange.start.toISOString(), dateRange.end.toISOString()],
      )]
    : await ASSET_HANDLER.listSymbolGroupedAssets(1);
  if (assets.length === 0) {
    return [];
  }

  // ignore coins whose amount is 0 and blacklisted symbols
  const blacklist = await getBlacklistCoins();
  const blacklistedSymbols = blacklist.map((s) => s.toUpperCase());
  const latest = assets[0]
    .filter(
      (a) =>
        a.amount !== 0 && !isHiddenAsset(blacklistedSymbols, a),
    );
  const backgroundColors = generateRandomColors(latest.length);

  const total = latest.reduce((s, a) => s + a.value, 0) + 10 ** -21; // avoid total is 0

  const res: {
    coin: string;
    assetType: ReturnType<typeof getAssetType>;
    percentage: number;
    amount: number;
    value: number;
  }[] = latest
    .map((t) => ({
      coin: t.symbol,
      assetType: getAssetType(t),
      amount: t.amount,
      value: t.value,
      percentage: (t.value / total) * 100,
    }));

  return res
    .sort((a, b) => b.percentage - a.percentage)
    .map((v, idx) => ({
      ...v,
      chartColor: `rgba(${backgroundColors[idx].R}, ${backgroundColors[idx].G}, ${backgroundColors[idx].B}, 1)`,
    }));
}

export async function queryCoinDataByUUID(uuid: string): Promise<Asset[]> {
  const models = await ASSET_HANDLER.listSymbolGroupedAssetsByUUID(uuid);

  const res: Asset[] = models
    .map((m) => ({
      symbol: m.symbol,
      assetType: getAssetType(m),
      amount: m.amount,
      value: m.value,
      price: m.price,
    }));
  return res;
}

export async function queryAllDataDates(): Promise<
  {
    id: string;
    date: string;
    createdAt: string;
  }[]
> {
  const records = await ASSET_HANDLER.listAllUUIDWithCreatedAt();

  return records
    .map((record) => ({
      id: record.uuid,
      date: timeToDateStr(new Date(record.createdAt).getTime()),
      createdAt: record.createdAt,
    }));
}
