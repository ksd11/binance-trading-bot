/**
 * Binance USDT-M 合约测试脚本
 * 功能：
 *   1. 查询合约账户余额
 *   2. 设置 BNBUSDT 5倍杠杆
 *   3. 尝试市价做多测试
 *
 * 使用: npx tsx src/test-futures.ts
 */

import { config, validateConfig } from "./utils/config";
import { createLogger } from "./utils/logger";
import {
  getFuturesBalance,
  getFuturesAccount,
  changeLeverage,
  changeMarginType,
  getPositionRisk,
  getFuturesTickerPrice,
  getFuturesExchangeInfo,
  placeFuturesOrder,
  getFuturesOpenOrders,
  cancelAllFuturesOrders,
} from "./api/futures";

const log = createLogger("TestFutures");

const SYMBOL = "BNBUSDT";
const LEVERAGE = 5;

async function main() {
  console.log("=".repeat(60));
  console.log("  Binance USDT-M Futures 合约测试");
  console.log("=".repeat(60));

  // 1. 验证配置
  try {
    validateConfig();
    log.info("配置验证通过");
  } catch (err) {
    log.error(`配置错误: ${(err as Error).message}`);
    process.exit(1);
  }

  // 2. 查询合约账户余额
  console.log("\n--- [1] 查询合约账户余额 ---");
  const balanceRes = await getFuturesBalance();
  if (balanceRes.success && balanceRes.data) {
    const nonZero = balanceRes.data.filter(
      (b) => parseFloat(b.balance) > 0 || parseFloat(b.availableBalance) > 0
    );
    if (nonZero.length === 0) {
      console.log("  合约账户余额为 0，需要先从现货划转资金到合约账户");
      console.log("  提示: 在币安 App/Web 中，资金 → 划转 → 现货 → U本位合约");
    } else {
      console.log("  资产列表:");
      for (const b of nonZero) {
        console.log(
          `  ${b.asset}: 余额=${b.balance}, 可用=${b.availableBalance}, 未实现盈亏=${b.crossUnPnl}`
        );
      }
    }
  } else {
    log.error(`查询余额失败: ${balanceRes.error?.msg}`);
    if (balanceRes.error?.code === -2015) {
      console.log("  API Key 无合约权限，请在币安开通合约交易并授予 API Key 合约权限");
    }
    return;
  }

  // 3. 查询账户总览
  console.log("\n--- [2] 合约账户总览 ---");
  const accountRes = await getFuturesAccount();
  if (accountRes.success && accountRes.data) {
    const acc = accountRes.data;
    console.log(`  总钱包余额: ${acc.totalWalletBalance} USDT`);
    console.log(`  总未实现盈亏: ${acc.totalUnrealizedProfit} USDT`);
    console.log(`  总保证金余额: ${acc.totalMarginBalance} USDT`);
    console.log(`  可用余额: ${acc.availableBalance} USDT`);
    console.log(`  可交易: ${acc.canTrade}`);

    // 显示有持仓的
    const activePositions = acc.positions.filter(
      (p) => parseFloat(p.positionAmt) !== 0
    );
    if (activePositions.length > 0) {
      console.log("  \n  当前持仓:");
      for (const p of activePositions) {
        console.log(
          `    ${p.symbol} | 方向=${p.positionSide} | 数量=${p.positionAmt} | 杠杆=${p.leverage}x | 未实现盈亏=${p.unrealizedProfit}`
        );
      }
    } else {
      console.log("  当前无持仓");
    }
  } else {
    log.error(`查询账户失败: ${accountRes.error?.msg}`);
  }

  // 4. 获取 BNBUSDT 当前价格
  console.log(`\n--- [3] 查询 ${SYMBOL} 当前价格 ---`);
  const priceRes = await getFuturesTickerPrice(SYMBOL);
  let currentPrice = 0;
  if (priceRes.success && priceRes.data) {
    const priceData = priceRes.data as { symbol: string; price: string; time: number };
    currentPrice = parseFloat(priceData.price);
    console.log(`  ${SYMBOL} 当前价格: ${currentPrice} USDT`);
  } else {
    log.error(`查询价格失败: ${priceRes.error?.msg}`);
    return;
  }

  // 5. 查询交易对规则
  console.log(`\n--- [4] 查询 ${SYMBOL} 交易规则 ---`);
  const exchangeInfo = await getFuturesExchangeInfo();
  let quantityPrecision = 2;
  let pricePrecision = 2;
  let minQty = 0.01;
  if (exchangeInfo.success && exchangeInfo.data) {
    const symbolInfo = exchangeInfo.data.symbols.find((s) => s.symbol === SYMBOL);
    if (symbolInfo) {
      quantityPrecision = symbolInfo.quantityPrecision;
      pricePrecision = symbolInfo.pricePrecision;
      console.log(`  价格精度: ${pricePrecision} 位小数`);
      console.log(`  数量精度: ${quantityPrecision} 位小数`);

      const lotFilter = symbolInfo.filters.find((f) => f.filterType === "LOT_SIZE");
      if (lotFilter) {
        minQty = parseFloat(lotFilter.minQty);
        console.log(`  最小下单量: ${minQty}`);
        console.log(`  步进量: ${lotFilter.stepSize}`);
      }

      const minNotional = symbolInfo.filters.find((f) => f.filterType === "MIN_NOTIONAL");
      if (minNotional) {
        console.log(`  最小名义价值: ${minNotional.notional || minNotional.minNotional} USDT`);
      }
    }
  }

  // 6. 设置杠杆
  console.log(`\n--- [5] 设置 ${SYMBOL} ${LEVERAGE}x 杠杆 ---`);
  const leverageRes = await changeLeverage(SYMBOL, LEVERAGE);
  if (leverageRes.success && leverageRes.data) {
    console.log(`  杠杆已设置: ${leverageRes.data.leverage}x`);
    console.log(`  最大名义价值: ${leverageRes.data.maxNotionalValue} USDT`);
  } else {
    log.error(`设置杠杆失败: ${leverageRes.error?.msg}`);
  }

  // 7. 尝试设置逐仓模式（多资产模式下不支持，跳过即可）
  console.log(`\n--- [6] 设置 ${SYMBOL} 逐仓模式 ---`);
  const marginRes = await changeMarginType(SYMBOL, "ISOLATED");
  if (marginRes.success) {
    console.log("  已设置为逐仓(ISOLATED)模式");
  } else {
    if (marginRes.error?.code === -4046) {
      console.log("  当前已经是逐仓模式，无需修改");
    } else if (marginRes.error?.code === -4168) {
      console.log("  多资产模式下不支持逐仓，将使用全仓(CROSSED)模式");
    } else {
      log.warn(`设置保证金模式: ${marginRes.error?.msg} (code: ${marginRes.error?.code})`);
    }
  }

  // 8. 计算下单数量 (用约 10 USDT 保证金，5x 杠杆 = 50 USDT 名义价值)
  console.log(`\n--- [7] 尝试市价做多 ${SYMBOL} ---`);
  const marginUsdt = 10; // 使用 10 USDT 保证金
  const notionalValue = marginUsdt * LEVERAGE; // 名义价值 = 保证金 * 杠杆
  let quantity = notionalValue / currentPrice;

  // 精度处理
  quantity = Math.floor(quantity * Math.pow(10, quantityPrecision)) / Math.pow(10, quantityPrecision);

  // 确保大于最小数量
  if (quantity < minQty) {
    quantity = minQty;
  }

  const actualNotional = quantity * currentPrice;
  const actualMargin = actualNotional / LEVERAGE;

  console.log(`  计划保证金: ${marginUsdt} USDT`);
  console.log(`  杠杆倍数: ${LEVERAGE}x`);
  console.log(`  下单数量: ${quantity} BNB`);
  console.log(`  名义价值: ~${actualNotional.toFixed(2)} USDT`);
  console.log(`  实际保证金: ~${actualMargin.toFixed(2)} USDT`);

  // 检查可用余额
  if (accountRes.success && accountRes.data) {
    const available = parseFloat(accountRes.data.availableBalance);
    if (available < actualMargin) {
      console.log(`\n  ⚠️  可用余额 ${available} USDT 不足以支付保证金 ${actualMargin.toFixed(2)} USDT`);
      console.log("  请先从现货划转资金到合约账户");
      return;
    }
  }

  // 执行市价买入（根据持仓模式选择参数）
  const positionSide = config.positionMode === "hedge" ? "LONG" : "BOTH";
  console.log(`\n  正在下单: ${SYMBOL} BUY MARKET quantity=${quantity} positionSide=${positionSide} (${config.positionMode}模式)`);
  const orderRes = await placeFuturesOrder({
    symbol: SYMBOL,
    side: "BUY",
    type: "MARKET",
    quantity,
    positionSide,
  });

  if (orderRes.success && orderRes.data) {
    const order = orderRes.data;
    console.log("  ✅ 下单成功!");
    console.log(`  订单ID: ${order.orderId}`);
    console.log(`  状态: ${order.status}`);
    console.log(`  成交数量: ${order.executedQty}`);
    console.log(`  成交金额: ${order.cumQuote} USDT`);
  } else {
    log.error(`下单失败: ${orderRes.error?.code} - ${orderRes.error?.msg}`);
    if (orderRes.error?.code === -2019) {
      console.log("  保证金不足，请划转更多资金");
    } else if (orderRes.error?.code === -4164) {
      console.log("  下单量不满足最小要求");
    }
  }

  // 9. 查看持仓
  console.log(`\n--- [8] 查看 ${SYMBOL} 持仓 ---`);
  const posRes = await getPositionRisk(SYMBOL);
  if (posRes.success && posRes.data) {
    for (const p of posRes.data) {
      if (parseFloat(p.positionAmt) !== 0) {
        console.log(`  ${p.symbol}`);
        console.log(`    持仓数量: ${p.positionAmt}`);
        console.log(`    开仓均价: ${p.entryPrice}`);
        console.log(`    标记价格: ${p.markPrice}`);
        console.log(`    未实现盈亏: ${p.unRealizedProfit} USDT`);
        console.log(`    强平价格: ${p.liquidationPrice}`);
        console.log(`    杠杆: ${p.leverage}x`);
        console.log(`    保证金模式: ${p.marginType}`);
      }
    }
  }

  console.log("\n" + "=".repeat(60));
  console.log("  测试完成！");
  console.log("  注意: 如果有持仓，可手动在币安平仓或运行平仓脚本");
  console.log("=".repeat(60));
}

main().catch((err) => {
  log.error(`Unhandled error: ${err.message}`);
  process.exit(1);
});
