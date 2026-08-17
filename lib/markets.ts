/**
 * Market data. Both sources are keyless public endpoints:
 *   crypto -> Binance REST klines (+ a browser WebSocket for live bars)
 *   stocks -> Yahoo Finance chart API (delayed, polled)
 *
 * Yahoo blocks cross-origin browser requests, so every fetch here runs
 * server-side behind /api/candles.
 */

import type { Candle } from "./indicators";

export type Market = "crypto" | "stock";
export type Timeframe = "15m" | "1h" | "4h" | "1d";

/** Grouping for the picker. `market` still decides which data source is used. */
export type Group = "S&P 500" | "Stocks" | "Forex" | "Crypto" | "Commodities";

export type Instrument = {
  symbol: string; // exchange symbol used for data fetching
  label: string; // what a human calls it
  market: Market;
  group: Group;
  /** Shown under the label in the picker. */
  note?: string;
};

export const UNIVERSE: Instrument[] = [
  // The benchmark everything else is judged against.
  { symbol: "^GSPC", label: "S&P 500", market: "stock", group: "S&P 500", note: "US large cap index" },

  { symbol: "NVDA", label: "NVIDIA", market: "stock", group: "Stocks", note: "semiconductors" },
  { symbol: "AAPL", label: "Apple", market: "stock", group: "Stocks", note: "consumer tech" },
  { symbol: "MSFT", label: "Microsoft", market: "stock", group: "Stocks", note: "software, cloud" },
  { symbol: "TSLA", label: "Tesla", market: "stock", group: "Stocks", note: "autos" },
  { symbol: "AMZN", label: "Amazon", market: "stock", group: "Stocks", note: "retail, cloud" },

  // Yahoo FX tickers end in =X. USD/JPY must use JPY=X: the USDJPY=X alias
  // returns daily bars but nothing intraday.
  { symbol: "EURUSD=X", label: "EUR / USD", market: "stock", group: "Forex", note: "euro, dollar" },
  { symbol: "GBPUSD=X", label: "GBP / USD", market: "stock", group: "Forex", note: "sterling, dollar" },
  { symbol: "JPY=X", label: "USD / JPY", market: "stock", group: "Forex", note: "dollar, yen" },
  { symbol: "AUDUSD=X", label: "AUD / USD", market: "stock", group: "Forex", note: "aussie, dollar" },
  { symbol: "USDCAD=X", label: "USD / CAD", market: "stock", group: "Forex", note: "dollar, loonie" },

  { symbol: "BTCUSDT", label: "Bitcoin", market: "crypto", group: "Crypto", note: "BTC" },
  { symbol: "ETHUSDT", label: "Ethereum", market: "crypto", group: "Crypto", note: "ETH" },
  { symbol: "SOLUSDT", label: "Solana", market: "crypto", group: "Crypto", note: "SOL" },
  { symbol: "XRPUSDT", label: "XRP", market: "crypto", group: "Crypto", note: "XRP" },
  { symbol: "BNBUSDT", label: "BNB", market: "crypto", group: "Crypto", note: "BNB" },

  // Yahoo `=F` tickers are front-month futures, not a back-adjusted continuous
  // series. They jump when the contract rolls, which can fire a false breakout.
  // See `rollGapNote` and the warning shown on the instrument.
  { symbol: "GC=F", label: "Gold", market: "stock", group: "Commodities", note: "COMEX futures, $/oz" },
  { symbol: "SI=F", label: "Silver", market: "stock", group: "Commodities", note: "COMEX futures, $/oz" },
  { symbol: "PL=F", label: "Platinum", market: "stock", group: "Commodities", note: "NYMEX futures, $/oz" },
  { symbol: "PA=F", label: "Palladium", market: "stock", group: "Commodities", note: "NYMEX futures, $/oz" },
  { symbol: "HG=F", label: "Copper", market: "stock", group: "Commodities", note: "COMEX futures, $/lb" },
  { symbol: "ALI=F", label: "Aluminum", market: "stock", group: "Commodities", note: "COMEX futures, $/tonne" },
  { symbol: "CL=F", label: "Crude Oil (WTI)", market: "stock", group: "Commodities", note: "NYMEX futures, $/bbl" },
  { symbol: "NG=F", label: "Natural Gas", market: "stock", group: "Commodities", note: "NYMEX futures, $/MMBtu" },
  { symbol: "ZC=F", label: "Corn", market: "stock", group: "Commodities", note: "CBOT futures, cents/bu" },

  // Uranium, lithium and rare earths have no liquid retail futures contract, so
  // these are ETF proxies. They track the mining complex, not the spot mineral,
  // and they trade on the US equity session rather than the futures session.
  { symbol: "URA", label: "Uranium", market: "stock", group: "Commodities", note: "ETF proxy, miners" },
  { symbol: "LIT", label: "Lithium", market: "stock", group: "Commodities", note: "ETF proxy, miners and battery" },
  { symbol: "REMX", label: "Rare Earths", market: "stock", group: "Commodities", note: "ETF proxy, strategic metals" },
];

/** True for front-month futures, whose series contains contract roll gaps. */
export function isFutures(symbol: string): boolean {
  return symbol.endsWith("=F");
}

export const GROUP_ORDER: Group[] = ["S&P 500", "Stocks", "Forex", "Commodities", "Crypto"];

export const TIMEFRAMES: { value: Timeframe; label: string; horizon: string }[] = [
  { value: "15m", label: "15m", horizon: "intraday, hours" },
  { value: "1h", label: "1H", horizon: "swing, 1-5 days" },
  { value: "4h", label: "4H", horizon: "swing, 1-3 weeks" },
  { value: "1d", label: "1D", horizon: "position, 1-6 months" },
];

/** Seconds per bar - used to project how long a trade is likely to run. */
export const TF_SECONDS: Record<Timeframe, number> = {
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
};

const YAHOO_INTERVAL: Record<Timeframe, string> = {
  "15m": "15m",
  "1h": "1h",
  "4h": "1h", // Yahoo has no 4h bar - we resample 1h into 4h below
  "1d": "1d",
};

const YAHOO_RANGE: Record<Timeframe, string> = {
  "15m": "60d",
  "1h": "730d",
  "4h": "730d",
  "1d": "10y",
};

export function findInstrument(symbol: string): Instrument | undefined {
  return UNIVERSE.find((i) => i.symbol.toUpperCase() === symbol.toUpperCase());
}

export async function fetchCandles(
  symbol: string,
  market: Market,
  timeframe: Timeframe,
  limit = 700,
): Promise<Candle[]> {
  return market === "crypto"
    ? fetchBinance(symbol, timeframe, limit)
    : fetchYahoo(symbol, timeframe, limit);
}

async function fetchBinance(symbol: string, tf: Timeframe, limit: number): Promise<Candle[]> {
  const url = `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(
    symbol.toUpperCase(),
  )}&interval=${tf}&limit=${Math.min(limit, 1000)}`;

  const res = await fetch(url, { next: { revalidate: 30 } });
  if (!res.ok) throw new Error(`Binance ${res.status} for ${symbol}`);

  const rows = (await res.json()) as unknown[][];
  return rows.map((r) => ({
    time: Math.floor(Number(r[0]) / 1000),
    open: Number(r[1]),
    high: Number(r[2]),
    low: Number(r[3]),
    close: Number(r[4]),
    volume: Number(r[5]),
  }));
}

async function fetchYahoo(symbol: string, tf: Timeframe, limit: number): Promise<Candle[]> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?interval=${YAHOO_INTERVAL[tf]}&range=${YAHOO_RANGE[tf]}&includePrePost=false`;

  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (quant-desk)" },
    next: { revalidate: 60 },
  });
  if (!res.ok) throw new Error(`Yahoo ${res.status} for ${symbol}`);

  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result?.timestamp) throw new Error(`No Yahoo data for ${symbol}`);

  const q = result.indicators.quote[0];
  const candles: Candle[] = [];
  for (let i = 0; i < result.timestamp.length; i++) {
    const o = q.open[i];
    const h = q.high[i];
    const l = q.low[i];
    const c = q.close[i];
    if (o == null || h == null || l == null || c == null) continue; // holiday / halt gaps
    candles.push({
      time: result.timestamp[i],
      open: o,
      high: h,
      low: l,
      close: c,
      volume: q.volume?.[i] ?? 0,
    });
  }

  const out = tf === "4h" ? resample(candles, 4) : candles;
  return out.slice(-limit);
}

/** Fold N consecutive bars into one - Yahoo has no native 4h series. */
function resample(candles: Candle[], factor: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < candles.length; i += factor) {
    const chunk = candles.slice(i, i + factor);
    if (!chunk.length) break;
    out.push({
      time: chunk[0].time,
      open: chunk[0].open,
      high: Math.max(...chunk.map((b) => b.high)),
      low: Math.min(...chunk.map((b) => b.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((a, b) => a + b.volume, 0),
    });
  }
  return out;
}
