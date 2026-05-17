import { getBinanceClient } from "./client";
import { createLogger } from "../utils/logger";

const log = createLogger("Trading");

// ============ 类型定义 ============

export type OrderSide = "BUY" | "SELL";
export type OrderType = "LIMIT" | "MARKET" | "STOP_LOSS" | "STOP_LOSS_LIMIT" | "TAKE_PROFIT" | "TAKE_PROFIT_LIMIT" | "LIMIT_MAKER";
export type TimeInForce = "GTC" | "IOC" | "FOK";
export type OrderStatus = "NEW" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "PENDING_CANCEL" | "REJECTED" | "EXPIRED";

export interface OrderFill {
  price: string;
  qty: string;
  commission: string;
  commissionAsset: string;
  tradeId: number;
}

export interface OrderResponse {
  symbol: string;
  orderId: number;
  orderListId: number;
  clientOrderId: string;
  transactTime: number;
  price: string;
  origQty: string;
  executedQty: string;
  cummulativeQuoteQty: string;
  status: OrderStatus;
  timeInForce: TimeInForce;
  type: OrderType;
  side: OrderSide;
  workingTime?: number;
  selfTradePreventionMode?: string;
  fills?: OrderFill[];
}

export interface OpenOrder {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  price: string;
  origQty: string;
  executedQty: string;
  cummulativeQuoteQty: string;
  status: OrderStatus;
  timeInForce: TimeInForce;
  type: OrderType;
  side: OrderSide;
  stopPrice: string;
  time: number;
  updateTime: number;
  isWorking: boolean;
}

export interface AccountInfo {
  makerCommission: number;
  takerCommission: number;
  canTrade: boolean;
  canWithdraw: boolean;
  canDeposit: boolean;
  balances: AccountBalance[];
}

export interface AccountBalance {
  asset: string;
  free: string;
  locked: string;
}

// ============ 交易 API ============

/**
 * 下限价单
 */
export async function placeLimitOrder(
  symbol: string,
  side: OrderSide,
  quantity: string,
  price: string,
  timeInForce: TimeInForce = "GTC"
): Promise<OrderResponse | null> {
  const client = getBinanceClient();
  const res = await client.signedPost<OrderResponse>("/api/v3/order", {
    symbol,
    side,
    type: "LIMIT",
    timeInForce,
    quantity,
    price,
    newOrderRespType: "FULL",
  });

  if (res.success && res.data) {
    log.info(`Limit order placed: ${side} ${quantity} ${symbol} @ ${price}`, {
      orderId: res.data.orderId,
      status: res.data.status,
    });
    return res.data;
  }

  log.error(`Failed to place limit order`, res.error);
  return null;
}

/**
 * 下市价单
 */
export async function placeMarketOrder(
  symbol: string,
  side: OrderSide,
  quantity?: string,
  quoteOrderQty?: string
): Promise<OrderResponse | null> {
  const client = getBinanceClient();
  const params: Record<string, string | undefined> = {
    symbol,
    side,
    type: "MARKET",
    newOrderRespType: "FULL",
  };

  if (quantity) {
    params.quantity = quantity;
  } else if (quoteOrderQty) {
    params.quoteOrderQty = quoteOrderQty;
  } else {
    log.error("Market order requires either quantity or quoteOrderQty");
    return null;
  }

  const res = await client.signedPost<OrderResponse>("/api/v3/order", params);

  if (res.success && res.data) {
    log.info(`Market order placed: ${side} ${symbol}`, {
      orderId: res.data.orderId,
      executedQty: res.data.executedQty,
      status: res.data.status,
    });
    return res.data;
  }

  log.error(`Failed to place market order`, res.error);
  return null;
}

/**
 * 下止损限价单
 */
export async function placeStopLossLimitOrder(
  symbol: string,
  side: OrderSide,
  quantity: string,
  price: string,
  stopPrice: string,
  timeInForce: TimeInForce = "GTC"
): Promise<OrderResponse | null> {
  const client = getBinanceClient();
  const res = await client.signedPost<OrderResponse>("/api/v3/order", {
    symbol,
    side,
    type: "STOP_LOSS_LIMIT",
    timeInForce,
    quantity,
    price,
    stopPrice,
    newOrderRespType: "FULL",
  });

  if (res.success && res.data) {
    log.info(`Stop-loss limit order placed: ${side} ${symbol} @ ${price}, stop ${stopPrice}`);
    return res.data;
  }

  log.error(`Failed to place stop-loss limit order`, res.error);
  return null;
}

/**
 * 撤销订单
 */
export async function cancelOrder(
  symbol: string,
  orderId?: number,
  origClientOrderId?: string
): Promise<OrderResponse | null> {
  const client = getBinanceClient();
  const params: Record<string, string | number | undefined> = { symbol };

  if (orderId) {
    params.orderId = orderId;
  } else if (origClientOrderId) {
    params.origClientOrderId = origClientOrderId;
  } else {
    log.error("cancelOrder requires orderId or origClientOrderId");
    return null;
  }

  const res = await client.signedDelete<OrderResponse>("/api/v3/order", params);

  if (res.success && res.data) {
    log.info(`Order canceled: ${symbol} #${orderId || origClientOrderId}`);
    return res.data;
  }

  log.error(`Failed to cancel order`, res.error);
  return null;
}

/**
 * 撤销交易对所有挂单
 */
export async function cancelAllOrders(symbol: string): Promise<boolean> {
  const client = getBinanceClient();
  const res = await client.signedDelete<OrderResponse[]>("/api/v3/openOrders", { symbol });

  if (res.success) {
    log.info(`All open orders canceled for ${symbol}`);
    return true;
  }

  log.error(`Failed to cancel all orders for ${symbol}`, res.error);
  return false;
}

/**
 * 查询订单状态
 */
export async function getOrder(
  symbol: string,
  orderId?: number,
  origClientOrderId?: string
): Promise<OpenOrder | null> {
  const client = getBinanceClient();
  const params: Record<string, string | number | undefined> = { symbol };

  if (orderId) params.orderId = orderId;
  if (origClientOrderId) params.origClientOrderId = origClientOrderId;

  const res = await client.signedGet<OpenOrder>("/api/v3/order", params);

  if (res.success && res.data) {
    return res.data;
  }

  log.error(`Failed to get order`, res.error);
  return null;
}

/**
 * 获取所有挂单
 */
export async function getOpenOrders(symbol?: string): Promise<OpenOrder[]> {
  const client = getBinanceClient();
  const params: Record<string, string | undefined> = {};
  if (symbol) params.symbol = symbol;

  const res = await client.signedGet<OpenOrder[]>("/api/v3/openOrders", params);

  if (res.success && res.data) {
    return res.data;
  }

  log.error(`Failed to get open orders`, res.error);
  return [];
}

/**
 * 获取账户信息
 */
export async function getAccountInfo(): Promise<AccountInfo | null> {
  const client = getBinanceClient();
  const res = await client.signedGet<AccountInfo>("/api/v3/account");

  if (res.success && res.data) {
    return res.data;
  }

  log.error(`Failed to get account info`, res.error);
  return null;
}

/**
 * 获取指定资产余额
 */
export async function getAssetBalance(asset: string): Promise<{ free: number; locked: number } | null> {
  const account = await getAccountInfo();
  if (!account) return null;

  const balance = account.balances.find((b) => b.asset === asset);
  if (!balance) return { free: 0, locked: 0 };

  return {
    free: parseFloat(balance.free),
    locked: parseFloat(balance.locked),
  };
}

/**
 * 测试下单 (不提交到撮合引擎)
 */
export async function testOrder(
  symbol: string,
  side: OrderSide,
  type: OrderType,
  params: Record<string, string | number | undefined> = {}
): Promise<boolean> {
  const client = getBinanceClient();
  const res = await client.signedPost("/api/v3/order/test", {
    symbol,
    side,
    type,
    ...params,
  });

  if (res.success) {
    log.info(`Test order passed: ${side} ${type} ${symbol}`);
    return true;
  }

  log.error(`Test order failed`, res.error);
  return false;
}
