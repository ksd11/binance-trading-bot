import { getOrder, OpenOrder, OrderStatus } from "../api/trading";
import { createLogger } from "../utils/logger";

const log = createLogger("OrderTracker");

export interface TrackedOrder {
  orderId: number;
  symbol: string;
  side: "BUY" | "SELL";
  price: string;
  quantity: string;
  status: OrderStatus;
  placedAt: number;
  filledAt?: number;
  canceledAt?: number;
}

/**
 * 订单追踪器
 * 维护活跃订单列表，轮询检查状态变化
 */
export class OrderTracker {
  private orders: Map<number, TrackedOrder> = new Map();
  private pollInterval: NodeJS.Timeout | null = null;
  private onFilled?: (order: TrackedOrder) => void;
  private onCanceled?: (order: TrackedOrder) => void;

  constructor(options?: {
    onFilled?: (order: TrackedOrder) => void;
    onCanceled?: (order: TrackedOrder) => void;
  }) {
    this.onFilled = options?.onFilled;
    this.onCanceled = options?.onCanceled;
  }

  /**
   * 添加跟踪订单
   */
  track(order: TrackedOrder): void {
    this.orders.set(order.orderId, order);
    log.debug(`Tracking order #${order.orderId}: ${order.side} ${order.quantity} @ ${order.price}`);
  }

  /**
   * 移除跟踪
   */
  untrack(orderId: number): void {
    this.orders.delete(orderId);
  }

  /**
   * 获取所有活跃订单
   */
  getActiveOrders(): TrackedOrder[] {
    return Array.from(this.orders.values()).filter(
      (o) => o.status === "NEW" || o.status === "PARTIALLY_FILLED"
    );
  }

  /**
   * 启动轮询
   */
  startPolling(intervalMs: number = 5000): void {
    this.pollInterval = setInterval(() => this.pollOrders(), intervalMs);
    log.info(`Order polling started (every ${intervalMs}ms)`);
  }

  /**
   * 停止轮询
   */
  stopPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    log.info("Order polling stopped");
  }

  /**
   * 轮询检查所有活跃订单状态
   */
  private async pollOrders(): Promise<void> {
    const activeOrders = this.getActiveOrders();

    for (const tracked of activeOrders) {
      try {
        const current = await getOrder(tracked.symbol, tracked.orderId);
        if (!current) continue;

        if (current.status !== tracked.status) {
          log.info(`Order #${tracked.orderId} status changed: ${tracked.status} → ${current.status}`);
          tracked.status = current.status;

          if (current.status === "FILLED") {
            tracked.filledAt = Date.now();
            this.onFilled?.(tracked);
          } else if (current.status === "CANCELED" || current.status === "EXPIRED") {
            tracked.canceledAt = Date.now();
            this.onCanceled?.(tracked);
          }
        }
      } catch (err) {
        log.error(`Failed to poll order #${tracked.orderId}`, err);
      }
    }
  }

  /**
   * 获取统计信息
   */
  getStats(): { total: number; active: number; filled: number; canceled: number } {
    const all = Array.from(this.orders.values());
    return {
      total: all.length,
      active: all.filter((o) => o.status === "NEW" || o.status === "PARTIALLY_FILLED").length,
      filled: all.filter((o) => o.status === "FILLED").length,
      canceled: all.filter((o) => o.status === "CANCELED" || o.status === "EXPIRED").length,
    };
  }
}
