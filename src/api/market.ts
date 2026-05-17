import { getBinanceClient } from "./client";
import { createLogger } from "../utils/logger";

const log = createLogger("Market");

// ============ 类型定义 ============

export interface TickerPrice {
  symbol: string;
  price: string;
}

export interface OrderBookEntry {
  price: string;
  quantity: string;
}

export interface OrderBook {
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

export interface Kline {
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closeTime: number;
  quoteAssetVolume: string;
  trades: number;
  takerBuyBaseVolume: string;
  takerBuyQuoteVolume: string;
}

export interface ExchangeInfo {
  timezone: string;
  serverTime: number;
  symbols: SymbolInfo[];
}

export interface SymbolInfo {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  baseAssetPrecision: number;
  quoteAssetPrecision: number;
  filters: SymbolFilter[];
}

export interface SymbolFilter {
  filterType: string;
  minPrice?: string;
  maxPrice?: string;
  tickSize?: string;
  minQty?: string;
  maxQty?: string;
  stepSize?: string;
  minNotional?: string;
}

// ============ 市场数据 API ============

/**
 * 获取服务器时间 (用于时间同步检测)
 */
export async function getServerTime(): Promise<number | null> {
  const client = getBinanceClient();
  const res = await client.publicGet<{ serverTime: number }>("/api/v3/time");
  if (res.success && res.data) {
    return res.data.serverTime;
  }
  return null;
}

/**
 * 获取交易对最新价格
 */
export async function getTickerPrice(symbol: string): Promise<TickerPrice | null> {
  const client = getBinanceClient();
  const res = await client.publicGet<TickerPrice>("/api/v3/ticker/price", { symbol });
  if (res.success && res.data) {
    return res.data;
  }
  log.error(`Failed to get ticker price for ${symbol}`, res.error);
  return null;
}

/**
 * 获取深度数据
 */
export async function getOrderBook(symbol: string, limit: number = 20): Promise<OrderBook | null> {
  const client = getBinanceClient();
  const res = await client.publicGet<OrderBook>("/api/v3/depth", { symbol, limit });
  if (res.success && res.data) {
    return res.data;
  }
  log.error(`Failed to get order book for ${symbol}`, res.error);
  return null;
}

/**
 * 获取 K 线数据
 */
export async function getKlines(
  symbol: string,
  interval: string,
  limit: number = 100
): Promise<Kline[]> {
  const client = getBinanceClient();
  const res = await client.publicGet<number[][]>("/api/v3/klines", {
    symbol,
    interval,
    limit,
  });

  if (res.success && res.data) {
    return res.data.map((k) => ({
      openTime: k[0] as number,
      open: String(k[1]),
      high: String(k[2]),
      low: String(k[3]),
      close: String(k[4]),
      volume: String(k[5]),
      closeTime: k[6] as number,
      quoteAssetVolume: String(k[7]),
      trades: k[8] as number,
      takerBuyBaseVolume: String(k[9]),
      takerBuyQuoteVolume: String(k[10]),
    }));
  }

  log.error(`Failed to get klines for ${symbol}`, res.error);
  return [];
}

/**
 * 获取交易对信息
 */
export async function getExchangeInfo(symbol?: string): Promise<ExchangeInfo | null> {
  const client = getBinanceClient();
  const params: Record<string, string | undefined> = {};
  if (symbol) {
    params.symbol = symbol;
  }
  const res = await client.publicGet<ExchangeInfo>("/api/v3/exchangeInfo", params);
  if (res.success && res.data) {
    return res.data;
  }
  log.error("Failed to get exchange info", res.error);
  return null;
}

/**
 * 从 exchangeInfo 获取交易对的精度和过滤器参数
 */
export async function getSymbolRules(symbol: string): Promise<{
  pricePrecision: number;
  quantityPrecision: number;
  tickSize: string;
  stepSize: string;
  minNotional: string;
  minQty: string;
} | null> {
  const info = await getExchangeInfo(symbol);
  if (!info) return null;

  const symbolInfo = info.symbols.find((s) => s.symbol === symbol);
  if (!symbolInfo) return null;

  const priceFilter = symbolInfo.filters.find((f) => f.filterType === "PRICE_FILTER");
  const lotSize = symbolInfo.filters.find((f) => f.filterType === "LOT_SIZE");
  const notional = symbolInfo.filters.find(
    (f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL"
  );

  return {
    pricePrecision: symbolInfo.quoteAssetPrecision,
    quantityPrecision: symbolInfo.baseAssetPrecision,
    tickSize: priceFilter?.tickSize || "0.01",
    stepSize: lotSize?.stepSize || "0.00001",
    minNotional: notional?.minNotional || "10",
    minQty: lotSize?.minQty || "0.00001",
  };
}
