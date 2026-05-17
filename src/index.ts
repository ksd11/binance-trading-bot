import { config, validateConfig } from "./utils/config";
import { createLogger } from "./utils/logger";
import { getServerTime, getTickerPrice } from "./api/market";
import { getAssetBalance } from "./api/trading";
import { GridStrategy } from "./strategy/grid-strategy";
import { RiskManager } from "./risk/risk-manager";
import { createMiniTickerStream, MiniTickerEvent } from "./websocket/stream";

const log = createLogger("Main");

class TradingBot {
  private strategy: GridStrategy | null = null;
  private riskManager: RiskManager;
  private isRunning: boolean = false;

  constructor() {
    this.riskManager = new RiskManager();
  }

  async start(): Promise<void> {
    log.info("========================================");
    log.info("  Binance Auto Trading Bot Starting...");
    log.info("========================================");

    // 1. 验证配置
    try {
      validateConfig();
    } catch (err) {
      log.error("Configuration error:", err instanceof Error ? err.message : err);
      process.exit(1);
    }

    log.info(`Symbol: ${config.symbol}`);
    log.info(`Strategy: ${config.strategyType}`);
    log.info(`Base URL: ${config.baseUrl}`);

    // 2. 测试 API 连通性
    log.info("Testing API connectivity...");
    const serverTime = await getServerTime();
    if (!serverTime) {
      log.error("Cannot connect to Binance API. Check your network/proxy settings.");
      process.exit(1);
    }

    const timeDiff = Date.now() - serverTime;
    log.info(`Server time synced. Local-server diff: ${timeDiff}ms`);
    if (Math.abs(timeDiff) > 5000) {
      log.warn("Time difference > 5s! Consider syncing your system clock.");
    }

    // 3. 检查账户余额
    log.info("Checking account balance...");
    const balance = await getAssetBalance(config.quoteAsset);
    if (balance) {
      log.info(`${config.quoteAsset} balance: free=${balance.free}, locked=${balance.locked}`);
    } else {
      log.error("Cannot fetch account balance. Check API key permissions.");
      process.exit(1);
    }

    // 4. 获取当前价格
    const ticker = await getTickerPrice(config.symbol);
    if (ticker) {
      log.info(`Current ${config.symbol} price: ${ticker.price}`);
    }

    // 5. 启动策略
    log.info("Initializing strategy...");
    this.strategy = new GridStrategy(config.symbol, this.riskManager);
    await this.strategy.start();

    // 6. 启动 WebSocket 实时行情
    this.startPriceStream();

    // 7. 注册优雅关闭
    this.registerShutdown();

    this.isRunning = true;
    log.info("Bot is running. Press Ctrl+C to stop.");
  }

  private startPriceStream(): void {
    const stream = createMiniTickerStream(config.symbol);

    stream.on("24hrMiniTicker", (event) => {
      const ticker = event as MiniTickerEvent;
      const price = parseFloat(ticker.c);
      this.strategy?.onPriceUpdate(price, ticker.E);
    });

    stream.connect();
    log.info(`Price stream connected for ${config.symbol}`);
  }

  private registerShutdown(): void {
    const shutdown = async (signal: string) => {
      if (!this.isRunning) return;
      this.isRunning = false;

      log.info(`\n${signal} received. Shutting down gracefully...`);

      try {
        await this.strategy?.stop();
        log.info("Strategy stopped");
      } catch (err) {
        log.error("Error during shutdown", err);
      }

      // 输出最终状态
      const status = this.riskManager.getStatus();
      log.info("Final status:", status);

      process.exit(0);
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  }
}

// 启动
const bot = new TradingBot();
bot.start().catch((err) => {
  log.error("Fatal error:", err);
  process.exit(1);
});
