"use client";

import { DEFAULTS, type Metrics as M, type Trade } from "@/lib/strategy";
import Info from "./Info";

const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
// On a $1,000 account a whole-dollar P&L throws away most of the signal, so
// small amounts keep their cents.
const cash = (v: number) =>
  `$${v.toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 })}`;

const MIN_TRADES = 10;
const MIN_YEARS_FOR_CAGR = 0.5;

export default function Metrics({
  metrics,
  trades,
  timeframe,
  decimals,
  bars,
}: {
  metrics: M;
  trades: Trade[];
  timeframe: string;
  decimals: number;
  bars: number;
}) {
  const thin = metrics.trades < MIN_TRADES;
  const days = metrics.years * 365.25;
  const cells: { k: string; v: string; tone?: string; hint: string; info?: Parameters<typeof Info>[0]["term"] }[] = [
    {
      k: "Net profit", info: "backtest",
      v: pct(metrics.netProfitPct),
      tone: metrics.netProfitPct >= 0 ? "var(--up)" : "var(--down)",
      hint: `${cash(metrics.netProfit)} on ${cash(DEFAULTS.initialCapital)}`,
    },
    { k: "Win rate", info: "winRate", v: `${metrics.winRatePct.toFixed(1)}%`, hint: `${metrics.trades} trades` },
    {
      // Infinity (no losing trades yet) becomes null over JSON - treat it as a win.
      k: "Profit factor", info: "profitFactor",
      v: Number.isFinite(metrics.profitFactor) ? metrics.profitFactor.toFixed(2) : "∞",
      tone: !Number.isFinite(metrics.profitFactor) || metrics.profitFactor >= 1 ? "var(--up)" : "var(--down)",
      hint: "gross win / gross loss",
    },
    {
      k: "Max drawdown", info: "drawdown",
      v: `${metrics.maxDrawdownPct.toFixed(2)}%`,
      tone: "var(--down)",
      hint: "worst peak to trough",
    },
    {
      k: "Sharpe", info: "sharpe",
      v: metrics.sharpe.toFixed(2),
      tone: metrics.sharpe >= 1 ? "var(--up)" : undefined,
      hint: "annualised, rf = 0",
    },
    { k: "Sortino", v: metrics.sortino.toFixed(2), hint: "downside deviation" },
    {
      k: "Expectancy", info: "expectancy",
      v: `${metrics.avgR >= 0 ? "+" : ""}${metrics.avgR.toFixed(2)} R`,
      tone: metrics.avgR >= 0 ? "var(--up)" : "var(--down)",
      hint: "per trade, in risk units",
    },
    // Annualising a few weeks of data produces a number that looks authoritative
    // and means nothing, so it is withheld until the window is long enough.
    metrics.years >= MIN_YEARS_FOR_CAGR
      ? { k: "CAGR", v: pct(metrics.cagrPct), hint: `over ${metrics.years.toFixed(2)} years` }
      : { k: "CAGR", v: "—", hint: `needs 6+ months, window is ${Math.round(days)}d` },
  ];

  return (
    <div className="material relative flex min-h-0 flex-1 flex-col p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="t-title">Backtest, same rules</h3>
        <p className="t-caption">
          {bars} {timeframe} bars ≈ {Math.round(days)}d · 0.10% commission · 0.05% slippage ·
          2% risk
        </p>
      </div>

      {thin && (
        <p
          className="t-caption mt-2 rounded-xl px-3 py-2"
          style={{ background: "var(--down-soft)", color: "var(--text-2)" }}
        >
          <strong style={{ color: "var(--warn)" }}>Thin sample:</strong> only {metrics.trades}{" "}
          closed {metrics.trades === 1 ? "trade" : "trades"} in this window, because EMA200 alone
          eats {200} bars of warmup. Treat these numbers as indicative. For a real verdict run{" "}
          <code>backtest/strategy.py</code>, which pulls full history.
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        {cells.map((c) => (
          <div key={c.k}>
            <p className="t-label">
              {c.k}
              {c.info && <Info term={c.info} />}
            </p>
            <p className="tnum text-lg font-semibold tracking-tight" style={c.tone ? { color: c.tone } : undefined}>
              {c.v}
            </p>
            <p className="t-caption">{c.hint}</p>
          </div>
        ))}
      </div>

      {trades.length > 0 && (
        <>
          <div className="mt-6 flex items-baseline justify-between gap-3">
            <p className="t-label">Recent closed trades</p>
            <p className="t-caption">
              {trades.length} shown, newest first
            </p>
          </div>
          {/* scroll-panel reserves the scrollbar gutter rather than letting the
              bar overlay the final column. */}
          <div className="scroll-panel mt-2 max-h-64 min-h-0 flex-1 lg:max-h-none">
            <table className="dtable w-full text-left">
              <thead className="sticky">
                <tr className="t-label">
                  <th className="py-1.5 pr-3 font-semibold">Side</th>
                  <th className="py-1.5 pr-3 font-semibold">Entry</th>
                  <th className="py-1.5 pr-3 font-semibold">Exit</th>
                  <th className="py-1.5 pr-3 text-right font-semibold">R</th>
                  <th className="py-1.5 pr-1 text-right font-semibold">Why</th>
                </tr>
              </thead>
              <tbody>
                {[...trades].reverse().map((t) => (
                  <tr key={`${t.entryTime}-${t.exitTime}`} className="t-caption">
                    <td className="py-1.5 pr-3">
                      <span
                        className="font-semibold"
                        style={{ color: t.direction === "long" ? "var(--up)" : "var(--down)" }}
                      >
                        {t.direction === "long" ? "Long" : "Short"}
                      </span>
                    </td>
                    <td className="tnum py-1.5 pr-3">{t.entryPrice.toFixed(decimals)}</td>
                    <td className="tnum py-1.5 pr-3">{t.exitPrice.toFixed(decimals)}</td>
                    <td
                      className="tnum py-1.5 pr-3 text-right font-semibold"
                      style={{ color: t.pnl >= 0 ? "var(--up)" : "var(--down)" }}
                    >
                      {t.rMultiple >= 0 ? "+" : ""}
                      {t.rMultiple.toFixed(2)}
                    </td>
                    <td className="py-1.5 pr-1 text-right whitespace-nowrap">{t.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
