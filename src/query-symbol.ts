/**
 * 查询"我踏马来了USDT"合约交易对的实际 symbol 名
 */
import { config } from "./utils/config";
import { getFuturesClient } from "./api/futures-client";

async function main() {
  const client = getFuturesClient();
  
  // 获取所有合约交易对
  const res = await client.publicGet<{ symbols: any[] }>("/fapi/v1/exchangeInfo");
  
  if (res.success && res.data) {
    // 搜索包含中文或"WTF"的symbol
    const matches = res.data.symbols.filter((s: any) => {
      const sym = s.symbol as string;
      // 搜索中文字符 或 包含 "踏马" 或 包含 meme 相关
      return sym.includes("踏马") || sym.includes("我踏") || sym.includes("来了") 
        || sym.includes("WTF") || sym.includes("MALA")
        || (s.baseAsset && (s.baseAsset.includes("踏马") || s.baseAsset.includes("我踏")));
    });

    if (matches.length > 0) {
      console.log("找到匹配交易对:");
      for (const m of matches) {
        console.log(`  symbol: "${m.symbol}"`);
        console.log(`  baseAsset: "${m.baseAsset}"`);
        console.log(`  quoteAsset: "${m.quoteAsset}"`);
        console.log(`  status: ${m.status}`);
        console.log(`  pricePrecision: ${m.pricePrecision}`);
        console.log(`  quantityPrecision: ${m.quantityPrecision}`);
        console.log(`  filters:`, JSON.stringify(m.filters, null, 2));
        console.log("---");
      }
    } else {
      console.log("未通过中文关键词找到, 尝试搜索所有带中文字符的symbol...");
      const chineseSymbols = res.data.symbols.filter((s: any) => {
        return /[\u4e00-\u9fff]/.test(s.symbol) || /[\u4e00-\u9fff]/.test(s.baseAsset || "");
      });
      console.log(`找到 ${chineseSymbols.length} 个含中文的交易对:`);
      for (const s of chineseSymbols) {
        console.log(`  ${s.symbol} (base: ${s.baseAsset}, status: ${s.status})`);
      }
    }

    // 也搜索一下总共有多少交易对
    console.log(`\n总交易对数: ${res.data.symbols.length}`);
  } else {
    console.log("查询失败:", res.error);
  }
}

main();
