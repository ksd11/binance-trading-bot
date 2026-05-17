import { getFuturesClient, ApiResponse } from "./futures-client";
import { createLogger } from "../utils/logger";

const log = createLogger("FuturesAPI");

// ===== 类型定义 =====

export interface FuturesBalance {
  accountAlias: string;
  asset: string;
  balance: string;
  crossWalletBalance: string;
  crossUnPnl: string;
  availableBalance: string;
  maxWithdrawAmount: string;
  marginAvailable: boolean;
  updateTime: number;
}

export interface FuturesAccountInfo {
  feeTier: number;
  canTrade: boolean;
  canDeposit: boolean;
  canWithdraw: boolean;
  updateTime: number;
  multiAssetsMargin: boolean;
  totalInitialMargin: string;
  totalMaintMargin: string;
  totalWalletBalance: string;
  totalUnrealizedProfit: string;
  totalMarginBalance: string;
  totalPositionInitialMargin: string;
  totalOpenOrderInitialMargin: string;
  totalCrossWalletBalance: string;
  totalCrossUnPnl: string;
  availableBalance: string;
  maxWithdrawAmount: string;
  assets: FuturesAsset[];
  positions: FuturesPosition[];
}

export interface FuturesAsset {
  asset: string;
  walletBalance: string;
  unrealizedProfit: string;
  marginBalance: string;
  maintMargin: string;
  initialMargin: string;
  positionInitialMargin: string;
  openOrderInitialMargin: string;
  crossWalletBalance: string;
  crossUnPnl: string;
  availableBalance: string;
  maxWithdrawAmount: string;
  marginAvailable: boolean;
  updateTime: number;
}

export interface FuturesPosition {
  symbol: string;
  initialMargin: string;
  maintMargin: string;
  unrealizedProfit: string;
  positionInitialMargin: string;
  openOrderInitialMargin: string;
  leverage: string;
  isolated: boolean;
  entryPrice: string;
  breakEvenPrice: string;
  maxNotional: string;
  positionSide: "BOTH" | "LONG" | "SHORT";
  positionAmt: string;
  notional: string;
  isolatedWallet: string;
  updateTime: number;
  bidNotional: string;
  askNotional: string;
}

export interface PositionRisk {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  breakEvenPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  liquidationPrice: string;
  leverage: string;
  maxNotionalValue: string;
  marginType: string;
  isolatedMargin: string;
  isAutoAddMargin: string;
  positionSide: string;
  notional: string;
  isolatedWallet: string;
  updateTime: number;
}

export interface LeverageResponse {
  leverage: number;
  maxNotionalValue: string;
  symbol: string;
}

export interface FuturesOrder {
  orderId: number;
  symbol: string;
  status: string;
  clientOrderId: string;
  price: string;
  avgPrice: string;
  origQty: string;
  executedQty: string;
  cumQuote: string;
  timeInForce: string;
  type: string;
  reduceOnly: boolean;
  closePosition: boolean;
  side: "BUY" | "SELL";
  positionSide: string;
  stopPrice: string;
  workingType: string;
  origType: string;
  updateTime: number;
}

export interface ExchangeInfoSymbol {
  symbol: string;
  pair: string;
  contractType: string;
  deliveryDate: number;
  onboardDate: number;
  status: string;
  maintMarginPercent: string;
  requiredMarginPercent: string;
  baseAsset: string;
  quoteAsset: string;
  marginAsset: string;
  pricePrecision: number;
  quantityPrecision: number;
  baseAssetPrecision: number;
  quotePrecision: number;
  underlyingType: string;
  filters: Array<{ filterType: string; [key: string]: any }>;
}

// ===== API 函数 =====

/**
 * 查询合约账户余额
 */
export async function getFuturesBalance(): Promise<ApiResponse<FuturesBalance[]>> {
  const client = getFuturesClient();
  return client.signedGet<FuturesBalance[]>("/fapi/v2/balance");
}

/**
 * 查询合约账户信息（含持仓）
 */
export async function getFuturesAccount(): Promise<ApiResponse<FuturesAccountInfo>> {
  const client = getFuturesClient();
  return client.signedGet<FuturesAccountInfo>("/fapi/v2/account");
}

/**
 * 查询持仓风险
 */
export async function getPositionRisk(symbol?: string): Promise<ApiResponse<PositionRisk[]>> {
  const client = getFuturesClient();
  const params: Record<string, string | number | boolean | undefined> = {};
  if (symbol) params.symbol = symbol;
  return client.signedGet<PositionRisk[]>("/fapi/v2/positionRisk", params);
}

/**
 * 修改杠杆倍数
 */
export async function changeLeverage(symbol: string, leverage: number): Promise<ApiResponse<LeverageResponse>> {
  const client = getFuturesClient();
  return client.signedPost<LeverageResponse>("/fapi/v1/leverage", {
    symbol,
    leverage,
  });
}

/**
 * 修改保证金模式 (ISOLATED / CROSSED)
 */
export async function changeMarginType(symbol: string, marginType: "ISOLATED" | "CROSSED"): Promise<ApiResponse<{ code: number; msg: string }>> {
  const client = getFuturesClient();
  return client.signedPost<{ code: number; msg: string }>("/fapi/v1/marginType", {
    symbol,
    marginType,
  });
}

/**
 * 合约下单
 */
export async function placeFuturesOrder(params: {
  symbol: string;
  side: "BUY" | "SELL";
  type: "LIMIT" | "MARKET" | "STOP" | "STOP_MARKET" | "TAKE_PROFIT" | "TAKE_PROFIT_MARKET" | "TRAILING_STOP_MARKET";
  quantity?: number;
  price?: number;
  stopPrice?: number;
  timeInForce?: "GTC" | "IOC" | "FOK" | "GTX";
  reduceOnly?: boolean;
  closePosition?: boolean;
  positionSide?: "BOTH" | "LONG" | "SHORT";
  newClientOrderId?: string;
}): Promise<ApiResponse<FuturesOrder>> {
  const client = getFuturesClient();
  const orderParams: Record<string, string | number | boolean | undefined> = {
    symbol: params.symbol,
    side: params.side,
    type: params.type,
  };

  if (params.quantity !== undefined) orderParams.quantity = params.quantity;
  if (params.price !== undefined) orderParams.price = params.price;
  if (params.stopPrice !== undefined) orderParams.stopPrice = params.stopPrice;
  if (params.timeInForce) orderParams.timeInForce = params.timeInForce;
  if (params.reduceOnly !== undefined) orderParams.reduceOnly = params.reduceOnly;
  if (params.closePosition !== undefined) orderParams.closePosition = params.closePosition;
  if (params.positionSide) orderParams.positionSide = params.positionSide;
  if (params.newClientOrderId) orderParams.newClientOrderId = params.newClientOrderId;

  return client.signedPost<FuturesOrder>("/fapi/v1/order", orderParams);
}

/**
 * 合约测试下单（不实际执行）
 */
export async function testFuturesOrder(params: {
  symbol: string;
  side: "BUY" | "SELL";
  type: "LIMIT" | "MARKET";
  quantity?: number;
  price?: number;
  timeInForce?: "GTC" | "IOC" | "FOK";
}): Promise<ApiResponse<{}>> {
  const client = getFuturesClient();
  const orderParams: Record<string, string | number | boolean | undefined> = {
    symbol: params.symbol,
    side: params.side,
    type: params.type,
  };

  if (params.quantity !== undefined) orderParams.quantity = params.quantity;
  if (params.price !== undefined) orderParams.price = params.price;
  if (params.timeInForce) orderParams.timeInForce = params.timeInForce;

  return client.signedPost<{}>("/fapi/v1/order/test", orderParams);
}

/**
 * 撤销合约订单
 */
export async function cancelFuturesOrder(symbol: string, orderId?: number, origClientOrderId?: string): Promise<ApiResponse<FuturesOrder>> {
  const client = getFuturesClient();
  const params: Record<string, string | number | boolean | undefined> = { symbol };
  if (orderId) params.orderId = orderId;
  if (origClientOrderId) params.origClientOrderId = origClientOrderId;
  return client.signedDelete<FuturesOrder>("/fapi/v1/order", params);
}

/**
 * 撤销全部合约挂单
 */
export async function cancelAllFuturesOrders(symbol: string): Promise<ApiResponse<{ code: number; msg: string }>> {
  const client = getFuturesClient();
  return client.signedDelete<{ code: number; msg: string }>("/fapi/v1/allOpenOrders", { symbol });
}

/**
 * 查询当前挂单
 */
export async function getFuturesOpenOrders(symbol?: string): Promise<ApiResponse<FuturesOrder[]>> {
  const client = getFuturesClient();
  const params: Record<string, string | number | boolean | undefined> = {};
  if (symbol) params.symbol = symbol;
  return client.signedGet<FuturesOrder[]>("/fapi/v1/openOrders", params);
}

/**
 * 查询合约交易对信息
 */
export async function getFuturesExchangeInfo(): Promise<ApiResponse<{ symbols: ExchangeInfoSymbol[] }>> {
  const client = getFuturesClient();
  return client.publicGet<{ symbols: ExchangeInfoSymbol[] }>("/fapi/v1/exchangeInfo");
}

/**
 * 查询合约最新价格
 */
export async function getFuturesTickerPrice(symbol?: string): Promise<ApiResponse<{ symbol: string; price: string; time: number } | Array<{ symbol: string; price: string; time: number }>>> {
  const client = getFuturesClient();
  const params: Record<string, string | number | boolean | undefined> = {};
  if (symbol) params.symbol = symbol;
  return client.publicGet("/fapi/v1/ticker/price", params);
}

/**
 * 查询合约标记价格
 */
export async function getFuturesMarkPrice(symbol?: string): Promise<ApiResponse<any>> {
  const client = getFuturesClient();
  const params: Record<string, string | number | boolean | undefined> = {};
  if (symbol) params.symbol = symbol;
  return client.publicGet("/fapi/v1/premiumIndex", params);
}
