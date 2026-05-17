/**
 * 单次运行: 获取信号 → 决策 → 执行
 * 不进入循环，适合手动触发
 */
import { getFuturesClient } from "./api/futures-client";
import {
  changeLeverage,
  placeFuturesOrder,
  getPositionRisk,
  getFuturesBalance,
} from "./api/futures";
import { config, validateConfig } from "./utils/config";
import { createLogger } from "./utils/logger";

const log = createLogger("WTF-RunOnce");

const SYMBOL = "我踏马来了USDT";
const LEVERAGE = 10;
const MARGIN_PER_TRADE = 5; // USDT

interface Kline {
  openTime: number; open: number; high: number; low: number; close: number; volume: number; quoteVolume: number;
}

function parseKlines(raw: any[]): Kline[] {
  return raw.map((k: any[]) => ({
    openTime: k[0], open: parseFloat(k[1]), high: parseFloat(k[2]), low: parseFloat(k[3]),
    close: parseFloat(k[4]), volume: parseFloat(k[5]), quoteVolume: parseFloat(k[7]),
  }));
}

function calcEMA(prices: number[], period: number): number[] {
  const ema: number[] = [prices[0]];
  const m = 2 / (period + 1);
  for (let i = 1; i < prices.length; i++) ema[i] = (prices[i] - ema[i-1]) * m + ema[i-1];
  return ema;
}

function calcRSI(prices: number[], period: number = 14): number[] {
  const rsi: number[] = new Array(prices.length).fill(50);
  const gains: number[] = [], losses: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const c = prices[i] - prices[i-1];
    gains.push(c > 0 ? c : 0);
    losses.push(c < 0 ? -c : 0);
  }
  if (gains.length < period) return rsi;
  let ag = gains.slice(0, period).reduce((a,b) => a+b, 0) / period;
  let al = losses.slice(0, period).reduce((a,b) => a+b, 0) / period;
  rsi[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period; i < gains.length; i++) {
    ag = (ag * (period - 1) + gains[i]) / period;
    al = (al * (period - 1) + losses[i]) / period;
    rsi[i + 1] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return rsi;
}

function calcMACD(prices: number[]) {
  const ema12 = calcEMA(prices, 12), ema26 = calcEMA(prices, 26);
  const macd = ema12.map((v, i) => v - ema26[i]);
  const signal = calcEMA(macd, 9);
  const hist = macd.map((v, i) => v - signal[i]);
  return { macd, signal, histogram: hist };
}

function calcATR(klines: Kline[], period: number = 14): number[] {
  const tr: number[] = [];
  for (let i = 0; i < klines.length; i++) {
    if (i === 0) { tr.push(klines[i].high - klines[i].low); continue; }
    tr.push(Math.max(klines[i].high - klines[i].low, Math.abs(klines[i].high - klines[i-1].close), Math.abs(klines[i].low - klines[i-1].close)));
  }
  const atr: number[] = new Array(tr.length).fill(0);
  atr[period-1] = tr.slice(0, period).reduce((a,b) => a+b, 0) / period;
  for (let i = period; i < tr.length; i++) atr[i] = (atr[i-1] * (period-1) + tr[i]) / period;
  return atr;
}

async function main() {
  validateConfig();
  const client = getFuturesClient();

  console.log("=".repeat(60));
  console.log(`  ${SYMBOL} 单次信号分析与执行`);
  console.log("=".repeat(60));

  // 查余额
  const balRes = await getFuturesBalance();
  if (balRes.success && balRes.data) {
    const usdt = balRes.data.find(b => b.asset === "USDT");
    console.log(`  USDT 可用余额: ${usdt?.availableBalance || "0"}`);
  }

  // 查持仓
  const posRes = await getPositionRisk(SYMBOL);
  let hasPosition = false;
  if (posRes.success && posRes.data) {
    for (const p of posRes.data) {
      if (parseFloat(p.positionAmt) !== 0) {
        hasPosition = true;
        console.log(`\n  ⚠️  已有持仓: ${p.positionAmt} @ ${p.entryPrice} | 浮盈=${p.unRealizedProfit} | 强平=${p.liquidationPrice}`);
      }
    }
  }

  // 获取K线 (1分钟操作 + 15分钟趋势)
  const [res1m, res15m] = await Promise.all([
    client.publicGet<any[]>("/fapi/v1/klines", { symbol: SYMBOL, interval: "1m", limit: 60 }),
    client.publicGet<any[]>("/fapi/v1/klines", { symbol: SYMBOL, interval: "15m", limit: 50 }),
  ]);

  if (!res1m.success || !res15m.success) {
    console.log("获取K线失败");
    return;
  }

  const klines1m = parseKlines(res1m.data!);
  const klines15m = parseKlines(res15m.data!);
  const closes1m = klines1m.map(k => k.close);
  const closes15m = klines15m.map(k => k.close);
  const currentPrice = closes1m[closes1m.length - 1];

  console.log(`\n  当前价格: ${currentPrice}`);

  // 指标计算 (1分钟级别)
  const emaFast = calcEMA(closes1m, 5);
  const emaSlow = calcEMA(closes1m, 20);
  const rsi = calcRSI(closes1m, 14);
  const macd = calcMACD(closes1m);
  const atr = calcATR(klines1m, 14);

  const lastEF = emaFast[emaFast.length - 1];
  const lastES = emaSlow[emaSlow.length - 1];
  const prevEF = emaFast[emaFast.length - 2];
  const prevES = emaSlow[emaSlow.length - 2];
  const lastRSI = rsi[rsi.length - 1];
  const lastHist = macd.histogram[macd.histogram.length - 1];
  const prevHist = macd.histogram[macd.histogram.length - 2];
  const lastATR = atr[atr.length - 1];

  const ema15mF = calcEMA(closes15m, 7);
  const ema15mS = calcEMA(closes15m, 25);
  const trend15m = ema15mF[ema15mF.length - 1] > ema15mS[ema15mS.length - 1] ? "BULL" : "BEAR";
  const macd15m = calcMACD(closes15m);
  const hist15m = macd15m.histogram[macd15m.histogram.length - 1];

  console.log(`\n  --- 1m 指标 ---`);
  console.log(`  EMA(5): ${lastEF.toFixed(7)} | EMA(20): ${lastES.toFixed(7)} | ${lastEF > lastES ? "多头" : "空头"}`);
  console.log(`  EMA交叉: ${(lastEF > lastES && prevEF <= prevES) ? "🟢金叉!" : (lastEF < lastES && prevEF >= prevES) ? "🔴死叉!" : "无"}`);
  console.log(`  RSI(14): ${lastRSI.toFixed(2)}`);
  console.log(`  MACD Hist: ${lastHist.toFixed(8)} (前值: ${prevHist.toFixed(8)}) | ${lastHist > 0 ? "多" : "空"}头`);
  console.log(`  ATR(14): ${lastATR.toFixed(7)} (${((lastATR/currentPrice)*100).toFixed(2)}%)`);

  console.log(`\n  --- 15m 趋势 ---`);
  console.log(`  EMA(7) vs EMA(25): ${trend15m}`);
  console.log(`  MACD Hist: ${hist15m.toFixed(8)} | ${hist15m > 0 ? "多" : "空"}头`);

  // 评分
  let longScore = 0, shortScore = 0;
  const longR: string[] = [], shortR: string[] = [];

  // 做多
  if (lastEF > lastES && prevEF <= prevES) { longScore += 30; longR.push("EMA金叉"); }
  else if (lastEF > lastES) { longScore += 10; longR.push("EMA多头"); }
  if (lastRSI > 30 && lastRSI < 50 && rsi[rsi.length - 3] < 30) { longScore += 25; longR.push("RSI超卖回升"); }
  else if (lastRSI >= 35 && lastRSI <= 55) { longScore += 5; longR.push("RSI中性"); }
  if (lastHist > 0 && prevHist <= 0) { longScore += 25; longR.push("MACD翻正"); }
  else if (lastHist > 0 && lastHist > prevHist) { longScore += 10; longR.push("MACD动能+"); }
  if (trend15m === "BULL") { longScore += 15; longR.push("15m多"); }
  if (hist15m > 0) { longScore += 5; longR.push("15mMACD+"); }

  // 做空
  if (lastEF < lastES && prevEF >= prevES) { shortScore += 30; shortR.push("EMA死叉"); }
  else if (lastEF < lastES) { shortScore += 10; shortR.push("EMA空头"); }
  if (lastRSI < 70 && lastRSI > 50 && rsi[rsi.length - 3] > 70) { shortScore += 25; shortR.push("RSI超买回落"); }
  else if (lastRSI >= 55 && lastRSI <= 70) { shortScore += 5; shortR.push("RSI偏空"); }
  if (lastHist < 0 && prevHist >= 0) { shortScore += 25; shortR.push("MACD翻负"); }
  else if (lastHist < 0 && lastHist < prevHist) { shortScore += 10; shortR.push("MACD空能+"); }
  if (trend15m === "BEAR") { shortScore += 15; shortR.push("15m空"); }
  if (hist15m < 0) { shortScore += 5; shortR.push("15mMACD-"); }

  console.log(`\n  --- 信号评分 ---`);
  console.log(`  做多: ${longScore}分 [${longR.join(", ")}]`);
  console.log(`  做空: ${shortScore}分 [${shortR.join(", ")}]`);

  // 计算止损止盈 (适配1分钟粒度)
  const atrVal = lastATR > 0 ? lastATR : currentPrice * 0.01;
  let slDist = atrVal * 2.0;
  let tpDist = atrVal * 3.0;
  slDist = Math.min(slDist, currentPrice * 0.03);  // 最大3%止损
  tpDist = Math.min(tpDist, currentPrice * 0.05);  // 最大5%止盈

  const quantity = Math.floor((MARGIN_PER_TRADE * LEVERAGE) / currentPrice);
  const notional = quantity * currentPrice;

  console.log(`\n  --- 下单计算 ---`);
  console.log(`  保证金: ${MARGIN_PER_TRADE} USDT × ${LEVERAGE}x = ${MARGIN_PER_TRADE * LEVERAGE} USDT 名义`);
  console.log(`  数量: ${quantity} 个 (名义价值: ${notional.toFixed(4)} USDT)`);
  console.log(`  止损距离: ${slDist.toFixed(7)} (${((slDist/currentPrice)*100).toFixed(2)}%)`);
  console.log(`  止盈距离: ${tpDist.toFixed(7)} (${((tpDist/currentPrice)*100).toFixed(2)}%)`);

  // 决策
  const THRESHOLD = 55;  // 1分钟粒度需更高置信度
  let decision: "LONG" | "SHORT" | "HOLD" = "HOLD";
  let reason = "";

  if (longScore >= THRESHOLD && longScore > shortScore) {
    decision = "LONG";
    reason = longR.join(" + ");
  } else if (shortScore >= THRESHOLD && shortScore > longScore) {
    decision = "SHORT";
    reason = shortR.join(" + ");
  } else {
    reason = `多头${longScore}/空头${shortScore} — 不满足阈值${THRESHOLD}`;
  }

  console.log(`\n${"=".repeat(60)}`);
  console.log(`  📊 决策: ${decision}`);
  console.log(`  理由: ${reason}`);

  if (decision === "HOLD") {
    console.log("  → 当前不操作，等待更明确信号");
    console.log("=".repeat(60));
    return;
  }

  if (hasPosition) {
    console.log("  → 已有持仓，跳过开仓");
    console.log("=".repeat(60));
    return;
  }

  // 确认下单
  const side = decision === "LONG" ? "BUY" : "SELL";
  const positionSide = config.positionMode === "hedge" ? decision : "BOTH";
  const sl = decision === "LONG" ? currentPrice - slDist : currentPrice + slDist;
  const tp = decision === "LONG" ? currentPrice + tpDist : currentPrice - tpDist;

  console.log(`\n  → 执行: ${side} ${quantity} ${SYMBOL}`);
  console.log(`    止损: ${sl.toFixed(7)}`);
  console.log(`    止盈: ${tp.toFixed(7)}`);
  console.log("=".repeat(60));

  // 设置杠杆
  await changeLeverage(SYMBOL, LEVERAGE);

  // 市价开仓
  const orderRes = await placeFuturesOrder({
    symbol: SYMBOL,
    side,
    type: "MARKET",
    quantity,
    positionSide,
  });

  if (orderRes.success) {
    console.log(`\n  ✅ 开仓成功! 订单ID: ${orderRes.data?.orderId}`);

    // 止损单
    const slSide = decision === "LONG" ? "SELL" : "BUY";
    const slOrderParams: any = {
      symbol: SYMBOL,
      side: slSide,
      type: "STOP_MARKET",
      stopPrice: parseFloat(sl.toFixed(7)),
      quantity,
      closePosition: config.positionMode === "oneway" ? true : undefined,
      positionSide: config.positionMode === "hedge" ? positionSide : undefined,
      reduceOnly: config.positionMode === "hedge" ? true : undefined,
    };
    // 移除 undefined 字段
    Object.keys(slOrderParams).forEach(k => slOrderParams[k] === undefined && delete slOrderParams[k]);
    const slRes = await placeFuturesOrder(slOrderParams);
    console.log(`  止损单: ${slRes.success ? "✅" : "❌ " + slRes.error?.msg}`);

    // 止盈单
    const tpOrderParams: any = {
      symbol: SYMBOL,
      side: slSide,
      type: "TAKE_PROFIT_MARKET",
      stopPrice: parseFloat(tp.toFixed(7)),
      quantity,
      closePosition: config.positionMode === "oneway" ? true : undefined,
      positionSide: config.positionMode === "hedge" ? positionSide : undefined,
      reduceOnly: config.positionMode === "hedge" ? true : undefined,
    };
    Object.keys(tpOrderParams).forEach(k => tpOrderParams[k] === undefined && delete tpOrderParams[k]);
    const tpRes = await placeFuturesOrder(tpOrderParams);
    console.log(`  止盈单: ${tpRes.success ? "✅" : "❌ " + tpRes.error?.msg}`);

  } else {
    console.log(`\n  ❌ 开仓失败: ${orderRes.error?.code} - ${orderRes.error?.msg}`);
  }
}

main().catch(err => { console.error("Error:", err.message); process.exit(1); });
