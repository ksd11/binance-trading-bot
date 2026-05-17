import { config } from "../utils/config";
import { createLogger } from "../utils/logger";
import { getAssetBalance } from "../api/trading";

const log = createLogger("RiskManager");

export interface RiskCheck {
  passed: boolean;
  reason?: string;
}

export interface TradeRecord {
  time: number;
  side: "BUY" | "SELL";
  price: number;
  quantity: number;
  pnl?: number;  // 已实现盈亏
}

/**
 * 风控管理器
 * - 单笔限额检查
 * - 总仓位限额
 * - 日亏损熔断
 * - 止损/止盈检查
 */
export class RiskManager {
  private dailyPnl: number = 0;
  private trades: TradeRecord[] = [];
  private lastResetDate: string = "";
  private currentPosition: number = 0;  // 当前持仓 (base asset)
  private avgEntryPrice: number = 0;

  constructor() {
    this.resetDaily();
  }

  /**
   * 下单前风控检查
   */
  checkOrder(side: "BUY" | "SELL", price: number, quantity: number): RiskCheck {
    const orderValue = price * quantity;

    // 1. 单笔限额检查
    if (orderValue > config.risk.maxSingleOrderUsdt) {
      return {
        passed: false,
        reason: `Single order value ${orderValue.toFixed(2)} USDT exceeds limit ${config.risk.maxSingleOrderUsdt} USDT`,
      };
    }

    // 2. 总仓位检查 (只对买入检查)
    if (side === "BUY") {
      const newPositionValue = (this.currentPosition + quantity) * price;
      if (newPositionValue > config.risk.maxPositionUsdt) {
        return {
          passed: false,
          reason: `Position value ${newPositionValue.toFixed(2)} USDT would exceed limit ${config.risk.maxPositionUsdt} USDT`,
        };
      }
    }

    // 3. 日亏损熔断
    if (this.dailyPnl < -config.risk.maxDailyLossUsdt) {
      return {
        passed: false,
        reason: `Daily loss ${this.dailyPnl.toFixed(2)} USDT exceeds limit -${config.risk.maxDailyLossUsdt} USDT. Trading halted.`,
      };
    }

    return { passed: true };
  }

  /**
   * 检查是否需要止损
   */
  checkStopLoss(currentPrice: number): boolean {
    if (this.currentPosition <= 0 || this.avgEntryPrice <= 0) return false;

    const lossPercent = ((this.avgEntryPrice - currentPrice) / this.avgEntryPrice) * 100;
    if (lossPercent >= config.risk.stopLossPercent) {
      log.warn(`Stop-loss triggered! Loss: ${lossPercent.toFixed(2)}% (entry: ${this.avgEntryPrice}, current: ${currentPrice})`);
      return true;
    }
    return false;
  }

  /**
   * 检查是否达到止盈
   */
  checkTakeProfit(currentPrice: number): boolean {
    if (this.currentPosition <= 0 || this.avgEntryPrice <= 0) return false;

    const profitPercent = ((currentPrice - this.avgEntryPrice) / this.avgEntryPrice) * 100;
    if (profitPercent >= config.risk.takeProfitPercent) {
      log.info(`Take-profit triggered! Profit: ${profitPercent.toFixed(2)}% (entry: ${this.avgEntryPrice}, current: ${currentPrice})`);
      return true;
    }
    return false;
  }

  /**
   * 记录成交
   */
  recordTrade(side: "BUY" | "SELL", price: number, quantity: number): void {
    if (side === "BUY") {
      // 更新均价
      const totalCost = this.avgEntryPrice * this.currentPosition + price * quantity;
      this.currentPosition += quantity;
      this.avgEntryPrice = this.currentPosition > 0 ? totalCost / this.currentPosition : 0;
    } else {
      // 计算盈亏
      const pnl = (price - this.avgEntryPrice) * quantity;
      this.dailyPnl += pnl;
      this.currentPosition -= quantity;

      if (this.currentPosition <= 0) {
        this.currentPosition = 0;
        this.avgEntryPrice = 0;
      }

      this.trades.push({ time: Date.now(), side, price, quantity, pnl });
      log.info(`Trade recorded: SELL ${quantity} @ ${price}, PnL: ${pnl.toFixed(4)} USDT`);
    }

    this.trades.push({ time: Date.now(), side, price, quantity });
  }

  /**
   * 获取当前状态
   */
  getStatus(): {
    position: number;
    avgEntryPrice: number;
    dailyPnl: number;
    tradesCount: number;
    isHalted: boolean;
  } {
    return {
      position: this.currentPosition,
      avgEntryPrice: this.avgEntryPrice,
      dailyPnl: this.dailyPnl,
      tradesCount: this.trades.length,
      isHalted: this.dailyPnl < -config.risk.maxDailyLossUsdt,
    };
  }

  /**
   * 检查并执行日重置
   */
  resetDaily(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.lastResetDate) {
      if (this.lastResetDate) {
        log.info(`Daily reset. Previous day PnL: ${this.dailyPnl.toFixed(4)} USDT, Trades: ${this.trades.length}`);
      }
      this.dailyPnl = 0;
      this.trades = [];
      this.lastResetDate = today;
    }
  }

  /**
   * 异步检查账户余额
   */
  async checkBalance(minUsdt: number = 10): Promise<boolean> {
    const balance = await getAssetBalance(config.quoteAsset);
    if (!balance) {
      log.error("Cannot check balance");
      return false;
    }

    if (balance.free < minUsdt) {
      log.warn(`Insufficient balance: ${balance.free.toFixed(2)} ${config.quoteAsset} (min: ${minUsdt})`);
      return false;
    }

    return true;
  }
}
