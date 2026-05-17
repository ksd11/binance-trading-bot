import { ProxyAgent } from "undici";
import { config } from "../utils/config";
import { createLogger } from "../utils/logger";
import { signRequest, buildQueryString } from "./signature";

const log = createLogger("FuturesClient");

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: { code: number; msg: string };
}

/**
 * Binance USDT-M Futures REST API 客户端
 * Base URL: https://fapi.binance.com
 */
export class FuturesClient {
  private apiKey: string;
  private secretKey: string;
  private baseUrl: string;
  private dispatcher?: ProxyAgent;

  constructor() {
    this.apiKey = config.apiKey;
    this.secretKey = config.secretKey;
    this.baseUrl = config.futuresBaseUrl || "https://fapi.binance.com";

    if (config.useProxy && config.httpsProxy) {
      this.dispatcher = new ProxyAgent(config.httpsProxy);
      log.info(`Futures proxy configured: ${config.httpsProxy}`);
    }
  }

  /** 公开接口 (无需签名) */
  async publicGet<T>(endpoint: string, params?: Record<string, string | number | boolean | undefined>): Promise<ApiResponse<T>> {
    const queryString = params ? buildQueryString(params) : "";
    const url = `${this.baseUrl}${endpoint}${queryString ? "?" + queryString : ""}`;
    return this.request<T>("GET", url, false);
  }

  /** 签名 GET 请求 */
  async signedGet<T>(endpoint: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<ApiResponse<T>> {
    const signedQuery = signRequest(params, this.secretKey);
    const url = `${this.baseUrl}${endpoint}?${signedQuery}`;
    return this.request<T>("GET", url, true);
  }

  /** 签名 POST 请求 */
  async signedPost<T>(endpoint: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<ApiResponse<T>> {
    const signedQuery = signRequest(params, this.secretKey);
    const url = `${this.baseUrl}${endpoint}?${signedQuery}`;
    return this.request<T>("POST", url, true);
  }

  /** 签名 DELETE 请求 */
  async signedDelete<T>(endpoint: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<ApiResponse<T>> {
    const signedQuery = signRequest(params, this.secretKey);
    const url = `${this.baseUrl}${endpoint}?${signedQuery}`;
    return this.request<T>("DELETE", url, true);
  }

  /** 签名 PUT 请求 */
  async signedPut<T>(endpoint: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<ApiResponse<T>> {
    const signedQuery = signRequest(params, this.secretKey);
    const url = `${this.baseUrl}${endpoint}?${signedQuery}`;
    return this.request<T>("PUT", url, true);
  }

  private async request<T>(method: string, url: string, signed: boolean): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
    };

    if (signed) {
      headers["X-MBX-APIKEY"] = this.apiKey;
    }

    const fetchOptions: RequestInit & { dispatcher?: ProxyAgent } = {
      method,
      headers,
    };

    if (this.dispatcher) {
      fetchOptions.dispatcher = this.dispatcher;
    }

    try {
      log.debug(`[Futures] ${method} ${url}`);

      const response = await fetch(url, fetchOptions as RequestInit);
      const data = await response.json() as T & { code?: number; msg?: string };

      if (!response.ok || (data as any).code) {
        const errorCode = (data as any).code || response.status;
        const errorMsg = (data as any).msg || response.statusText;
        log.error(`[Futures] API Error: ${errorCode} - ${errorMsg}`);
        return { success: false, error: { code: errorCode, msg: errorMsg } };
      }

      return { success: true, data: data as T };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log.error(`[Futures] Request failed: ${errorMsg}`);
      return { success: false, error: { code: -1, msg: errorMsg } };
    }
  }
}

// 单例
let futuresClientInstance: FuturesClient | null = null;

export function getFuturesClient(): FuturesClient {
  if (!futuresClientInstance) {
    futuresClientInstance = new FuturesClient();
  }
  return futuresClientInstance;
}
