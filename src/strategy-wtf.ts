/**
 * "WTF" 合约自动交易策略 (带 Web Dashboard)
 *
 * 策略: 多周期动量 + 均值回归 + ATR动态止损止盈
 *
 * 核心逻辑:
 *   1. 以1分钟K线为操作粒度 (每分钟判断买/卖/保持)
 *   2. 15分钟K线确认趋势方向
 *   3. 开仓条件: RSI + EMA交叉 + MACD柱状图确认
 *   4. 止损: 2 × ATR (动态跟随波动率)
 *   5. 止盈: 3 × ATR (盈亏比 1.5:1)
 *   6. 仓位: 保证金 ≤ 5 USDT, 杠杆 ≤ 10x
 *
 * 使用: npx tsx src/strategy-wtf.ts
 * Dashboard: http://localhost:3456
 */

import { getFuturesClient, ApiResponse } from "./api/futures-client";
import {
  changeLeverage,
  placeFuturesOrder,
  getPositionRisk,
  getFuturesBalance,
  cancelAllFuturesOrders,
  getFuturesOpenOrders,
} from "./api/futures";
import { config, validateConfig } from "./utils/config";
import { createLogger } from "./utils/logger";
import { DashboardServer, TradeRecord } from "./dashboard/server";

const log = createLogger("WTF-Strategy");

// ===== 策略配置 =====
const STRATEGY_CONFIG = {
  symbol: "BTCUSDT",
  leverage: 10,              // 杠杆倍数 (最大10x)
  marginPerTrade: 5,         // 每笔保证金 (USDT)
  maxConcurrentPositions: 1, // 最大同时持仓数

  // 技术指标参数
  ema: {
    fast: 5,                 // 1分钟级别用更短的EMA
    slow: 20,
  },
  rsi: {
    period: 14,
    overbought: 70,
    oversold: 30,
  },

  // 止损止盈 (基于 ATR 倍数)
  stopLoss: {
    atrMultiplier: 2.0,     // 止损 = 入场价 ± 2×ATR
    maxPercent: 3,           // 最大止损3%
  },
  takeProfit: {
    atrMultiplier: 3.0,     // 止盈 = 入场价 ± 3×ATR (盈亏比 1.5:1)
    maxPercent: 5,           // 最大止盈5%
  },

  // 运行间隔
  intervalMs: 5_000,         // 每5秒检查一次
  klineInterval: "1m",       // 操作K线周期: 1分钟
  trendInterval: "15m",      // 趋势判断K线周期: 15分钟

  // Dashboard
  dashboardPort: 3456,
};

// ===== Dashboard =====
const dashboard = new DashboardServer(STRATEGY_CONFIG.dashboardPort);

// ===== 技术指标计算 =====

interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
}

function parseKlines(raw: any[]): Kline[] {
  return raw.map((k: any[]) => ({
    openTime: k[0],
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
    quoteVolume: parseFloat(k[7]),
  }));
}

function calcEMA(prices: number[], period: number): number[] {
  const ema: number[] = [];
  const multiplier = 2 / (period + 1);
  ema[0] = prices[0];
  for (let i = 1; i < prices.length; i++) {
    ema[i] = (prices[i] - ema[i - 1]) * multiplier + ema[i - 1];
  }
  return ema;
}

function calcRSI(prices: number[], period: number = 14): number[] {
  const rsi: number[] = new Array(prices.length).fill(50);
  const gains: number[] = [];
  const losses: number[] = [];

  for (let i = 1; i < prices.length; i++) {
    const change = prices[i] - prices[i - 1];
    gains.push(change > 0 ? change : 0);
    losses.push(change < 0 ? -change : 0);
  }

  if (gains.length < period) return rsi;

  let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;

  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period; i < gains.length; i++) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    rsi[i + 1] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return rsi;
}

function calcMACD(prices: number[]) {
  const ema12 = calcEMA(prices, 12);
  const ema26 = calcEMA(prices, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const signalLine = calcEMA(macdLine, 9);
  const histogram = macdLine.map((v, i) => v - signalLine[i]);
  return { macd: macdLine, signal: signalLine, histogram };
}

function calcATR(klines: Kline[], period: number = 14): number[] {
  const tr: number[] = [];
  for (let i = 0; i < klines.length; i++) {
    if (i === 0) {
      tr.push(klines[i].high - klines[i].low);
    } else {
      const hl = klines[i].high - klines[i].low;
      const hc = Math.abs(klines[i].high - klines[i - 1].close);
      const lc = Math.abs(klines[i].low - klines[i - 1].close);
      tr.push(Math.max(hl, hc, lc));
    }
  }

  const atr: number[] = new Array(tr.length).fill(0);
  if (tr.length >= period) {
    atr[period - 1] = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < tr.length; i++) {
      atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
    }
  }
  return atr;
}

// ===== 信号类型 =====

type Signal = "LONG" | "SHORT" | "HOLD";

interface TradeSignal {
  signal: Signal;
  reason: string;
  confidence: number; // 0-100
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  quantity: number;
}

// ===== 策略状态 =====

interface StrategyState {
  hasPosition: boolean;
  positionSide: "LONG" | "SHORT" | null;
  positionQty: number;
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  totalPnl: number;
  lastSignalTime: number;
  paused: boolean;
  currentTradeId: number;
}

let state: StrategyState = {
  hasPosition: false,
  positionSide: null,
  positionQty: 0,
  entryPrice: 0,
  stopLossPrice: 0,
  takeProfitPrice: 0,
  totalTrades: 0,
  winTrades: 0,
  lossTrades: 0,
  totalPnl: 0,
  lastSignalTime: 0,
  paused: false,
  currentTradeId: 0,
};

// ===== 核心策略逻辑 =====

async function getKlines(interval: string, limit: number): Promise<Kline[]> {
  const client = getFuturesClient();
  const res = await client.publicGet<any[]>("/fapi/v1/klines", {
    symbol: STRATEGY_CONFIG.symbol,
    interval,
    limit,
  });
  if (res.success && res.data) {
    return parseKlines(res.data);
  }
  throw new Error(`获取K线失败: ${res.error?.msg}`);
}

async function getCurrentPrice(): Promise<number> {
  const client = getFuturesClient();
  const res = await client.publicGet<{ symbol: string; price: string }>("/fapi/v1/ticker/price", {
    symbol: STRATEGY_CONFIG.symbol,
  });
  if (res.success && res.data) {
    return parseFloat(res.data.price);
  }
  throw new Error(`获取价格失败: ${res.error?.msg}`);
}

function analyzeSignal(klines1m: Kline[], klines15m: Kline[]): TradeSignal {
  const closes1m = klines1m.map((k) => k.close);
  const closes15m = klines15m.map((k) => k.close);
  const currentPrice = closes1m[closes1m.length - 1];

  // 1分钟指标
  const emaFast = calcEMA(closes1m, STRATEGY_CONFIG.ema.fast);
  const emaSlow = calcEMA(closes1m, STRATEGY_CONFIG.ema.slow);
  const rsi = calcRSI(closes1m, STRATEGY_CONFIG.rsi.period);
  const macd = calcMACD(closes1m);
  const atr = calcATR(klines1m, 14);

  const lastEmaFast = emaFast[emaFast.length - 1];
  const lastEmaSlow = emaSlow[emaSlow.length - 1];
  const prevEmaFast = emaFast[emaFast.length - 2];
  const prevEmaSlow = emaSlow[emaSlow.length - 2];
  const lastRSI = rsi[rsi.length - 1];
  const lastHist = macd.histogram[macd.histogram.length - 1];
  const prevHist = macd.histogram[macd.histogram.length - 2];
  const lastATR = atr[atr.length - 1];

  // 15分钟趋势
  const emaTrendFast = calcEMA(closes15m, 7);
  const emaTrendSlow = calcEMA(closes15m, 25);
  const trend15m = emaTrendFast[emaTrendFast.length - 1] > emaTrendSlow[emaTrendSlow.length - 1] ? "BULL" : "BEAR";

  // MACD 15分钟
  const macd15m = calcMACD(closes15m);
  const hist15m = macd15m.histogram[macd15m.histogram.length - 1];

  // ===== 做多条件 =====
  let longScore = 0;
  const longReasons: string[] = [];

  if (lastEmaFast > lastEmaSlow && prevEmaFast <= prevEmaSlow) {
    longScore += 30;
    longReasons.push("EMA金叉");
  } else if (lastEmaFast > lastEmaSlow) {
    longScore += 10;
    longReasons.push("快线在慢线上方");
  }

  if (lastRSI > 30 && lastRSI < 50 && rsi[rsi.length - 3] < 30) {
    longScore += 25;
    longReasons.push("RSI超卖回升");
  } else if (lastRSI >= 35 && lastRSI <= 55) {
    longScore += 5;
    longReasons.push("RSI中性偏多");
  }

  if (lastHist > 0 && prevHist <= 0) {
    longScore += 25;
    longReasons.push("MACD柱翻正");
  } else if (lastHist > 0 && lastHist > prevHist) {
    longScore += 10;
    longReasons.push("MACD动能增强");
  }

  if (trend15m === "BULL") {
    longScore += 15;
    longReasons.push("15m趋势看多");
  }
  if (hist15m > 0) {
    longScore += 5;
    longReasons.push("15m MACD多头");
  }

  // ===== 做空条件 =====
  let shortScore = 0;
  const shortReasons: string[] = [];

  if (lastEmaFast < lastEmaSlow && prevEmaFast >= prevEmaSlow) {
    shortScore += 30;
    shortReasons.push("EMA死叉");
  } else if (lastEmaFast < lastEmaSlow) {
    shortScore += 10;
    shortReasons.push("快线在慢线下方");
  }

  if (lastRSI < 70 && lastRSI > 50 && rsi[rsi.length - 3] > 70) {
    shortScore += 25;
    shortReasons.push("RSI超买回落");
  } else if (lastRSI >= 55 && lastRSI <= 70) {
    shortScore += 5;
    shortReasons.push("RSI中性偏空");
  }

  if (lastHist < 0 && prevHist >= 0) {
    shortScore += 25;
    shortReasons.push("MACD柱翻负");
  } else if (lastHist < 0 && lastHist < prevHist) {
    shortScore += 10;
    shortReasons.push("MACD空头动能");
  }

  if (trend15m === "BEAR") {
    shortScore += 15;
    shortReasons.push("15m趋势看空");
  }
  if (hist15m < 0) {
    shortScore += 5;
    shortReasons.push("15m MACD空头");
  }

  // ===== 决策 =====
  const minConfidence = 55;

  // 计算止损止盈
  const atrForSL = lastATR > 0 ? lastATR : currentPrice * 0.02;
  let slDistance = atrForSL * STRATEGY_CONFIG.stopLoss.atrMultiplier;
  let tpDistance = atrForSL * STRATEGY_CONFIG.takeProfit.atrMultiplier;

  const maxSL = currentPrice * (STRATEGY_CONFIG.stopLoss.maxPercent / 100);
  const maxTP = currentPrice * (STRATEGY_CONFIG.takeProfit.maxPercent / 100);
  slDistance = Math.min(slDistance, maxSL);
  tpDistance = Math.min(tpDistance, maxTP);

  // 计算下单数量
  const notionalValue = STRATEGY_CONFIG.marginPerTrade * STRATEGY_CONFIG.leverage;
  const quantity = Math.floor((notionalValue / currentPrice) * 1000) / 1000; // 3位小数

  if (longScore >= minConfidence && longScore > shortScore) {
    return {
      signal: "LONG",
      reason: longReasons.join(" + "),
      confidence: longScore,
      entryPrice: currentPrice,
      stopLoss: currentPrice - slDistance,
      takeProfit: currentPrice + tpDistance,
      quantity,
    };
  }

  if (shortScore >= minConfidence && shortScore > longScore) {
    return {
      signal: "SHORT",
      reason: shortReasons.join(" + "),
      confidence: shortScore,
      entryPrice: currentPrice,
      stopLoss: currentPrice + slDistance,
      takeProfit: currentPrice - tpDistance,
      quantity,
    };
  }

  return {
    signal: "HOLD",
    reason: `多头${longScore}分 / 空头${shortScore}分 — 信号不足`,
    confidence: Math.max(longScore, shortScore),
    entryPrice: currentPrice,
    stopLoss: 0,
    takeProfit: 0,
    quantity,
  };
}

// ===== 交易执行 =====

async function openPosition(signal: TradeSignal): Promise<boolean> {
  const side = signal.signal === "LONG" ? "BUY" : "SELL";
  const positionSide = config.positionMode === "hedge"
    ? (signal.signal === "LONG" ? "LONG" : "SHORT")
    : "BOTH";

  const msg = `开仓: ${side} ${signal.quantity} ${STRATEGY_CONFIG.symbol} @ ${signal.entryPrice.toFixed(2)}`;
  log.info(msg);
  dashboard.addLog("trade", msg);
  dashboard.addLog("info", `理由: ${signal.reason} (置信度: ${signal.confidence})`);
  dashboard.addLog("info", `止损: ${signal.stopLoss.toFixed(2)} | 止盈: ${signal.takeProfit.toFixed(2)}`);

  // 市价开仓
  const orderRes = await placeFuturesOrder({
    symbol: STRATEGY_CONFIG.symbol,
    side,
    type: "MARKET",
    quantity: signal.quantity,
    positionSide,
  });

  if (!orderRes.success) {
    const errMsg = `开仓失败: ${orderRes.error?.code} - ${orderRes.error?.msg}`;
    log.error(errMsg);
    dashboard.addLog("error", errMsg);
    return false;
  }

  log.info(`开仓成功! 订单ID: ${orderRes.data?.orderId}`);
  dashboard.addLog("trade", `开仓成功! 订单ID: ${orderRes.data?.orderId}`);

  // 设置止损单
  const slSide = signal.signal === "LONG" ? "SELL" : "BUY";
  if (config.positionMode === "oneway") {
    const slRes = await placeFuturesOrder({
      symbol: STRATEGY_CONFIG.symbol,
      side: slSide,
      type: "STOP_MARKET",
      stopPrice: parseFloat(signal.stopLoss.toFixed(2)),
      quantity: signal.quantity,
      reduceOnly: true,
    });
    if (slRes.success) {
      dashboard.addLog("info", `止损单已设置: ${signal.stopLoss.toFixed(2)}`);
    } else {
      dashboard.addLog("warn", `止损单设置失败: ${slRes.error?.msg}`);
    }

    const tpRes = await placeFuturesOrder({
      symbol: STRATEGY_CONFIG.symbol,
      side: slSide,
      type: "TAKE_PROFIT_MARKET",
      stopPrice: parseFloat(signal.takeProfit.toFixed(2)),
      quantity: signal.quantity,
      reduceOnly: true,
    });
    if (tpRes.success) {
      dashboard.addLog("info", `止盈单已设置: ${signal.takeProfit.toFixed(2)}`);
    } else {
      dashboard.addLog("warn", `止盈单设置失败: ${tpRes.error?.msg}`);
    }
  } else {
    const slRes = await placeFuturesOrder({
      symbol: STRATEGY_CONFIG.symbol,
      side: slSide,
      type: "STOP_MARKET",
      stopPrice: parseFloat(signal.stopLoss.toFixed(2)),
      quantity: signal.quantity,
      positionSide,
      reduceOnly: true,
    });
    if (slRes.success) {
      dashboard.addLog("info", `止损单已设置: ${signal.stopLoss.toFixed(2)}`);
    } else {
      dashboard.addLog("warn", `止损单设置失败: ${slRes.error?.msg}`);
    }

    const tpRes = await placeFuturesOrder({
      symbol: STRATEGY_CONFIG.symbol,
      side: slSide,
      type: "TAKE_PROFIT_MARKET",
      stopPrice: parseFloat(signal.takeProfit.toFixed(2)),
      quantity: signal.quantity,
      positionSide,
      reduceOnly: true,
    });
    if (tpRes.success) {
      dashboard.addLog("info", `止盈单已设置: ${signal.takeProfit.toFixed(2)}`);
    } else {
      dashboard.addLog("warn", `止盈单设置失败: ${tpRes.error?.msg}`);
    }
  }

  // 更新状态
  state.hasPosition = true;
  state.positionSide = signal.signal as "LONG" | "SHORT";
  state.positionQty = signal.quantity;
  state.entryPrice = signal.entryPrice;
  state.stopLossPrice = signal.stopLoss;
  state.takeProfitPrice = signal.takeProfit;
  state.totalTrades++;
  state.lastSignalTime = Date.now();
  state.currentTradeId++;

  // 记录交易
  dashboard.addTrade({
    id: state.currentTradeId,
    time: new Date().toLocaleString("zh-CN"),
    side: signal.signal as "LONG" | "SHORT",
    quantity: signal.quantity,
    entryPrice: signal.entryPrice,
    exitPrice: null,
    pnl: null,
    status: "open",
  });

  return true;
}

async function closeAllPositions(): Promise<void> {
  dashboard.addLog("warn", "执行全部平仓...");

  // 取消所有挂单
  const cancelRes = await cancelAllFuturesOrders(STRATEGY_CONFIG.symbol);
  if (cancelRes.success) {
    dashboard.addLog("info", "所有挂单已取消");
  }

  // 检查持仓并市价平仓
  const posRes = await getPositionRisk(STRATEGY_CONFIG.symbol);
  if (!posRes.success || !posRes.data) return;

  for (const p of posRes.data) {
    const amt = parseFloat(p.positionAmt);
    if (amt === 0) continue;

    const side = amt > 0 ? "SELL" : "BUY";
    const qty = Math.abs(amt);
    const positionSide = config.positionMode === "hedge"
      ? (amt > 0 ? "LONG" : "SHORT")
      : "BOTH";

    const closeRes = await placeFuturesOrder({
      symbol: STRATEGY_CONFIG.symbol,
      side,
      type: "MARKET",
      quantity: qty,
      positionSide,
      reduceOnly: true,
    });

    if (closeRes.success) {
      const exitPrice = await getCurrentPrice();
      const pnl = amt > 0
        ? (exitPrice - state.entryPrice) * qty
        : (state.entryPrice - exitPrice) * qty;

      state.totalPnl += pnl;
      if (pnl > 0) state.winTrades++;
      else state.lossTrades++;

      dashboard.addLog("trade", `平仓成功: ${side} ${qty} @ ~${exitPrice.toFixed(2)} | 盈亏: ${pnl > 0 ? "+" : ""}${pnl.toFixed(4)} USDT`);
      dashboard.updateTrade(state.currentTradeId, {
        exitPrice,
        pnl,
        status: "closed",
      });
    } else {
      dashboard.addLog("error", `平仓失败: ${closeRes.error?.msg}`);
    }
  }

  // 重置状态
  state.hasPosition = false;
  state.positionSide = null;
  state.positionQty = 0;
  state.entryPrice = 0;
  state.stopLossPrice = 0;
  state.takeProfitPrice = 0;
}

async function checkPosition(): Promise<void> {
  const posRes = await getPositionRisk(STRATEGY_CONFIG.symbol);
  if (!posRes.success || !posRes.data) return;

  const position = posRes.data.find(
    (p) => parseFloat(p.positionAmt) !== 0
  );

  if (!position) {
    // 仓位已被止损/止盈平仓
    if (state.hasPosition) {
      const currentPrice = await getCurrentPrice();
      let pnl = 0;
      if (state.positionSide === "LONG") {
        pnl = (currentPrice - state.entryPrice) * state.positionQty;
      } else {
        pnl = (state.entryPrice - currentPrice) * state.positionQty;
      }

      state.totalPnl += pnl;
      if (pnl > 0) state.winTrades++;
      else state.lossTrades++;

      const tradeMsg = `仓位已自动平仓 | 盈亏: ${pnl > 0 ? "+" : ""}${pnl.toFixed(4)} USDT | 累计: ${state.totalPnl.toFixed(4)} USDT`;
      log.info(tradeMsg);
      dashboard.addLog("trade", tradeMsg);
      dashboard.updateTrade(state.currentTradeId, {
        exitPrice: currentPrice,
        pnl,
        status: pnl > 0 ? "tp" : "sl",
      });

      // 重置状态
      state.hasPosition = false;
      state.positionSide = null;
      state.positionQty = 0;
      state.entryPrice = 0;
      state.stopLossPrice = 0;
      state.takeProfitPrice = 0;
    }
  } else {
    // 更新持仓状态
    const amt = parseFloat(position.positionAmt);
    state.hasPosition = true;
    state.positionSide = amt > 0 ? "LONG" : "SHORT";
    state.positionQty = Math.abs(amt);
    if (parseFloat(position.entryPrice) > 0) {
      state.entryPrice = parseFloat(position.entryPrice);
    }
  }
}

// ===== 主循环 =====

async function runStrategy(): Promise<void> {
  console.log("=".repeat(60));
  console.log("  WTF 合约交易策略 (带 Dashboard)");
  console.log("=".repeat(60));
  console.log(`  交易对: ${STRATEGY_CONFIG.symbol}`);
  console.log(`  杠杆: ${STRATEGY_CONFIG.leverage}x`);
  console.log(`  每笔保证金: ${STRATEGY_CONFIG.marginPerTrade} USDT`);
  console.log(`  止损: ${STRATEGY_CONFIG.stopLoss.atrMultiplier}xATR (最大${STRATEGY_CONFIG.stopLoss.maxPercent}%)`);
  console.log(`  止盈: ${STRATEGY_CONFIG.takeProfit.atrMultiplier}xATR (最大${STRATEGY_CONFIG.takeProfit.maxPercent}%)`);
  console.log(`  操作周期: ${STRATEGY_CONFIG.klineInterval}`);
  console.log("=".repeat(60));

  // 验证配置
  validateConfig();

  // 启动 Dashboard
  await dashboard.start();

  // Dashboard 初始化
  dashboard.updateState({
    symbol: STRATEGY_CONFIG.symbol,
    leverage: STRATEGY_CONFIG.leverage,
  });

  // 注册控制命令
  dashboard.onCommand(async (cmd) => {
    switch (cmd) {
      case "pause":
        state.paused = true;
        dashboard.updateState({ status: "paused" });
        dashboard.addLog("warn", "策略已暂停");
        log.info("策略已暂停 (Dashboard 控制)");
        break;
      case "resume":
        state.paused = false;
        dashboard.updateState({ status: "running" });
        dashboard.addLog("info", "策略已恢复运行");
        log.info("策略已恢复 (Dashboard 控制)");
        break;
      case "close_all":
        await closeAllPositions();
        break;
    }
  });

  // 检查余额
  const balRes = await getFuturesBalance();
  let availableBalance = 0;
  if (balRes.success && balRes.data) {
    const usdt = balRes.data.find((b) => b.asset === "USDT");
    if (usdt) {
      availableBalance = parseFloat(usdt.availableBalance);
      console.log(`\n  合约 USDT 可用余额: ${usdt.availableBalance}`);
      dashboard.addLog("info", `USDT 可用余额: ${usdt.availableBalance}`);
      if (availableBalance < STRATEGY_CONFIG.marginPerTrade) {
        log.error("余额不足!");
        dashboard.addLog("error", "余额不足，无法启动策略");
        return;
      }
    }
  }
  dashboard.updateState({ availableBalance });

  // 设置杠杆
  const levRes = await changeLeverage(STRATEGY_CONFIG.symbol, STRATEGY_CONFIG.leverage);
  if (levRes.success) {
    console.log(`  杠杆已设置: ${levRes.data?.leverage}x\n`);
    dashboard.addLog("info", `杠杆已设置: ${STRATEGY_CONFIG.leverage}x`);
  } else {
    log.error(`设置杠杆失败: ${levRes.error?.msg}`);
    dashboard.addLog("error", `设置杠杆失败: ${levRes.error?.msg}`);
    return;
  }

  // 检查现有持仓
  await checkPosition();

  let runCount = 0;

  // 主循环
  while (true) {
    try {
      runCount++;
      const now = new Date().toLocaleTimeString("zh-CN");

      // 暂停时跳过
      if (state.paused) {
        dashboard.updateState({ runCount });
        await new Promise((resolve) => setTimeout(resolve, STRATEGY_CONFIG.intervalMs));
        continue;
      }

      log.info(`[${now}] 第 ${runCount} 次检查...`);

      // 1. 检查持仓状态
      await checkPosition();

      // 获取当前价格
      let currentPrice = 0;
      try {
        currentPrice = await getCurrentPrice();
      } catch (e) {
        dashboard.addLog("error", `获取价格失败: ${(e as Error).message}`);
      }

      // 更新余额 (每10次检查刷新一次)
      if (runCount % 10 === 1) {
        const balRes2 = await getFuturesBalance();
        if (balRes2.success && balRes2.data) {
          const usdt2 = balRes2.data.find((b) => b.asset === "USDT");
          if (usdt2) availableBalance = parseFloat(usdt2.availableBalance);
        }
      }

      // 计算浮盈
      let unrealizedPnl = 0;
      let unrealizedPnlPercent = 0;
      if (state.hasPosition && currentPrice > 0 && state.entryPrice > 0) {
        unrealizedPnl = state.positionSide === "LONG"
          ? (currentPrice - state.entryPrice) * state.positionQty
          : (state.entryPrice - currentPrice) * state.positionQty;
        unrealizedPnlPercent = (unrealizedPnl / (state.entryPrice * state.positionQty)) * 100 * STRATEGY_CONFIG.leverage;
      }

      // 推送状态到 Dashboard
      dashboard.updateState({
        status: state.paused ? "paused" : "running",
        hasPosition: state.hasPosition,
        positionSide: state.positionSide,
        positionQty: state.positionQty,
        entryPrice: state.entryPrice,
        currentPrice,
        unrealizedPnl,
        unrealizedPnlPercent,
        stopLossPrice: state.stopLossPrice,
        takeProfitPrice: state.takeProfitPrice,
        totalTrades: state.totalTrades,
        winTrades: state.winTrades,
        lossTrades: state.lossTrades,
        totalPnl: state.totalPnl,
        winRate: state.totalTrades > 0 ? (state.winTrades / state.totalTrades) * 100 : 0,
        availableBalance,
        runCount,
      });

      // 2. 如果没有持仓，分析信号
      if (!state.hasPosition) {
        // 避免频繁开仓 (至少间隔5分钟)
        if (Date.now() - state.lastSignalTime < 5 * 60 * 1000) {
          dashboard.addLog("info", `距上次信号不足5分钟，等待...`);
        } else {
          // 获取K线数据
          const klines1m = await getKlines(STRATEGY_CONFIG.klineInterval, 60);
          const klines15m = await getKlines(STRATEGY_CONFIG.trendInterval, 50);

          // 分析信号
          const signal = analyzeSignal(klines1m, klines15m);

          if (signal.signal !== "HOLD") {
            const signalMsg = `信号: ${signal.signal} | 置信度: ${signal.confidence} | ${signal.reason}`;
            log.info(signalMsg);
            dashboard.addLog("signal", signalMsg);
            dashboard.updateState({ lastSignal: `${signal.signal} (${signal.confidence}分)`, lastSignalTime: now });

            // 确保最小名义价值 > 5 USDT
            const notional = signal.quantity * signal.entryPrice;
            if (notional < 5) {
              dashboard.addLog("warn", `名义价值 ${notional.toFixed(2)} < 5 USDT, 跳过`);
            } else {
              await openPosition(signal);
            }
          } else {
            dashboard.updateState({ lastSignal: `HOLD (${signal.confidence}分)`, lastSignalTime: now });
            if (runCount % 5 === 0) {
              // 每5次才打日志，避免刷屏
              dashboard.addLog("info", `观望: ${signal.reason}`);
            }
          }
        }
      } else {
        // 有持仓时，监控浮盈浮亏
        const pnlStr = `持仓: ${state.positionSide} ${state.positionQty} | 浮盈: ${unrealizedPnl > 0 ? "+" : ""}${unrealizedPnl.toFixed(4)} USDT (${unrealizedPnlPercent > 0 ? "+" : ""}${unrealizedPnlPercent.toFixed(2)}%)`;
        log.info(pnlStr);
        if (runCount % 3 === 0) {
          dashboard.addLog("info", pnlStr);
        }
      }

    } catch (err) {
      const errMsg = `策略异常: ${(err as Error).message}`;
      log.error(errMsg);
      dashboard.addLog("error", errMsg);
    }

    // 等待下一次检查
    await new Promise((resolve) => setTimeout(resolve, STRATEGY_CONFIG.intervalMs));
  }
}

// ===== 优雅退出 =====

process.on("SIGINT", async () => {
  console.log("\n\n收到 SIGINT，准备退出...");
  console.log("=".repeat(60));
  console.log("  策略运行统计");
  console.log("=".repeat(60));
  console.log(`  总交易数: ${state.totalTrades}`);
  console.log(`  盈利次数: ${state.winTrades}`);
  console.log(`  亏损次数: ${state.lossTrades}`);
  console.log(`  胜率: ${state.totalTrades > 0 ? ((state.winTrades / state.totalTrades) * 100).toFixed(1) : 0}%`);
  console.log(`  累计盈亏: ${state.totalPnl > 0 ? "+" : ""}${state.totalPnl.toFixed(4)} USDT`);
  console.log("=".repeat(60));

  if (state.hasPosition) {
    console.log("\n  当前仍有持仓，止损止盈挂单仍在生效");
    console.log("  如需手动平仓，请在币安APP操作或运行平仓脚本");
  }

  dashboard.stop();
  process.exit(0);
});

// 启动
runStrategy().catch((err) => {
  log.error(`致命错误: ${err.message}`);
  dashboard.stop();
  process.exit(1);
});
