/**
 * "我踏马来了USDT" 策略回测引擎
 *
 * 使用与 strategy-wtf.ts 相同的策略逻辑，基于历史K线数据进行回测
 *
 * 用法: npx tsx src/backtest-wtf.ts [--days 30] [--interval 15m]
 */

import { getFuturesClient } from "./api/futures-client";
import { config, validateConfig } from "./utils/config";
import { createLogger } from "./utils/logger";
import * as fs from "fs";
import * as path from "path";

const log = createLogger("Backtest");

// ===== 配置 =====

interface BacktestConfig {
  symbol: string;
  leverage: number;
  marginPerTrade: number;    // 每笔保证金 (USDT)
  initialCapital: number;    // 初始资金 (USDT)

  ema: { fast: number; slow: number };
  rsi: { period: number; overbought: number; oversold: number };
  stopLoss: { atrMultiplier: number; maxPercent: number };
  takeProfit: { atrMultiplier: number; maxPercent: number };

  klineInterval: string;     // 操作K线周期
  trendInterval: string;     // 趋势K线周期
  minConfidence: number;     // 最低信号分数
  cooldownBars: number;      // 开仓冷却K线数

  // 回测参数
  days: number;              // 回测天数
  commission: number;        // 手续费率 (单边, taker)
}

const DEFAULT_CONFIG: BacktestConfig = {
  symbol: "我踏马来了USDT",
  leverage: 10,
  marginPerTrade: 5,
  initialCapital: 35,        // 模拟账户余额

  ema: { fast: 5, slow: 20 },  // 1分钟级别更短的EMA
  rsi: { period: 14, overbought: 70, oversold: 30 },
  stopLoss: { atrMultiplier: 2.0, maxPercent: 3 },   // 1分钟粒度缩小止损
  takeProfit: { atrMultiplier: 3.0, maxPercent: 5 },  // 1分钟粒度缩小止盈

  klineInterval: "1m",       // 操作K线: 1分钟
  trendInterval: "15m",      // 趋势K线: 15分钟
  minConfidence: 55,         // 1分钟粒度提高阈值过滤噪声
  cooldownBars: 5,           // 1分钟粒度冷却5根K线(5分钟)

  days: 7,                   // 1分钟K线默认7天(数据量大)
  commission: 0.0004,        // 0.04% taker fee
};

// ===== K线数据结构 =====

interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
}

// ===== 交易记录 =====

interface Trade {
  entryTime: number;
  exitTime: number;
  side: "LONG" | "SHORT";
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  pnl: number;              // 净盈亏 (扣除手续费)
  pnlPercent: number;       // 保证金回报率
  exitReason: "STOP_LOSS" | "TAKE_PROFIT" | "SIGNAL_REVERSAL" | "END_OF_DATA";
  confidence: number;
  reason: string;
  holdBars: number;         // 持仓K线数
}

// ===== 回测统计 =====

interface BacktestResult {
  config: BacktestConfig;
  startTime: number;
  endTime: number;
  totalBars: number;

  // 交易统计
  trades: Trade[];
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  winRate: number;

  // 盈亏
  totalPnl: number;
  totalPnlPercent: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;    // 总盈/总亏
  expectancy: number;      // 期望值 per trade

  // 风险指标
  maxDrawdown: number;
  maxDrawdownPercent: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  sharpeRatio: number;
  calmarRatio: number;

  // 持仓时间
  avgHoldBars: number;
  maxHoldBars: number;

  // 权益曲线
  equityCurve: { time: number; equity: number; drawdown: number }[];
}

// ===== 技术指标计算 (复用 strategy-wtf.ts 逻辑) =====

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

// ===== 信号分析 (和 strategy-wtf.ts 完全一致) =====

type Signal = "LONG" | "SHORT" | "HOLD";

interface SignalResult {
  signal: Signal;
  confidence: number;
  reason: string;
  stopLoss: number;
  takeProfit: number;
}

function analyzeSignalAt(
  klines: Kline[],
  trendKlines: Kline[],
  cfg: BacktestConfig
): SignalResult {
  const closes = klines.map((k) => k.close);
  const currentPrice = closes[closes.length - 1];
  const closesT = trendKlines.map((k) => k.close);

  // 1分钟操作指标
  const emaFast = calcEMA(closes, cfg.ema.fast);
  const emaSlow = calcEMA(closes, cfg.ema.slow);
  const rsi = calcRSI(closes, cfg.rsi.period);
  const macd = calcMACD(closes);
  const atr = calcATR(klines, 14);

  const lastEmaFast = emaFast[emaFast.length - 1];
  const lastEmaSlow = emaSlow[emaSlow.length - 1];
  const prevEmaFast = emaFast[emaFast.length - 2];
  const prevEmaSlow = emaSlow[emaSlow.length - 2];
  const lastRSI = rsi[rsi.length - 1];
  const lastHist = macd.histogram[macd.histogram.length - 1];
  const prevHist = macd.histogram[macd.histogram.length - 2];
  const lastATR = atr[atr.length - 1];

  // 15分钟趋势
  const emaTrendFast = calcEMA(closesT, 7);
  const emaTrendSlow = calcEMA(closesT, 25);
  const trend15m = emaTrendFast[emaTrendFast.length - 1] > emaTrendSlow[emaTrendSlow.length - 1] ? "BULL" : "BEAR";
  const macd15m = calcMACD(closesT);
  const hist15m = macd15m.histogram[macd15m.histogram.length - 1];

  // 做多评分
  let longScore = 0;
  const longReasons: string[] = [];

  if (lastEmaFast > lastEmaSlow && prevEmaFast <= prevEmaSlow) {
    longScore += 30; longReasons.push("EMA金叉");
  } else if (lastEmaFast > lastEmaSlow) {
    longScore += 10; longReasons.push("快线在慢线上方");
  }

  if (lastRSI > 30 && lastRSI < 50 && rsi[rsi.length - 3] < 30) {
    longScore += 25; longReasons.push("RSI超卖回升");
  } else if (lastRSI >= 35 && lastRSI <= 55) {
    longScore += 5; longReasons.push("RSI中性偏多");
  }

  if (lastHist > 0 && prevHist <= 0) {
    longScore += 25; longReasons.push("MACD柱翻正");
  } else if (lastHist > 0 && lastHist > prevHist) {
    longScore += 10; longReasons.push("MACD动能增强");
  }

  if (trend15m === "BULL") { longScore += 15; longReasons.push("15m趋势看多"); }
  if (hist15m > 0) { longScore += 5; longReasons.push("15m MACD多头"); }

  // 做空评分
  let shortScore = 0;
  const shortReasons: string[] = [];

  if (lastEmaFast < lastEmaSlow && prevEmaFast >= prevEmaSlow) {
    shortScore += 30; shortReasons.push("EMA死叉");
  } else if (lastEmaFast < lastEmaSlow) {
    shortScore += 10; shortReasons.push("快线在慢线下方");
  }

  if (lastRSI < 70 && lastRSI > 50 && rsi[rsi.length - 3] > 70) {
    shortScore += 25; shortReasons.push("RSI超买回落");
  } else if (lastRSI >= 55 && lastRSI <= 70) {
    shortScore += 5; shortReasons.push("RSI中性偏空");
  }

  if (lastHist < 0 && prevHist >= 0) {
    shortScore += 25; shortReasons.push("MACD柱翻负");
  } else if (lastHist < 0 && lastHist < prevHist) {
    shortScore += 10; shortReasons.push("MACD空头动能");
  }

  if (trend15m === "BEAR") { shortScore += 15; shortReasons.push("15m趋势看空"); }
  if (hist15m < 0) { shortScore += 5; shortReasons.push("15m MACD空头"); }

  // 止损止盈
  const atrForSL = lastATR > 0 ? lastATR : currentPrice * 0.02;
  let slDistance = atrForSL * cfg.stopLoss.atrMultiplier;
  let tpDistance = atrForSL * cfg.takeProfit.atrMultiplier;
  const maxSL = currentPrice * (cfg.stopLoss.maxPercent / 100);
  const maxTP = currentPrice * (cfg.takeProfit.maxPercent / 100);
  slDistance = Math.min(slDistance, maxSL);
  tpDistance = Math.min(tpDistance, maxTP);

  if (longScore >= cfg.minConfidence && longScore > shortScore) {
    return {
      signal: "LONG",
      confidence: longScore,
      reason: longReasons.join(" + "),
      stopLoss: currentPrice - slDistance,
      takeProfit: currentPrice + tpDistance,
    };
  }

  if (shortScore >= cfg.minConfidence && shortScore > longScore) {
    return {
      signal: "SHORT",
      confidence: shortScore,
      reason: shortReasons.join(" + "),
      stopLoss: currentPrice + slDistance,
      takeProfit: currentPrice - tpDistance,
    };
  }

  return {
    signal: "HOLD",
    confidence: Math.max(longScore, shortScore),
    reason: `多头${longScore}分 / 空头${shortScore}分`,
    stopLoss: 0,
    takeProfit: 0,
  };
}

// ===== 数据获取 =====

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

async function fetchAllKlines(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number
): Promise<Kline[]> {
  const client = getFuturesClient();
  const allKlines: Kline[] = [];
  let currentStart = startTime;

  while (currentStart < endTime) {
    const res = await client.publicGet<any[]>("/fapi/v1/klines", {
      symbol,
      interval,
      startTime: currentStart,
      endTime,
      limit: 1500,
    });

    if (!res.success || !res.data || res.data.length === 0) break;

    const parsed = parseKlines(res.data);
    allKlines.push(...parsed);

    // 下一批从最后一根K线之后开始
    currentStart = parsed[parsed.length - 1].openTime + 1;

    // 避免频率限制
    await new Promise((r) => setTimeout(r, 200));
  }

  return allKlines;
}

// ===== 回测引擎 =====

function runBacktest(
  klines: Kline[],
  trendKlines: Kline[],
  cfg: BacktestConfig
): BacktestResult {
  const trades: Trade[] = [];
  const equityCurve: { time: number; equity: number; drawdown: number }[] = [];

  let equity = cfg.initialCapital;
  let peakEquity = equity;
  let maxDrawdown = 0;
  let maxDrawdownPercent = 0;

  // 持仓状态
  let inPosition = false;
  let positionSide: "LONG" | "SHORT" | null = null;
  let entryPrice = 0;
  let entryTime = 0;
  let entryBar = 0;
  let stopLoss = 0;
  let takeProfit = 0;
  let quantity = 0;
  let confidence = 0;
  let reason = "";

  let lastTradedBar = -cfg.cooldownBars; // 初始允许立即交易

  // 需要足够的历史数据来计算指标 (至少26根K线给MACD)
  const warmupBars = 30;

  // 趋势K线映射: 找到每根操作K线对应的趋势K线窗口
  function getTrendWindow(currentTime: number): Kline[] {
    const filtered = trendKlines.filter((k) => k.openTime <= currentTime);
    return filtered.slice(-50); // 最多50根趋势K线
  }

  for (let i = warmupBars; i < klines.length; i++) {
    const currentKline = klines[i];
    const currentPrice = currentKline.close;

    // 记录权益曲线
    let unrealizedPnl = 0;
    if (inPosition) {
      if (positionSide === "LONG") {
        unrealizedPnl = (currentPrice - entryPrice) * quantity;
      } else {
        unrealizedPnl = (entryPrice - currentPrice) * quantity;
      }
    }
    const currentEquity = equity + unrealizedPnl;
    peakEquity = Math.max(peakEquity, currentEquity);
    const drawdown = peakEquity - currentEquity;
    const drawdownPercent = peakEquity > 0 ? (drawdown / peakEquity) * 100 : 0;
    maxDrawdown = Math.max(maxDrawdown, drawdown);
    maxDrawdownPercent = Math.max(maxDrawdownPercent, drawdownPercent);

    equityCurve.push({
      time: currentKline.openTime,
      equity: currentEquity,
      drawdown: drawdownPercent,
    });

    // 如果有持仓，检查止损止盈
    if (inPosition) {
      let exitPrice = 0;
      let exitReason: Trade["exitReason"] | null = null;

      if (positionSide === "LONG") {
        // 检查是否触及止损 (用K线最低价)
        if (currentKline.low <= stopLoss) {
          exitPrice = stopLoss;
          exitReason = "STOP_LOSS";
        }
        // 检查是否触及止盈 (用K线最高价)
        else if (currentKline.high >= takeProfit) {
          exitPrice = takeProfit;
          exitReason = "TAKE_PROFIT";
        }
      } else {
        // SHORT
        if (currentKline.high >= stopLoss) {
          exitPrice = stopLoss;
          exitReason = "STOP_LOSS";
        } else if (currentKline.low <= takeProfit) {
          exitPrice = takeProfit;
          exitReason = "TAKE_PROFIT";
        }
      }

      if (exitReason) {
        // 计算盈亏
        const grossPnl = positionSide === "LONG"
          ? (exitPrice - entryPrice) * quantity
          : (entryPrice - exitPrice) * quantity;
        const commission = (entryPrice * quantity + exitPrice * quantity) * cfg.commission;
        const netPnl = grossPnl - commission;
        const pnlPercent = (netPnl / cfg.marginPerTrade) * 100;

        trades.push({
          entryTime,
          exitTime: currentKline.openTime,
          side: positionSide!,
          entryPrice,
          exitPrice,
          quantity,
          pnl: netPnl,
          pnlPercent,
          exitReason,
          confidence,
          reason,
          holdBars: i - entryBar,
        });

        equity += netPnl;
        inPosition = false;
        positionSide = null;
        lastTradedBar = i;
      }
    }

    // 如果没有持仓，检查信号
    if (!inPosition && i - lastTradedBar >= cfg.cooldownBars) {
      // 获取当前看到的K线窗口 (模拟实时, 只用过去数据)
      const lookback = klines.slice(Math.max(0, i - 59), i + 1); // 最多60根
      const trendWindow = getTrendWindow(currentKline.openTime);

      if (lookback.length >= warmupBars && trendWindow.length >= 10) {
        const signal = analyzeSignalAt(lookback, trendWindow, cfg);

        if (signal.signal !== "HOLD") {
          // 计算下单数量
          const notionalValue = cfg.marginPerTrade * cfg.leverage;
          const qty = Math.floor(notionalValue / currentPrice);

          if (qty > 0 && qty * currentPrice >= 5) {
            inPosition = true;
            positionSide = signal.signal;
            entryPrice = currentPrice;
            entryTime = currentKline.openTime;
            entryBar = i;
            stopLoss = signal.stopLoss;
            takeProfit = signal.takeProfit;
            quantity = qty;
            confidence = signal.confidence;
            reason = signal.reason;
            lastTradedBar = i;
          }
        }
      }
    }
  }

  // 如果回测结束时仍有持仓，强制平仓
  if (inPosition) {
    const lastKline = klines[klines.length - 1];
    const exitPrice = lastKline.close;
    const grossPnl = positionSide === "LONG"
      ? (exitPrice - entryPrice) * quantity
      : (entryPrice - exitPrice) * quantity;
    const commission = (entryPrice * quantity + exitPrice * quantity) * cfg.commission;
    const netPnl = grossPnl - commission;
    const pnlPercent = (netPnl / cfg.marginPerTrade) * 100;

    trades.push({
      entryTime,
      exitTime: lastKline.openTime,
      side: positionSide!,
      entryPrice,
      exitPrice,
      quantity,
      pnl: netPnl,
      pnlPercent,
      exitReason: "END_OF_DATA",
      confidence,
      reason,
      holdBars: klines.length - 1 - entryBar,
    });

    equity += netPnl;
  }

  // 计算统计
  const winTrades = trades.filter((t) => t.pnl > 0);
  const lossTrades = trades.filter((t) => t.pnl <= 0);
  const totalPnl = trades.reduce((sum, t) => sum + t.pnl, 0);
  const totalWinPnl = winTrades.reduce((sum, t) => sum + t.pnl, 0);
  const totalLossPnl = Math.abs(lossTrades.reduce((sum, t) => sum + t.pnl, 0));

  // 连续胜/负
  let maxConsWins = 0, maxConsLosses = 0;
  let consWins = 0, consLosses = 0;
  for (const t of trades) {
    if (t.pnl > 0) {
      consWins++;
      consLosses = 0;
      maxConsWins = Math.max(maxConsWins, consWins);
    } else {
      consLosses++;
      consWins = 0;
      maxConsLosses = Math.max(maxConsLosses, consLosses);
    }
  }

  // 夏普比率 (假设无风险利率为0, 以每笔交易回报率计算)
  const returns = trades.map((t) => t.pnlPercent / 100);
  const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const stdReturn = returns.length > 1
    ? Math.sqrt(returns.reduce((sum, r) => sum + (r - avgReturn) ** 2, 0) / (returns.length - 1))
    : 0;
  const sharpe = stdReturn > 0 ? (avgReturn / stdReturn) * Math.sqrt(252) : 0; // 年化

  // Calmar ratio
  const calmar = maxDrawdownPercent > 0
    ? ((totalPnl / cfg.initialCapital) * 100) / maxDrawdownPercent
    : 0;

  return {
    config: cfg,
    startTime: klines[warmupBars]?.openTime || 0,
    endTime: klines[klines.length - 1]?.openTime || 0,
    totalBars: klines.length,

    trades,
    totalTrades: trades.length,
    winTrades: winTrades.length,
    lossTrades: lossTrades.length,
    winRate: trades.length > 0 ? (winTrades.length / trades.length) * 100 : 0,

    totalPnl,
    totalPnlPercent: (totalPnl / cfg.initialCapital) * 100,
    avgWin: winTrades.length > 0 ? totalWinPnl / winTrades.length : 0,
    avgLoss: lossTrades.length > 0 ? totalLossPnl / lossTrades.length : 0,
    profitFactor: totalLossPnl > 0 ? totalWinPnl / totalLossPnl : totalWinPnl > 0 ? Infinity : 0,
    expectancy: trades.length > 0 ? totalPnl / trades.length : 0,

    maxDrawdown,
    maxDrawdownPercent,
    maxConsecutiveWins: maxConsWins,
    maxConsecutiveLosses: maxConsLosses,
    sharpeRatio: sharpe,
    calmarRatio: calmar,

    avgHoldBars: trades.length > 0 ? trades.reduce((sum, t) => sum + t.holdBars, 0) / trades.length : 0,
    maxHoldBars: trades.length > 0 ? Math.max(...trades.map((t) => t.holdBars)) : 0,

    equityCurve,
  };
}

// ===== HTML 报告生成 =====

function generateHtmlReport(result: BacktestResult): string {
  const { config: cfg } = result;
  const startDate = new Date(result.startTime).toLocaleDateString("zh-CN");
  const endDate = new Date(result.endTime).toLocaleDateString("zh-CN");

  // 按天聚合盈亏
  const dailyPnl = new Map<string, number>();
  for (const t of result.trades) {
    const day = new Date(t.exitTime).toLocaleDateString("zh-CN");
    dailyPnl.set(day, (dailyPnl.get(day) || 0) + t.pnl);
  }

  // 权益曲线数据 (每10个点采样一次避免数据过大)
  const step = Math.max(1, Math.floor(result.equityCurve.length / 500));
  const sampledEquity = result.equityCurve.filter((_, i) => i % step === 0);

  const equityLabels = JSON.stringify(sampledEquity.map((e) => new Date(e.time).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })));
  const equityData = JSON.stringify(sampledEquity.map((e) => parseFloat(e.equity.toFixed(4))));
  const drawdownData = JSON.stringify(sampledEquity.map((e) => parseFloat(e.drawdown.toFixed(2))));

  // 交易列表
  const tradeRows = result.trades.map((t, i) => {
    const entryDate = new Date(t.entryTime).toLocaleString("zh-CN");
    const exitDate = new Date(t.exitTime).toLocaleString("zh-CN");
    const pnlClass = t.pnl > 0 ? "win" : "loss";
    const sideClass = t.side === "LONG" ? "long" : "short";
    const exitReasonMap: Record<string, string> = {
      STOP_LOSS: "止损",
      TAKE_PROFIT: "止盈",
      SIGNAL_REVERSAL: "信号反转",
      END_OF_DATA: "回测结束",
    };
    return `<tr class="${pnlClass}">
      <td>${i + 1}</td>
      <td class="${sideClass}">${t.side === "LONG" ? "做多" : "做空"}</td>
      <td>${entryDate}</td>
      <td>${t.entryPrice.toFixed(7)}</td>
      <td>${exitDate}</td>
      <td>${t.exitPrice.toFixed(7)}</td>
      <td>${t.quantity}</td>
      <td class="${pnlClass}">${t.pnl > 0 ? "+" : ""}${t.pnl.toFixed(4)}</td>
      <td class="${pnlClass}">${t.pnlPercent > 0 ? "+" : ""}${t.pnlPercent.toFixed(2)}%</td>
      <td>${exitReasonMap[t.exitReason] || t.exitReason}</td>
      <td>${t.confidence}</td>
      <td>${t.holdBars}</td>
    </tr>`;
  }).join("\n");

  // 月度收益表
  const monthlyPnl = new Map<string, { pnl: number; trades: number; wins: number }>();
  for (const t of result.trades) {
    const month = new Date(t.exitTime).toLocaleDateString("zh-CN", { year: "numeric", month: "long" });
    const entry = monthlyPnl.get(month) || { pnl: 0, trades: 0, wins: 0 };
    entry.pnl += t.pnl;
    entry.trades++;
    if (t.pnl > 0) entry.wins++;
    monthlyPnl.set(month, entry);
  }

  const monthlyRows = Array.from(monthlyPnl.entries()).map(([month, data]) => {
    const pnlClass = data.pnl > 0 ? "win" : "loss";
    return `<tr>
      <td>${month}</td>
      <td>${data.trades}</td>
      <td>${data.wins}</td>
      <td>${((data.wins / data.trades) * 100).toFixed(1)}%</td>
      <td class="${pnlClass}">${data.pnl > 0 ? "+" : ""}${data.pnl.toFixed(4)} USDT</td>
    </tr>`;
  }).join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>策略回测报告 - ${cfg.symbol}</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #0d1117;
      color: #c9d1d9;
      line-height: 1.6;
      padding: 20px;
    }
    .container { max-width: 1400px; margin: 0 auto; }
    h1 { color: #58a6ff; font-size: 24px; margin-bottom: 8px; }
    h2 { color: #58a6ff; font-size: 18px; margin: 20px 0 12px; border-bottom: 1px solid #21262d; padding-bottom: 8px; }
    .subtitle { color: #8b949e; font-size: 14px; margin-bottom: 20px; }

    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 12px;
      margin: 16px 0;
    }
    .stat-card {
      background: #161b22;
      border: 1px solid #21262d;
      border-radius: 8px;
      padding: 16px;
      text-align: center;
    }
    .stat-card .label { color: #8b949e; font-size: 12px; margin-bottom: 4px; }
    .stat-card .value { font-size: 20px; font-weight: 600; }
    .stat-card .value.positive { color: #f85149; }
    .stat-card .value.negative { color: #3fb950; }

    .chart-container {
      background: #161b22;
      border: 1px solid #21262d;
      border-radius: 8px;
      padding: 16px;
      margin: 16px 0;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      margin: 12px 0;
    }
    th {
      background: #161b22;
      color: #8b949e;
      padding: 8px 6px;
      text-align: left;
      border-bottom: 1px solid #21262d;
      position: sticky;
      top: 0;
    }
    td { padding: 6px; border-bottom: 1px solid #21262d; }
    tr:hover { background: #1c2128; }
    .win { color: #f85149; }
    .loss { color: #3fb950; }
    .long { color: #f85149; font-weight: 600; }
    .short { color: #3fb950; font-weight: 600; }

    .config-section {
      background: #161b22;
      border: 1px solid #21262d;
      border-radius: 8px;
      padding: 16px;
      margin: 16px 0;
      font-size: 13px;
    }
    .config-section code {
      background: #0d1117;
      padding: 2px 6px;
      border-radius: 4px;
      color: #79c0ff;
    }

    .trade-table-wrapper {
      max-height: 500px;
      overflow-y: auto;
      border: 1px solid #21262d;
      border-radius: 8px;
    }

    @media (max-width: 768px) {
      .stats-grid { grid-template-columns: repeat(2, 1fr); }
      body { padding: 12px; }
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>📊 策略回测报告</h1>
    <div class="subtitle">
      ${cfg.symbol} | ${startDate} ~ ${endDate} | ${cfg.klineInterval} K线 |
      杠杆 ${cfg.leverage}x | 保证金 ${cfg.marginPerTrade}U/笔 | 手续费 ${(cfg.commission * 100).toFixed(3)}%
    </div>

    <!-- 核心指标 -->
    <div class="stats-grid">
      <div class="stat-card">
        <div class="label">总交易次数</div>
        <div class="value">${result.totalTrades}</div>
      </div>
      <div class="stat-card">
        <div class="label">胜率</div>
        <div class="value ${result.winRate >= 50 ? 'positive' : 'negative'}">${result.winRate.toFixed(1)}%</div>
      </div>
      <div class="stat-card">
        <div class="label">总盈亏</div>
        <div class="value ${result.totalPnl >= 0 ? 'positive' : 'negative'}">${result.totalPnl >= 0 ? '+' : ''}${result.totalPnl.toFixed(4)} U</div>
      </div>
      <div class="stat-card">
        <div class="label">收益率</div>
        <div class="value ${result.totalPnlPercent >= 0 ? 'positive' : 'negative'}">${result.totalPnlPercent >= 0 ? '+' : ''}${result.totalPnlPercent.toFixed(2)}%</div>
      </div>
      <div class="stat-card">
        <div class="label">盈亏比</div>
        <div class="value">${result.profitFactor === Infinity ? '∞' : result.profitFactor.toFixed(2)}</div>
      </div>
      <div class="stat-card">
        <div class="label">最大回撤</div>
        <div class="value negative">${result.maxDrawdownPercent.toFixed(2)}%</div>
      </div>
      <div class="stat-card">
        <div class="label">夏普比率</div>
        <div class="value ${result.sharpeRatio >= 0 ? 'positive' : 'negative'}">${result.sharpeRatio.toFixed(2)}</div>
      </div>
      <div class="stat-card">
        <div class="label">期望值/笔</div>
        <div class="value ${result.expectancy >= 0 ? 'positive' : 'negative'}">${result.expectancy >= 0 ? '+' : ''}${result.expectancy.toFixed(4)} U</div>
      </div>
    </div>

    <!-- 详细统计 -->
    <div class="stats-grid">
      <div class="stat-card">
        <div class="label">盈利次数</div>
        <div class="value positive">${result.winTrades}</div>
      </div>
      <div class="stat-card">
        <div class="label">亏损次数</div>
        <div class="value negative">${result.lossTrades}</div>
      </div>
      <div class="stat-card">
        <div class="label">平均盈利</div>
        <div class="value positive">+${result.avgWin.toFixed(4)} U</div>
      </div>
      <div class="stat-card">
        <div class="label">平均亏损</div>
        <div class="value negative">-${result.avgLoss.toFixed(4)} U</div>
      </div>
      <div class="stat-card">
        <div class="label">最大连胜</div>
        <div class="value">${result.maxConsecutiveWins}</div>
      </div>
      <div class="stat-card">
        <div class="label">最大连亏</div>
        <div class="value">${result.maxConsecutiveLosses}</div>
      </div>
      <div class="stat-card">
        <div class="label">平均持仓</div>
        <div class="value">${result.avgHoldBars.toFixed(1)} 根K线</div>
      </div>
      <div class="stat-card">
        <div class="label">Calmar比率</div>
        <div class="value">${result.calmarRatio.toFixed(2)}</div>
      </div>
    </div>

    <!-- 权益曲线 -->
    <h2>📈 权益曲线</h2>
    <div class="chart-container">
      <canvas id="equityChart" height="200"></canvas>
    </div>

    <!-- 回撤曲线 -->
    <h2>📉 回撤曲线</h2>
    <div class="chart-container">
      <canvas id="drawdownChart" height="120"></canvas>
    </div>

    <!-- 月度收益 -->
    <h2>📅 月度收益</h2>
    <table>
      <thead>
        <tr><th>月份</th><th>交易次数</th><th>盈利次数</th><th>胜率</th><th>盈亏</th></tr>
      </thead>
      <tbody>
        ${monthlyRows}
      </tbody>
    </table>

    <!-- 交易明细 -->
    <h2>📋 交易明细 (共${result.totalTrades}笔)</h2>
    <div class="trade-table-wrapper">
      <table>
        <thead>
          <tr>
            <th>#</th><th>方向</th><th>入场时间</th><th>入场价</th>
            <th>出场时间</th><th>出场价</th><th>数量</th>
            <th>盈亏(U)</th><th>回报率</th><th>出场原因</th><th>信号分</th><th>持仓K线</th>
          </tr>
        </thead>
        <tbody>
          ${tradeRows}
        </tbody>
      </table>
    </div>

    <!-- 策略配置 -->
    <h2>⚙️ 策略配置</h2>
    <div class="config-section">
      <p>交易对: <code>${cfg.symbol}</code> | 杠杆: <code>${cfg.leverage}x</code> | 保证金: <code>${cfg.marginPerTrade} USDT</code></p>
      <p>EMA: <code>快线${cfg.ema.fast}/慢线${cfg.ema.slow}</code> | RSI: <code>周期${cfg.rsi.period}, 超买${cfg.rsi.overbought}/超卖${cfg.rsi.oversold}</code></p>
      <p>止损: <code>${cfg.stopLoss.atrMultiplier}×ATR (最大${cfg.stopLoss.maxPercent}%)</code> | 止盈: <code>${cfg.takeProfit.atrMultiplier}×ATR (最大${cfg.takeProfit.maxPercent}%)</code></p>
      <p>最低信号分: <code>${cfg.minConfidence}</code> | 冷却: <code>${cfg.cooldownBars}根K线</code> | 手续费: <code>${(cfg.commission * 100).toFixed(3)}%单边</code></p>
      <p>回测周期: <code>${cfg.days}天</code> | 初始资金: <code>${cfg.initialCapital} USDT</code></p>
    </div>
  </div>

  <script>
    // 权益曲线
    const equityCtx = document.getElementById('equityChart').getContext('2d');
    new Chart(equityCtx, {
      type: 'line',
      data: {
        labels: ${equityLabels},
        datasets: [{
          label: '账户权益 (USDT)',
          data: ${equityData},
          borderColor: '#58a6ff',
          backgroundColor: 'rgba(88, 166, 255, 0.1)',
          borderWidth: 1.5,
          pointRadius: 0,
          fill: true,
          tension: 0.1,
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { labels: { color: '#c9d1d9' } } },
        scales: {
          x: { ticks: { color: '#8b949e', maxTicksLimit: 10 }, grid: { color: '#21262d' } },
          y: { ticks: { color: '#8b949e' }, grid: { color: '#21262d' } },
        },
      }
    });

    // 回撤曲线
    const ddCtx = document.getElementById('drawdownChart').getContext('2d');
    new Chart(ddCtx, {
      type: 'line',
      data: {
        labels: ${equityLabels},
        datasets: [{
          label: '回撤 (%)',
          data: ${drawdownData},
          borderColor: '#f85149',
          backgroundColor: 'rgba(248, 81, 73, 0.1)',
          borderWidth: 1.5,
          pointRadius: 0,
          fill: true,
          tension: 0.1,
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { labels: { color: '#c9d1d9' } } },
        scales: {
          x: { ticks: { color: '#8b949e', maxTicksLimit: 10 }, grid: { color: '#21262d' } },
          y: { ticks: { color: '#8b949e' }, grid: { color: '#21262d' }, reverse: true },
        },
      }
    });
  </script>
</body>
</html>`;
}

// ===== 主入口 =====

async function main() {
  // 解析命令行参数
  const args = process.argv.slice(2);
  const cfg = { ...DEFAULT_CONFIG };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--days":
        cfg.days = parseInt(args[++i]) || 30;
        break;
      case "--interval":
        cfg.klineInterval = args[++i] || "15m";
        break;
      case "--confidence":
        cfg.minConfidence = parseInt(args[++i]) || 40;
        break;
      case "--leverage":
        cfg.leverage = parseInt(args[++i]) || 10;
        break;
      case "--margin":
        cfg.marginPerTrade = parseFloat(args[++i]) || 5;
        break;
    }
  }

  console.log("=".repeat(60));
  console.log("  策略回测引擎 - " + cfg.symbol);
  console.log("=".repeat(60));
  console.log(`  回测天数: ${cfg.days}`);
  console.log(`  K线周期: ${cfg.klineInterval}`);
  console.log(`  杠杆: ${cfg.leverage}x | 保证金: ${cfg.marginPerTrade}U/笔`);
  console.log(`  初始资金: ${cfg.initialCapital} USDT`);
  console.log(`  手续费: ${(cfg.commission * 100).toFixed(3)}% (单边)`);
  console.log("=".repeat(60));

  // 验证 API 配置
  validateConfig();

  // 计算时间范围
  const endTime = Date.now();
  const startTime = endTime - cfg.days * 24 * 60 * 60 * 1000;

  // 获取操作K线
  console.log(`\n正在获取 ${cfg.klineInterval} K线数据...`);
  const klines = await fetchAllKlines(cfg.symbol, cfg.klineInterval, startTime, endTime);
  console.log(`  获取到 ${klines.length} 根 ${cfg.klineInterval} K线`);

  if (klines.length < 60) {
    console.error("K线数据不足 (至少需要60根)，无法回测");
    process.exit(1);
  }

  // 获取趋势K线
  console.log(`正在获取 ${cfg.trendInterval} 趋势K线数据...`);
  const trendStart = startTime - 30 * 24 * 60 * 60 * 1000; // 多取30天做预热
  const trendKlines = await fetchAllKlines(cfg.symbol, cfg.trendInterval, trendStart, endTime);
  console.log(`  获取到 ${trendKlines.length} 根 ${cfg.trendInterval} K线`);

  // 运行回测
  console.log("\n🚀 开始回测...\n");
  const result = runBacktest(klines, trendKlines, cfg);

  // 输出结果
  console.log("=".repeat(60));
  console.log("  回测结果");
  console.log("=".repeat(60));
  console.log(`  总交易次数: ${result.totalTrades}`);
  console.log(`  胜率: ${result.winRate.toFixed(1)}% (${result.winTrades}胜 / ${result.lossTrades}负)`);
  console.log(`  总盈亏: ${result.totalPnl >= 0 ? "+" : ""}${result.totalPnl.toFixed(4)} USDT (${result.totalPnlPercent >= 0 ? "+" : ""}${result.totalPnlPercent.toFixed(2)}%)`);
  console.log(`  盈亏比 (Profit Factor): ${result.profitFactor === Infinity ? "∞" : result.profitFactor.toFixed(2)}`);
  console.log(`  平均盈利: +${result.avgWin.toFixed(4)} U | 平均亏损: -${result.avgLoss.toFixed(4)} U`);
  console.log(`  期望值: ${result.expectancy >= 0 ? "+" : ""}${result.expectancy.toFixed(4)} U/笔`);
  console.log(`  最大回撤: ${result.maxDrawdownPercent.toFixed(2)}% (${result.maxDrawdown.toFixed(4)} U)`);
  console.log(`  夏普比率: ${result.sharpeRatio.toFixed(2)}`);
  console.log(`  最大连胜: ${result.maxConsecutiveWins} | 最大连亏: ${result.maxConsecutiveLosses}`);
  console.log(`  平均持仓: ${result.avgHoldBars.toFixed(1)} 根K线 | 最长: ${result.maxHoldBars} 根`);
  console.log("=".repeat(60));

  // 生成 HTML 报告
  const reportPath = path.resolve(__dirname, "../backtest-report.html");
  const htmlReport = generateHtmlReport(result);
  fs.writeFileSync(reportPath, htmlReport, "utf-8");
  console.log(`\n📊 回测报告已生成: ${reportPath}`);

  // 也保存 JSON 结果 (不含权益曲线，太大)
  const jsonPath = path.resolve(__dirname, "../backtest-result.json");
  const jsonData = { ...result, equityCurve: `[${result.equityCurve.length} points]` };
  fs.writeFileSync(jsonPath, JSON.stringify(jsonData, null, 2), "utf-8");
  console.log(`📋 详细数据已保存: ${jsonPath}`);
}

main().catch((err) => {
  console.error(`致命错误: ${err.message}`);
  console.error(err.stack);
  process.exit(1);
});
