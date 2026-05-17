import crypto from "crypto";

/**
 * Binance HMAC-SHA256 签名
 * 参考: https://developers.binance.com/docs/zh-CN/binance-spot-api-docs/rest-api/request-security
 */
export function createSignature(queryString: string, secretKey: string): string {
  return crypto
    .createHmac("sha256", secretKey)
    .update(queryString)
    .digest("hex");
}

/**
 * 将参数对象转为 URL 查询字符串
 */
export function buildQueryString(params: Record<string, string | number | boolean | undefined>): string {
  const entries = Object.entries(params)
    .filter(([_, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return entries.join("&");
}

/**
 * 为请求添加时间戳和签名
 */
export function signRequest(
  params: Record<string, string | number | boolean | undefined>,
  secretKey: string
): string {
  // 添加时间戳
  params.timestamp = Date.now();

  const queryString = buildQueryString(params);
  const signature = createSignature(queryString, secretKey);

  return `${queryString}&signature=${signature}`;
}
