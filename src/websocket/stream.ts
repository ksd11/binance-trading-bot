import WebSocket from "ws";
import { config } from "../utils/config";
import { createLogger } from "../utils/logger";

const log = createLogger("WebSocket");

export interface TradeEvent {
  e: "trade";
  E: number;      // 事件时间
  s: string;      // 交易对
  t: number;      // 交易ID
  p: string;      // 价格
  q: string;      // 数量
  T: number;      // 成交时间
  m: boolean;     // 是否是买方做市商
}

export interface KlineEvent {
  e: "kline";
  E: number;
  s: string;
  k: {
    t: number;    // 开盘时间
    T: number;    // 收盘时间
    s: string;    // 交易对
    i: string;    // 间隔
    o: string;    // 开盘价
    c: string;    // 收盘价
    h: string;    // 最高价
    l: string;    // 最低价
    v: string;    // 成交量
    x: boolean;   // 是否已收盘
  };
}

export interface DepthUpdateEvent {
  e: "depthUpdate";
  E: number;
  s: string;
  U: number;
  u: number;
  b: [string, string][];  // bids
  a: [string, string][];  // asks
}

export interface MiniTickerEvent {
  e: "24hrMiniTicker";
  E: number;
  s: string;
  c: string;    // 最新价格
  o: string;    // 开盘价
  h: string;    // 最高价
  l: string;    // 最低价
  v: string;    // 成交量(base)
  q: string;    // 成交额(quote)
}

export type StreamEvent = TradeEvent | KlineEvent | DepthUpdateEvent | MiniTickerEvent;
export type EventHandler = (event: StreamEvent) => void;

/**
 * Binance WebSocket 实时行情流
 */
export class BinanceWebSocket {
  private ws: WebSocket | null = null;
  private url: string;
  private streams: string[];
  private handlers: Map<string, EventHandler[]> = new Map();
  private reconnectAttempts: number = 0;
  private maxReconnectAttempts: number = 10;
  private reconnectDelay: number = 5000;
  private pingInterval: NodeJS.Timeout | null = null;
  private isAlive: boolean = false;

  constructor(streams: string[]) {
    this.streams = streams;
    // 组合流 URL: wss://stream.binance.com:9443/stream?streams=<stream1>/<stream2>
    const streamPath = streams.join("/");
    this.url = `${config.wsUrl}/stream?streams=${streamPath}`;
  }

  /**
   * 订阅事件
   */
  on(eventType: string, handler: EventHandler): void {
    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, []);
    }
    this.handlers.get(eventType)!.push(handler);
  }

  /**
   * 启动 WebSocket 连接
   */
  connect(): void {
    log.info(`Connecting to: ${this.url}`);

    const wsOptions: WebSocket.ClientOptions = {};
    if (config.useProxy && config.httpsProxy) {
      // WebSocket 通过代理需要 agent
      const { HttpsProxyAgent } = require("https-proxy-agent");
      wsOptions.agent = new HttpsProxyAgent(config.httpsProxy);
    }

    this.ws = new WebSocket(this.url, wsOptions);

    this.ws.on("open", () => {
      log.info("WebSocket connected");
      this.reconnectAttempts = 0;
      this.isAlive = true;
      this.startPingPong();
    });

    this.ws.on("message", (data: WebSocket.Data) => {
      try {
        const msg = JSON.parse(data.toString());
        // 组合流格式: { stream: "btcusdt@trade", data: {...} }
        if (msg.stream && msg.data) {
          this.dispatch(msg.data);
        } else {
          this.dispatch(msg);
        }
      } catch (err) {
        log.error("Failed to parse WS message", err);
      }
    });

    this.ws.on("pong", () => {
      this.isAlive = true;
    });

    this.ws.on("error", (err) => {
      log.error("WebSocket error", err.message);
    });

    this.ws.on("close", (code, reason) => {
      log.warn(`WebSocket closed: ${code} ${reason.toString()}`);
      this.stopPingPong();
      this.reconnect();
    });
  }

  /**
   * 断开连接
   */
  disconnect(): void {
    this.stopPingPong();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    log.info("WebSocket disconnected");
  }

  private dispatch(event: StreamEvent): void {
    const eventType = event.e;
    const handlers = this.handlers.get(eventType) || [];
    const allHandlers = this.handlers.get("*") || [];

    for (const handler of [...handlers, ...allHandlers]) {
      try {
        handler(event);
      } catch (err) {
        log.error("Event handler error", err);
      }
    }
  }

  private reconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      log.error("Max reconnection attempts reached, giving up");
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * this.reconnectAttempts;
    log.info(`Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);

    setTimeout(() => {
      this.connect();
    }, delay);
  }

  private startPingPong(): void {
    this.pingInterval = setInterval(() => {
      if (!this.isAlive) {
        log.warn("WebSocket ping timeout, reconnecting...");
        this.ws?.terminate();
        return;
      }
      this.isAlive = false;
      this.ws?.ping();
    }, 30000);
  }

  private stopPingPong(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }
}

// ============ 便捷工厂方法 ============

/**
 * 创建实时成交流
 */
export function createTradeStream(symbol: string): BinanceWebSocket {
  return new BinanceWebSocket([`${symbol.toLowerCase()}@trade`]);
}

/**
 * 创建 K 线流
 */
export function createKlineStream(symbol: string, interval: string): BinanceWebSocket {
  return new BinanceWebSocket([`${symbol.toLowerCase()}@kline_${interval}`]);
}

/**
 * 创建深度流 (增量更新)
 */
export function createDepthStream(symbol: string, levels: number = 20): BinanceWebSocket {
  return new BinanceWebSocket([`${symbol.toLowerCase()}@depth${levels}@100ms`]);
}

/**
 * 创建 miniTicker 流
 */
export function createMiniTickerStream(symbol: string): BinanceWebSocket {
  return new BinanceWebSocket([`${symbol.toLowerCase()}@miniTicker`]);
}

/**
 * 创建组合流 (多个流一个连接)
 */
export function createCombinedStream(streams: string[]): BinanceWebSocket {
  return new BinanceWebSocket(streams);
}
