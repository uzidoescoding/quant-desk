import { NextRequest, NextResponse } from "next/server";
import { fetchCandles, TF_SECONDS, Timeframe, UNIVERSE } from "@/lib/markets";
import { backtest, DEFAULTS, liveSignal } from "@/lib/strategy";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type ScanRow = {
  symbol: string;
  label: string;
  market: string;
  price: number;
  changePct: number;
  action: "BUY" | "SELL" | "HOLD" | "FLAT";
  state: "long" | "short" | "flat";
  reason: string;
  adx: number;
  rsi: number;
  score: number;
  components: { trend: number; edge: number; consistency: number; freshness: number };
  profitFactor: number;
  winRatePct: number;
  netProfitPct: number;
  maxDrawdownPct: number;
  trades: number;
  expectedHoldHours: number;
  stopPct: number | null;
  targetPct: number | null;
  barsHeld: number;
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/**
 * Run `fn` over `items` with at most `limit` in flight.
 *
 * The universe is 45 instruments now. Firing all of them at Yahoo at once
 * reliably drew rate limiting, and a throttled scan that returns every row
 * beats a fast one full of holes.
 */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;

  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function GET(req: NextRequest) {
  const timeframe = (req.nextUrl.searchParams.get("timeframe") ?? "1h") as Timeframe;
  const only = req.nextUrl.searchParams.get("market"); // "crypto" | "stock" | null

  const targets = only ? UNIVERSE.filter((i) => i.market === only) : UNIVERSE;

  const settled = await mapLimit(targets, 8, async (inst): Promise<ScanRow | null> => {
      // Ask for the most history each source will give: EMA200 warmup alone
      // eats 200 bars, so a short window leaves almost no trades to judge on.
      const candles = await fetchCandles(inst.symbol, inst.market, timeframe, 1000);
      if (candles.length < DEFAULTS.emaSlow + 30) return null;

      const { metrics, trades } = backtest(candles, DEFAULTS);
      const sig = liveSignal(candles, DEFAULTS);
      if (!sig) return null;

      const last = candles[candles.length - 1];
      const prev = candles[candles.length - 2] ?? last;

      // Score is deliberately transparent - every component is shown in the UI.
      //
      // Edge and consistency are shrunk toward zero on small samples: a 100%
      // win rate over 1 trade carries no information, and letting it max out
      // the score would push noise to the top of the table. Full weight needs
      // MIN_TRADES closed trades.
      const MIN_TRADES = 10;
      const confidence = clamp01(metrics.trades / MIN_TRADES);

      const trend = clamp01((sig.adx - DEFAULTS.adxMin) / 30) * 30;
      const edge = clamp01((metrics.profitFactor - 1) / 1.5) * 30 * confidence;
      const consistency = clamp01((metrics.winRatePct - 40) / 30) * 15 * confidence;
      const freshness =
        sig.action === "BUY" || sig.action === "SELL"
          ? 25
          : sig.state !== "flat"
            ? Math.max(0, 1 - sig.barsSinceSignal / 20) * 25
            : 0;

      const avgBars = trades.length
        ? trades.reduce((a, t) => a + t.barsHeld, 0) / trades.length
        : 0;

      return {
        symbol: inst.symbol,
        label: inst.label,
        market: inst.market,
        price: last.close,
        changePct: ((last.close - prev.close) / prev.close) * 100,
        action: sig.action,
        state: sig.state,
        reason: sig.reason,
        adx: sig.adx,
        rsi: sig.rsi,
        score: trend + edge + consistency + freshness,
        components: { trend, edge, consistency, freshness },
        profitFactor: Number.isFinite(metrics.profitFactor) ? metrics.profitFactor : 99,
        winRatePct: metrics.winRatePct,
        netProfitPct: metrics.netProfitPct,
        maxDrawdownPct: metrics.maxDrawdownPct,
        trades: metrics.trades,
        expectedHoldHours: (avgBars * TF_SECONDS[timeframe]) / 3600,
        stopPct: sig.riskRewardPct?.stop ?? null,
        targetPct: sig.riskRewardPct?.target ?? null,
        barsHeld: sig.barsSinceSignal,
      };
  });

  const rows = settled
    .filter((r): r is PromiseFulfilledResult<ScanRow> => r.status === "fulfilled" && !!r.value)
    .map((r) => r.value)
    .sort((a, b) => b.score - a.score);

  const failed = settled.filter((r) => r.status === "rejected").length;

  return NextResponse.json({
    timeframe,
    rows,
    scanned: rows.length,
    failed,
    scannedAt: Date.now(),
  });
}
