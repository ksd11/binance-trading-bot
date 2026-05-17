import { RiskManager } from "../risk/risk-manager";

/**
 * 策略基类
 */
export abstract class BaseStrategy {
  protected riskManager: RiskManager;
  protected isRunning: boolean = false;
  protected symbol: string;

  constructor(symbol: string, riskManager: RiskManager) {
    this.symbol = symbol;
    this.riskManager = riskManager;
  }

  /**
   * 启动策略
   */
  abstract start(): Promise<void>;

  /**
   * 停止策略
   */
  abstract stop(): Promise<void>;

  /**
   * 处理价格更新
   */
  abstract onPriceUpdate(price: number, timestamp: number): Promise<void>;

  /**
   * 获取策略状态
   */
  abstract getStatus(): Record<string, unknown>;
}
