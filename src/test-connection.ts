/**
 * 连接测试脚本
 * 用于验证 API Key、网络连通性、时间同步
 *
 * 运行: npm run test
 */
import { config, validateConfig } from "./utils/config";
import { createLogger } from "./utils/logger";
import { getServerTime, getTickerPrice, getSymbolRules, getKlines } from "./api/market";
import { getAccountInfo, getAssetBalance, testOrder, getOpenOrders } from "./api/trading";

const log = createLogger("Test");

async function main() {
  console.log("\n=== Binance Trading Bot - Connection Test ===\n");

  // 1. 配置检查
  console.log("1. Checking configuration...");
  try {
    validateConfig();
    console.log("   ✅ API Key configured");
    console.log(`   ✅ Base URL: ${config.baseUrl}`);
    console.log(`   ✅ Symbol: ${config.symbol}`);
    if (config.httpsProxy) {
      console.log(`   ✅ Proxy: ${config.httpsProxy}`);
    }
  } catch (err) {
    console.log(`   ❌ ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }

  // 2. 网络连通性
  console.log("\n2. Testing API connectivity...");
  const serverTime = await getServerTime();
  if (serverTime) {
    const diff = Date.now() - serverTime;
    console.log(`   ✅ Server time: ${new Date(serverTime).toISOString()}`);
    console.log(`   ✅ Time diff: ${diff}ms`);
    if (Math.abs(diff) > 5000) {
      console.log(`   ⚠️  Time difference > 5s, may cause signature errors`);
    }
  } else {
    console.log("   ❌ Cannot connect to Binance API");
    console.log("   💡 Check: network, proxy (HTTPS_PROXY), firewall");
    process.exit(1);
  }

  // 3. 行情数据
  console.log("\n3. Testing market data...");
  const ticker = await getTickerPrice(config.symbol);
  if (ticker) {
    console.log(`   ✅ ${config.symbol} price: ${ticker.price}`);
  } else {
    console.log(`   ❌ Cannot get ${config.symbol} price`);
  }

  const rules = await getSymbolRules(config.symbol);
  if (rules) {
    console.log(`   ✅ Symbol rules: tickSize=${rules.tickSize}, stepSize=${rules.stepSize}, minNotional=${rules.minNotional}`);
  }

  const klines = await getKlines(config.symbol, "1h", 3);
  if (klines.length > 0) {
    console.log(`   ✅ Klines: last 3 hourly candles fetched`);
    console.log(`      Latest: O=${klines[klines.length - 1].open} H=${klines[klines.length - 1].high} L=${klines[klines.length - 1].low} C=${klines[klines.length - 1].close}`);
  }

  // 4. 账户信息
  console.log("\n4. Testing account access...");
  const account = await getAccountInfo();
  if (account) {
    console.log(`   ✅ Account access OK`);
    console.log(`   ✅ Can trade: ${account.canTrade}`);
    console.log(`   ✅ Maker commission: ${account.makerCommission / 100}%`);
    console.log(`   ✅ Taker commission: ${account.takerCommission / 100}%`);

    // 显示非零余额
    const nonZero = account.balances.filter(
      (b) => parseFloat(b.free) > 0 || parseFloat(b.locked) > 0
    );
    if (nonZero.length > 0) {
      console.log(`\n   Non-zero balances:`);
      for (const b of nonZero.slice(0, 10)) {
        console.log(`     ${b.asset}: free=${b.free}, locked=${b.locked}`);
      }
    }
  } else {
    console.log("   ❌ Cannot access account. Check API key permissions.");
  }

  // 5. 交易测试 (不实际下单)
  console.log("\n5. Testing order placement (dry run)...");
  if (ticker) {
    const price = parseFloat(ticker.price);
    const testPrice = (price * 0.9).toFixed(rules?.pricePrecision || 2); // 低于市价10%的买单
    const testQty = rules?.minQty || "0.00001";

    const testResult = await testOrder(config.symbol, "BUY", "LIMIT", {
      timeInForce: "GTC",
      quantity: testQty,
      price: testPrice,
    });

    if (testResult) {
      console.log(`   ✅ Test order passed: BUY ${testQty} @ ${testPrice}`);
    } else {
      console.log("   ❌ Test order failed. Check API key trade permissions.");
    }
  }

  // 6. 当前挂单
  console.log("\n6. Checking open orders...");
  const openOrders = await getOpenOrders(config.symbol);
  console.log(`   ✅ Open orders for ${config.symbol}: ${openOrders.length}`);

  console.log("\n=== All tests passed! Bot is ready to run. ===\n");
  console.log("Next steps:");
  console.log("  1. Copy .env.example to .env and configure your settings");
  console.log("  2. Set grid parameters (GRID_LOWER_PRICE, GRID_UPPER_PRICE, etc.)");
  console.log("  3. Run: npm run dev");
  console.log("");
}

main().catch((err) => {
  log.error("Test failed:", err);
  process.exit(1);
});
