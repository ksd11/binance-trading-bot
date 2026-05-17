/**
 * 获取"我踏马来了USDT"历史K线并计算技术指标
 * 用于策略决策
 */
import { getFuturesClient } from "./api/futures-client";

const SYMBOL = "我踏马来了USDT";

interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  quoteVolume: number;
  trades: number;
}

function parseKlines(raw: any[]): Kline[] {
  return raw.map((k: any[]) => ({
    openTime: k[0],
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
    closeTime: k[6],
    quoteVolume: parseFloat(k[7]),
    trades: k[8],
  }));
}

// EMA 计算
function calcEMA(prices: number[], period: number): number[] {
  const ema: number[] = [];
  const multiplier = 2 / (period + 1);
  ema[0] = prices[0];
  for (let i = 1; i < prices.length; i++) {
    ema[i] = (prices[i] - ema[i - 1]) * multiplier + ema[i - 1];
  }
  return ema;
}

// RSI 计算
function calcRSI(prices: number[], period: number = 14): number[] {
  const rsi: number[] = new Array(prices.length).fill(0);
  const gains: number[] = [];
  const losses: number[] = [];

  for (let i = 1; i < prices.length; i++) {
    const change = prices[i] - prices[i - 1];
    gains.push(change > 0 ? change : 0);
    losses.push(change < 0 ? -change : 0);
  }

  // 初始平均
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

// MACD 计算
function calcMACD(prices: number[]): { macd: number[]; signal: number[]; histogram: number[] } {
  const ema12 = calcEMA(prices, 12);
  const ema26 = calcEMA(prices, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const signalLine = calcEMA(macdLine, 9);
  const histogram = macdLine.map((v, i) => v - signalLine[i]);
  return { macd: macdLine, signal: signalLine, histogram };
}

// 布林带
function calcBollingerBands(prices: number[], period: number = 20, stdDev: number = 2) {
  const upper: number[] = [];
  const middle: number[] = [];
  const lower: number[] = [];

  for (let i = 0; i < prices.length; i++) {
    if (i < period - 1) {
      upper.push(0);
      middle.push(0);
      lower.push(0);
      continue;
    }
    const slice = prices.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const std = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
    middle.push(mean);
    upper.push(mean + stdDev * std);
    lower.push(mean - stdDev * std);
  }

  return { upper, middle, lower };
}

// ATR 计算 (用于止损)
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
  atr[period - 1] = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < tr.length; i++) {
    atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  }
  return atr;
}

async function main() {
  const client = getFuturesClient();

  console.log("=".repeat(60));
  console.log(`  ${SYMBOL} 技术分析`);
  console.log("=".repeat(60));

  // 获取多个时间周期的K线
  const timeframes = [
    { interval: "15m", label: "15分钟", limit: 100 },
    { interval: "1h", label: "1小时", limit: 100 },
    { interval: "4h", label: "4小时", limit: 100 },
    { interval: "1d", label: "日线", limit: 60 },
  ];

  for (const tf of timeframes) {
    console.log(`\n--- ${tf.label} K线分析 (${tf.interval}) ---`);

    const res = await client.publicGet<any[]>("/fapi/v1/klines", {
      symbol: SYMBOL,
      interval: tf.interval,
      limit: tf.limit,
    });

    if (!res.success || !res.data) {
      console.log(`  获取失败: ${res.error?.msg}`);
      continue;
    }

    const klines = parseKlines(res.data);
    const closes = klines.map((k) => k.close);
    const lastKline = klines[klines.length - 1];
    const prevKline = klines[klines.length - 2];

    // 当前价格
    console.log(`  当前价格: ${lastKline.close}`);
    console.log(`  24h 最高: ${Math.max(...klines.slice(-24).map((k) => k.high)).toFixed(7)}`);
    console.log(`  24h 最低: ${Math.min(...klines.slice(-24).map((k) => k.low)).toFixed(7)}`);

    // EMA
    const ema7 = calcEMA(closes, 7);
    const ema25 = calcEMA(closes, 25);
    const ema99 = calcEMA(closes, Math.min(99, closes.length - 1));
    const lastEma7 = ema7[ema7.length - 1];
    const lastEma25 = ema25[ema25.length - 1];
    const lastEma99 = ema99[ema99.length - 1];

    console.log(`  EMA(7): ${lastEma7.toFixed(7)}`);
    console.log(`  EMA(25): ${lastEma25.toFixed(7)}`);
    console.log(`  EMA(99): ${lastEma99.toFixed(7)}`);

    // EMA 趋势判断
    if (lastEma7 > lastEma25 && lastEma25 > lastEma99) {
      console.log("  📈 EMA 趋势: 多头排列 (看涨)");
    } else if (lastEma7 < lastEma25 && lastEma25 < lastEma99) {
      console.log("  📉 EMA 趋势: 空头排列 (看跌)");
    } else {
      console.log("  ↔️ EMA 趋势: 交织 (震荡)");
    }

    // RSI
    const rsi = calcRSI(closes, 14);
    const lastRSI = rsi[rsi.length - 1];
    console.log(`  RSI(14): ${lastRSI.toFixed(2)}`);
    if (lastRSI > 70) console.log("  ⚠️ RSI 超买区域");
    else if (lastRSI < 30) console.log("  ⚠️ RSI 超卖区域");

    // MACD
    const macd = calcMACD(closes);
    const lastMACD = macd.macd[macd.macd.length - 1];
    const lastSignal = macd.signal[macd.signal.length - 1];
    const lastHist = macd.histogram[macd.histogram.length - 1];
    const prevHist = macd.histogram[macd.histogram.length - 2];

    console.log(`  MACD: ${lastMACD.toFixed(7)}, Signal: ${lastSignal.toFixed(7)}, Hist: ${lastHist.toFixed(7)}`);
    if (lastHist > 0 && prevHist < 0) console.log("  🟢 MACD 金叉!");
    else if (lastHist < 0 && prevHist > 0) console.log("  🔴 MACD 死叉!");
    else if (lastHist > 0) console.log("  MACD 多头");
    else console.log("  MACD 空头");

    // 布林带
    const bb = calcBollingerBands(closes, 20, 2);
    const lastUpper = bb.upper[bb.upper.length - 1];
    const lastMiddle = bb.middle[bb.middle.length - 1];
    const lastLower = bb.lower[bb.lower.length - 1];
    if (lastUpper > 0) {
      console.log(`  布林带: 上轨=${lastUpper.toFixed(7)} 中轨=${lastMiddle.toFixed(7)} 下轨=${lastLower.toFixed(7)}`);
      const bbPosition = (lastKline.close - lastLower) / (lastUpper - lastLower);
      console.log(`  价格在布林带位置: ${(bbPosition * 100).toFixed(1)}%`);
    }

    // ATR
    const atr = calcATR(klines, 14);
    const lastATR = atr[atr.length - 1];
    console.log(`  ATR(14): ${lastATR.toFixed(7)} (${((lastATR / lastKline.close) * 100).toFixed(2)}%)`);

    // 成交量趋势
    const recentVols = klines.slice(-10).map((k) => k.quoteVolume);
    const avgVol = recentVols.reduce((a, b) => a + b, 0) / recentVols.length;
    const lastVol = lastKline.quoteVolume;
    console.log(`  成交量(USDT): ${lastVol.toFixed(0)} (均值: ${avgVol.toFixed(0)}, ${lastVol > avgVol ? "放量" : "缩量"})`);
  }

  // 综合建议
  console.log("\n" + "=".repeat(60));
  console.log("  综合分析完成 — 请查看以上各时间周期指标");
  console.log("=".repeat(60));
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
