import { BaseStrategy } from "./base-strategy";
import { RiskManager } from "../risk/risk-manager";
import { placeLimitOrder, cancelOrder, getOpenOrders, OrderSide, OpenOrder } from "../api/trading";
import { getTickerPrice, getSymbolRules } from "../api/market";
import { config } from "../utils/config";
import { createLogger } from "../utils/logger";

const log = createLogger("GridStrategy");

interface GridLevel {
  price: number;
  side: OrderSide;
  orderId?: number;
  status: "pending" | "placed" | "filled";
}

/**
 * 网格交易策略
 *
 * 核心思想：
 * 1. 在设定的价格区间内均匀布置买卖网格
 * 2. 当前价格以下放买单，以上放卖单
 * 3. 买单成交后在上一格放卖单，卖单成交后在下一格放买单
 * 4. 每格利润 = 网格间距 × 数量
 *
 * 适合震荡行情，在趋势行情中可能亏损
 */
export class GridStrategy extends BaseStrategy {
  private gridLevels: GridLevel[] = [];
  private lowerPrice: number;
  private upperPrice: number;
  private levels: number;
  private quantity: string;
  private gridSpacing: number;
  private pricePrecision: number = 2;
  private quantityPrecision: number = 5;
  private tickSize: string = "0.01";
  private checkInterval: NodeJS.Timeout | null = null;

  constructor(symbol: string, riskManager: RiskManager) {
    super(symbol, riskManager);
    this.lowerPrice = config.grid.lowerPrice;
    this.upperPrice = config.grid.upperPrice;
    this.levels = config.grid.levels;
    this.quantity = config.grid.quantity.toString();
    this.gridSpacing = (this.upperPrice - this.lowerPrice) / this.levels;
  }

  async start(): Promise<void> {
    log.info("Starting Grid Strategy", {
      symbol: this.symbol,
      lower: this.lowerPrice,
      upper: this.upperPrice,
      levels: this.levels,
      spacing: this.gridSpacing.toFixed(2),
      quantity: this.quantity,
    });

    // 获取交易对精度规则
    const rules = await getSymbolRules(this.symbol);
    if (rules) {
      this.pricePrecision = this.getPrecisionFromStep(rules.tickSize);
      this.quantityPrecision = this.getPrecisionFromStep(rules.stepSize);
      this.tickSize = rules.tickSize;
      log.info(`Symbol rules: pricePrecision=${this.pricePrecision}, qtyPrecision=${this.quantityPrecision}`);
    }

    // 获取当前价格
    const ticker = await getTickerPrice(this.symbol);
    if (!ticker) {
      throw new Error(`Cannot get current price for ${this.symbol}`);
    }
    const currentPrice = parseFloat(ticker.price);
    log.info(`Current price: ${currentPrice}`);

    // 初始化网格
    this.initializeGrid(currentPrice);

    // 布置网格订单
    await this.placeGridOrders();

    // 启动定期检查
    this.isRunning = true;
    this.checkInterval = setInterval(() => this.checkAndRefill(), 30000);

    log.info(`Grid strategy started with ${this.gridLevels.length} levels`);
  }

  async stop(): Promise<void> {
    this.isRunning = false;

    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }

    // 撤销所有网格订单
    for (const level of this.gridLevels) {
      if (level.orderId && level.status === "placed") {
        await cancelOrder(this.symbol, level.orderId);
      }
    }

    log.info("Grid strategy stopped");
  }

  async onPriceUpdate(price: number, timestamp: number): Promise<void> {
    // 风控检查
    this.riskManager.resetDaily();

    if (this.riskManager.checkStopLoss(price)) {
      log.warn("Stop loss triggered, stopping strategy");
      await this.stop();
      return;
    }
  }

  getStatus(): Record<string, unknown> {
    const placedOrders = this.gridLevels.filter((l) => l.status === "placed").length;
    const filledOrders = this.gridLevels.filter((l) => l.status === "filled").length;

    return {
      strategy: "grid",
      symbol: this.symbol,
      isRunning: this.isRunning,
      lowerPrice: this.lowerPrice,
      upperPrice: this.upperPrice,
      gridSpacing: this.gridSpacing,
      totalLevels: this.gridLevels.length,
      placedOrders,
      filledOrders,
      riskStatus: this.riskManager.getStatus(),
    };
  }

  // ============ 私有方法 ============

  /**
   * 初始化网格价位
   */
  private initializeGrid(currentPrice: number): void {
    this.gridLevels = [];

    for (let i = 0; i <= this.levels; i++) {
      const price = this.lowerPrice + i * this.gridSpacing;
      const roundedPrice = this.roundToTickSize(price);

      const side: OrderSide = roundedPrice < currentPrice ? "BUY" : "SELL";

      this.gridLevels.push({
        price: roundedPrice,
        side,
        status: "pending",
      });
    }

    log.info(`Grid initialized: ${this.gridLevels.filter(l => l.side === "BUY").length} buys, ${this.gridLevels.filter(l => l.side === "SELL").length} sells`);
  }

  /**
   * 布置所有网格订单
   */
  private async placeGridOrders(): Promise<void> {
    for (const level of this.gridLevels) {
      if (level.status !== "pending") continue;

      // 风控检查
      const check = this.riskManager.checkOrder(level.side, level.price, parseFloat(this.quantity));
      if (!check.passed) {
        log.warn(`Risk check failed for ${level.side} @ ${level.price}: ${check.reason}`);
        continue;
      }

      const priceStr = level.price.toFixed(this.pricePrecision);
      const order = await placeLimitOrder(
        this.symbol,
        level.side,
        this.quantity,
        priceStr
      );

      if (order) {
        level.orderId = order.orderId;
        level.status = "placed";
        log.debug(`Grid order placed: ${level.side} @ ${priceStr}, orderId=${order.orderId}`);
      }

      // 避免频率限制
      await this.sleep(200);
    }
  }

  /**
   * 定期检查订单状态并补单
   */
  private async checkAndRefill(): Promise<void> {
    if (!this.isRunning) return;

    try {
      const openOrders = await getOpenOrders(this.symbol);
      const openOrderIds = new Set(openOrders.map((o) => o.orderId));

      let filledCount = 0;

      for (const level of this.gridLevels) {
        if (level.status === "placed" && level.orderId && !openOrderIds.has(level.orderId)) {
          // 订单不在 openOrders 中 → 已成交或已撤销
          level.status = "filled";
          filledCount++;

          // 记录成交
          this.riskManager.recordTrade(level.side, level.price, parseFloat(this.quantity));

          // 反向补单
          await this.placeReverseOrder(level);
        }
      }

      if (filledCount > 0) {
        log.info(`${filledCount} grid orders filled, reverse orders placed`);
      }
    } catch (err) {
      log.error("Check and refill error", err);
    }
  }

  /**
   * 成交后反向补单
   */
  private async placeReverseOrder(filledLevel: GridLevel): Promise<void> {
    const reverseSide: OrderSide = filledLevel.side === "BUY" ? "SELL" : "BUY";
    const reversePrice = filledLevel.side === "BUY"
      ? filledLevel.price + this.gridSpacing
      : filledLevel.price - this.gridSpacing;

    const roundedPrice = this.roundToTickSize(reversePrice);

    // 检查是否在区间内
    if (roundedPrice < this.lowerPrice || roundedPrice > this.upperPrice) {
      log.debug(`Reverse price ${roundedPrice} out of grid range, skipping`);
      return;
    }

    // 风控检查
    const check = this.riskManager.checkOrder(reverseSide, roundedPrice, parseFloat(this.quantity));
    if (!check.passed) {
      log.warn(`Risk check failed for reverse: ${check.reason}`);
      return;
    }

    const priceStr = roundedPrice.toFixed(this.pricePrecision);
    const order = await placeLimitOrder(this.symbol, reverseSide, this.quantity, priceStr);

    if (order) {
      // 更新网格
      filledLevel.price = roundedPrice;
      filledLevel.side = reverseSide;
      filledLevel.orderId = order.orderId;
      filledLevel.status = "placed";
      log.info(`Reverse order: ${reverseSide} @ ${priceStr}`);
    }
  }

  private roundToTickSize(price: number): number {
    const tick = parseFloat(this.tickSize);
    return Math.round(price / tick) * tick;
  }

  private getPrecisionFromStep(step: string): number {
    const parts = step.split(".");
    if (parts.length < 2) return 0;
    return parts[1].replace(/0+$/, "").length;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
