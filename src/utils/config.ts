import dotenv from "dotenv";
import path from "path";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

export const config = {
  // API
  apiKey: process.env.BINANCE_API_KEY || "",
  secretKey: process.env.BINANCE_SECRET_KEY || "",
  baseUrl: process.env.BINANCE_BASE_URL || "https://api.binance.com",
  futuresBaseUrl: process.env.BINANCE_FUTURES_BASE_URL || "https://fapi.binance.com",
  wsUrl: process.env.BINANCE_WS_URL || "wss://stream.binance.com:9443",
  futuresWsUrl: process.env.BINANCE_FUTURES_WS_URL || "wss://fstream.binance.com",

  // Proxy (可选，设置 USE_PROXY=true 且配置 HTTPS_PROXY 才启用)
  useProxy: process.env.USE_PROXY === "true",
  httpsProxy: process.env.HTTPS_PROXY || "",

  // Trading
  symbol: process.env.TRADING_SYMBOL || "BTCUSDT",
  quoteAsset: process.env.TRADING_QUOTE_ASSET || "USDT",
  baseAsset: process.env.TRADING_BASE_ASSET || "BTC",

  // Strategy
  strategyType: process.env.STRATEGY_TYPE || "grid",
  grid: {
    lowerPrice: parseFloat(process.env.GRID_LOWER_PRICE || "60000"),
    upperPrice: parseFloat(process.env.GRID_UPPER_PRICE || "70000"),
    levels: parseInt(process.env.GRID_LEVELS || "10"),
    quantity: parseFloat(process.env.GRID_QUANTITY || "0.001"),
  },

  // Risk
  risk: {
    maxPositionUsdt: parseFloat(process.env.MAX_POSITION_USDT || "1000"),
    maxSingleOrderUsdt: parseFloat(process.env.MAX_SINGLE_ORDER_USDT || "100"),
    maxDailyLossUsdt: parseFloat(process.env.MAX_DAILY_LOSS_USDT || "50"),
    stopLossPercent: parseFloat(process.env.STOP_LOSS_PERCENT || "2"),
    takeProfitPercent: parseFloat(process.env.TAKE_PROFIT_PERCENT || "3"),
  },

  // Position mode: "hedge" (双向) or "oneway" (单向)
  positionMode: (process.env.POSITION_MODE || "oneway") as "hedge" | "oneway",

  // Log
  logLevel: process.env.LOG_LEVEL || "info",
};

export function validateConfig(): void {
  if (!config.apiKey || config.apiKey === "your_api_key_here") {
    throw new Error("BINANCE_API_KEY is not configured in .env");
  }
  if (!config.secretKey || config.secretKey === "your_secret_key_here") {
    throw new Error("BINANCE_SECRET_KEY is not configured in .env");
  }
  if (!config.symbol) {
    throw new Error("TRADING_SYMBOL is not configured");
  }
}
