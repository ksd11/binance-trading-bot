/**
 * Dashboard Server
 * HTTP 提供前端页面 + WebSocket 推送实时状态
 */
import { createServer, IncomingMessage, ServerResponse } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { readFileSync } from "fs";
import { join } from "path";

export interface DashboardState {
  // 策略状态
  status: "running" | "paused" | "stopped";
  symbol: string;
  leverage: number;

  // 持仓
  hasPosition: boolean;
  positionSide: "LONG" | "SHORT" | null;
  positionQty: number;
  entryPrice: number;
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  takeProfitPrice: number;

  // 统计
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  totalPnl: number;
  winRate: number;

  // 余额
  availableBalance: number;

  // 运行信息
  runCount: number;
  lastSignal: string;
  lastSignalTime: string;
  startTime: string;
  uptime: string;
}

export interface LogEntry {
  time: string;
  level: "info" | "warn" | "error" | "trade" | "signal";
  message: string;
}

export interface TradeRecord {
  id: number;
  time: string;
  side: "LONG" | "SHORT";
  quantity: number;
  entryPrice: number;
  exitPrice: number | null;
  pnl: number | null;
  status: "open" | "closed" | "sl" | "tp";
}

export type DashboardCommand = "pause" | "resume" | "close_all";

type CommandHandler = (cmd: DashboardCommand) => Promise<void>;

export class DashboardServer {
  private httpServer: ReturnType<typeof createServer>;
  private wss: WebSocketServer;
  private clients: Set<WebSocket> = new Set();
  private state: DashboardState;
  private logs: LogEntry[] = [];
  private trades: TradeRecord[] = [];
  private commandHandler: CommandHandler | null = null;
  private port: number;
  private startTime: Date;
  private pushInterval: ReturnType<typeof setInterval> | null = null;

  constructor(port: number = 3456) {
    this.port = port;
    this.startTime = new Date();

    this.state = {
      status: "running",
      symbol: "",
      leverage: 0,
      hasPosition: false,
      positionSide: null,
      positionQty: 0,
      entryPrice: 0,
      currentPrice: 0,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      stopLossPrice: 0,
      takeProfitPrice: 0,
      totalTrades: 0,
      winTrades: 0,
      lossTrades: 0,
      totalPnl: 0,
      winRate: 0,
      availableBalance: 0,
      runCount: 0,
      lastSignal: "等待中...",
      lastSignalTime: "-",
      startTime: this.startTime.toLocaleString("zh-CN"),
      uptime: "0s",
    };

    // HTTP Server
    this.httpServer = createServer(this.handleHTTP.bind(this));

    // WebSocket Server
    this.wss = new WebSocketServer({ server: this.httpServer });
    this.wss.on("connection", (ws) => {
      this.clients.add(ws);
      // 发送当前状态
      ws.send(JSON.stringify({ type: "state", data: this.state }));
      ws.send(JSON.stringify({ type: "logs", data: this.logs.slice(-100) }));
      ws.send(JSON.stringify({ type: "trades", data: this.trades }));

      ws.on("message", async (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "command" && this.commandHandler) {
            await this.commandHandler(msg.command as DashboardCommand);
          }
        } catch (e) {
          // ignore
        }
      });

      ws.on("close", () => {
        this.clients.delete(ws);
      });
    });
  }

  private handleHTTP(req: IncomingMessage, res: ServerResponse) {
    if (req.url === "/" || req.url === "/index.html") {
      try {
        const html = readFileSync(join(__dirname, "index.html"), "utf-8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
      } catch (e) {
        res.writeHead(500);
        res.end("Error loading dashboard");
      }
    } else if (req.url === "/api/state") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.state));
    } else {
      res.writeHead(404);
      res.end("Not Found");
    }
  }

  onCommand(handler: CommandHandler) {
    this.commandHandler = handler;
  }

  updateState(partial: Partial<DashboardState>) {
    Object.assign(this.state, partial);
    // uptime 在 pushState 中计算
  }

  /** 每 1 秒自动推送一次完整状态（含 uptime 更新） */
  private pushState() {
    const elapsed = Date.now() - this.startTime.getTime();
    const hours = Math.floor(elapsed / 3600000);
    const mins = Math.floor((elapsed % 3600000) / 60000);
    const secs = Math.floor((elapsed % 60000) / 1000);
    this.state.uptime = hours > 0 ? `${hours}h ${mins}m` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

    this.broadcast({ type: "state", data: this.state });
  }

  addLog(level: LogEntry["level"], message: string) {
    const entry: LogEntry = {
      time: new Date().toLocaleTimeString("zh-CN"),
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 500) this.logs = this.logs.slice(-300);
    this.broadcast({ type: "log", data: entry });
  }

  addTrade(trade: TradeRecord) {
    this.trades.push(trade);
    this.broadcast({ type: "trade", data: trade });
  }

  updateTrade(id: number, update: Partial<TradeRecord>) {
    const trade = this.trades.find((t) => t.id === id);
    if (trade) {
      Object.assign(trade, update);
      this.broadcast({ type: "trade_update", data: { id, ...update } });
    }
  }

  private broadcast(msg: object) {
    const data = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  async start(): Promise<void> {
    return new Promise((resolve) => {
      this.httpServer.listen(this.port, () => {
        console.log(`\n  🌐 Dashboard: http://localhost:${this.port}`);
        console.log(`     浏览器打开上面链接查看实时状态\n`);
        // 每 1 秒推送一次状态到所有客户端
        this.pushInterval = setInterval(() => this.pushState(), 1000);
        resolve();
      });
    });
  }

  stop() {
    if (this.pushInterval) {
      clearInterval(this.pushInterval);
      this.pushInterval = null;
    }
    this.wss.close();
    this.httpServer.close();
  }
}
