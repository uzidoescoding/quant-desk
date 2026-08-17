import { NextRequest, NextResponse } from "next/server";
import { fetchCandles, findInstrument, TF_SECONDS, Timeframe } from "@/lib/markets";
import { backtest, DEFAULTS, liveSignal } from "@/lib/strategy";
import { STRATEGIES, trendContext } from "@/lib/strategies";
import { buildSetup, type Setup } from "@/lib/setups";
import { forwardTest, modelAgreement, type ForwardTest } from "@/lib/validate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type ModelRow = {
  id: string;
  label: string;
  family: string;
  blurb: string;
  action: "BUY" | "SELL" | "HOLD" | "FLAT";
  state: "long" | "short" | "flat";
  entry: number | null;
  stop: number | null;
  target: number | null;
  netProfitPct: number;
  winRatePct: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  sharpe: number;
  avgR: number;
  trades: number;
  avgHoldHours: number;
  thin: boolean;
  forward: ForwardTest | null;
};

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const symbol = (sp.get("symbol") ?? "BTCUSDT").toUpperCase();
  const timeframe = (sp.get("timeframe") ?? "1h") as Timeframe;

  const instrument = findInstrument(symbol);
  if (!instrument) {
    return NextResponse.json({ error: `Unknown symbol: ${symbol}` }, { status: 400 });
  }

  try {
    // One fetch, every model. They all run on the exact same bars, which is the
    // only way the comparison means anything.
    const candles = await fetchCandles(symbol, instrument.market, timeframe, 1000);

    const setups: Setup[] = [];

    const rows: ModelRow[] = STRATEGIES.map((strat) => {
      const { metrics, trades } = backtest(candles, DEFAULTS, strat.id);
      const sig = liveSignal(candles, DEFAULTS, strat.id);
      // Hold out the most recent 40% and score it separately.
      const forward = forwardTest(candles, DEFAULTS, strat.id, 0.6);
      const avgBars = trades.length
        ? trades.reduce((a, t) => a + t.barsHeld, 0) / trades.length
        : 0;

      // A model with a live trigger or an open position becomes a setup.
      if (sig) {
        const s = buildSetup(strat.id, strat.label, strat.family, sig, metrics, { forward });
        if (s) setups.push(s);
      }

      return {
        id: strat.id,
        label: strat.label,
        family: strat.family,
        blurb: strat.blurb,
        action: sig?.action ?? "FLAT",
        state: sig?.state ?? "flat",
        entry: sig?.entryPrice ?? (sig?.action === "BUY" || sig?.action === "SELL" ? sig.price : null),
        stop: sig?.stop ?? null,
        target: sig?.target ?? null,
        netProfitPct: metrics.netProfitPct,
        winRatePct: metrics.winRatePct,
        profitFactor: Number.isFinite(metrics.profitFactor) ? metrics.profitFactor : null,
        maxDrawdownPct: metrics.maxDrawdownPct,
        sharpe: metrics.sharpe,
        avgR: metrics.avgR,
        trades: metrics.trades,
        avgHoldHours: (avgBars * TF_SECONDS[timeframe]) / 3600,
        thin: metrics.trades < 10,
        forward,
      };
    });

    // Consensus counts only models with a live directional stance.
    const longs = rows.filter((r) => r.state === "long" || r.action === "BUY").length;
    const shorts = rows.filter((r) => r.state === "short" || r.action === "SELL").length;
    const flats = rows.length - longs - shorts;

    return NextResponse.json({
      symbol,
      label: instrument.label,
      timeframe,
      bars: candles.length,
      context: trendContext(candles),
      agreement: modelAgreement(candles, DEFAULTS),
      rows,
      // Freshly triggered setups first, then by lowest risk.
      setups: setups.sort(
        (a, b) =>
          (a.status === "new" ? 0 : 1) - (b.status === "new" ? 0 : 1) ||
          a.riskScore - b.riskScore,
      ),
      consensus: {
        long: longs,
        short: shorts,
        flat: flats,
        verdict:
          longs > shorts && longs >= 3
            ? "long"
            : shorts > longs && shorts >= 3
              ? "short"
              : "mixed",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Upstream data error" },
      { status: 502 },
    );
  }
}
