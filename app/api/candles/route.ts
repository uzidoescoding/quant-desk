import { NextRequest, NextResponse } from "next/server";
import { fetchCandles, findInstrument, isFutures, Market, Timeframe } from "@/lib/markets";
import { backtest, DEFAULTS, liveSignal } from "@/lib/strategy";
import { DEFAULT_STRATEGY, getStrategy } from "@/lib/strategies";

export const dynamic = "force-dynamic";

const TIMEFRAMES = new Set(["15m", "1h", "4h", "1d"]);

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const symbol = (sp.get("symbol") ?? "BTCUSDT").toUpperCase();
  const timeframe = (sp.get("timeframe") ?? "1h") as Timeframe;
  // getStrategy falls back to the house model on an unknown id.
  const strategyId = getStrategy(sp.get("strategy") ?? DEFAULT_STRATEGY).id;

  // Only symbols we ship - keeps this route from being an open URL proxy.
  const instrument = findInstrument(symbol);
  if (!instrument) {
    return NextResponse.json({ error: `Unknown symbol: ${symbol}` }, { status: 400 });
  }
  if (!TIMEFRAMES.has(timeframe)) {
    return NextResponse.json({ error: `Unknown timeframe: ${timeframe}` }, { status: 400 });
  }

  try {
    const candles = await fetchCandles(symbol, instrument.market as Market, timeframe, 700);
    if (candles.length < 60) {
      return NextResponse.json({ error: `Not enough history for ${symbol}` }, { status: 502 });
    }

    const { series, trades, equityCurve, metrics } = backtest(candles, DEFAULTS, strategyId);
    const signal = liveSignal(candles, DEFAULTS, strategyId);

    return NextResponse.json({
      symbol,
      label: instrument.label,
      market: instrument.market,
      isFutures: isFutures(symbol),
      timeframe,
      strategyId,
      candles,
      overlays: {
        emaFast: series.emaFast,
        emaSlow: series.emaSlow,
        rsi: series.rsi,
        adx: series.adx,
      },
      markers: candles.flatMap<{ time: number; side: "buy" | "sell" }>((c, i) =>
        series.longEntry[i]
          ? [{ time: c.time, side: "buy" }]
          : series.shortEntry[i]
            ? [{ time: c.time, side: "sell" }]
            : [],
      ),
      signal,
      metrics,
      trades: trades.slice(-25),
      equityCurve,
      fetchedAt: Date.now(),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Upstream data error";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
