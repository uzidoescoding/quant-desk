"use client";

import { motion } from "motion/react";
import type { ScanRow } from "@/app/api/scan/route";

const ACTION_COLOR: Record<ScanRow["action"], string> = {
  BUY: "var(--up)",
  SELL: "var(--down)",
  HOLD: "var(--accent)",
  FLAT: "var(--text-3)",
};

function holdLabel(hours: number) {
  if (!hours || !Number.isFinite(hours)) return "—";
  if (hours < 24) return `~${Math.round(hours)}h`;
  const days = hours / 24;
  return days < 14 ? `~${days.toFixed(1)}d` : `~${(days / 7).toFixed(1)}w`;
}

export default function Scanner({
  rows,
  active,
  loading,
  onPick,
}: {
  rows: ScanRow[];
  active: string;
  loading: boolean;
  onPick: (symbol: string) => void;
}) {
  const actionable = rows.filter((r) => r.action === "BUY" || r.action === "SELL");

  return (
    <div className="material relative p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="t-title">What to trade now</h3>
        <p className="t-caption">
          {loading ? "scanning…" : `${rows.length} instruments ranked`}
        </p>
      </div>

      <p className="t-caption mt-1">
        Ranked by trend strength, this symbol&apos;s own backtested edge, consistency and how
        fresh the signal is. Expected hold is the average trade length on this timeframe.
        Edge and win rate are discounted below 10 closed trades (amber <strong>n</strong>),
        so a lucky single trade cannot climb the table.
      </p>

      {actionable.length > 0 && (
        <div className="mt-3 rounded-xl px-3 py-2" style={{ background: "var(--accent-soft)" }}>
          <p className="t-caption" style={{ color: "var(--text-2)" }}>
            <strong style={{ color: "var(--text)" }}>
              {actionable.length} fresh {actionable.length === 1 ? "signal" : "signals"}:
            </strong>{" "}
            {actionable.map((r) => `${r.symbol} ${r.action}`).join(", ")}
          </p>
        </div>
      )}

      <div className="mt-3 -mx-2 overflow-x-auto">
        <table className="dtable w-full min-w-[46rem] text-left">
          <thead>
            <tr className="t-label">
              <th className="px-2 py-2 font-semibold">Instrument</th>
              <th className="px-2 py-2 text-right font-semibold">Price</th>
              <th className="px-2 py-2 text-center font-semibold">Call</th>
              <th className="px-2 py-2 text-right font-semibold">Score</th>
              <th className="px-2 py-2 text-right font-semibold">ADX</th>
              <th className="px-2 py-2 text-right font-semibold">PF</th>
              <th className="px-2 py-2 text-right font-semibold">Win</th>
              <th className="px-2 py-2 text-right font-semibold">n</th>
              <th className="px-2 py-2 text-right font-semibold">Hold</th>
              <th className="px-2 py-2 text-right font-semibold">Risk</th>
            </tr>
          </thead>
          {/* Plain <tr> on purpose: motion's `layout` prop on a table row fights
              the table's own width distribution. The score bar carries the motion. */}
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={r.symbol}
                onClick={() => onPick(r.symbol)}
                className="cursor-pointer"
                style={{
                  background: r.symbol === active ? "var(--accent-soft)" : undefined,
                }}
              >
                <td className="px-2 py-2">
                  <span className="t-body font-semibold">{r.label}</span>
                  <span className="t-caption ml-1.5">{r.symbol}</span>
                </td>
                <td className="tnum t-body px-2 py-2 text-right">
                  {r.price.toLocaleString(undefined, { maximumFractionDigits: r.price < 10 ? 4 : 2 })}
                  <span
                    className="tnum t-caption ml-1.5"
                    style={{ color: r.changePct >= 0 ? "var(--up)" : "var(--down)" }}
                  >
                    {r.changePct >= 0 ? "+" : ""}
                    {r.changePct.toFixed(2)}%
                  </span>
                </td>
                <td className="px-2 py-2 text-center">
                  <span
                    className="rounded-full px-2 py-0.5 text-[0.6875rem] font-bold"
                    style={{ color: ACTION_COLOR[r.action], background: `${ACTION_COLOR[r.action]}1a` }}
                  >
                    {r.action}
                  </span>
                </td>
                <td className="px-2 py-2">
                  <div className="flex items-center justify-end gap-2">
                    <div
                      className="h-1 w-12 overflow-hidden rounded-full"
                      style={{ background: "var(--hairline)" }}
                      title={`trend ${r.components.trend.toFixed(0)} · edge ${r.components.edge.toFixed(0)} · consistency ${r.components.consistency.toFixed(0)} · freshness ${r.components.freshness.toFixed(0)}`}
                    >
                      <motion.div
                        className="h-full rounded-full"
                        style={{ background: i < 3 ? "var(--up)" : "var(--text-3)" }}
                        initial={{ width: 0 }}
                        animate={{ width: `${Math.min(100, r.score)}%` }}
                        transition={{ type: "spring", bounce: 0, duration: 0.5 }}
                      />
                    </div>
                    <span className="tnum t-caption w-6 text-right">{r.score.toFixed(0)}</span>
                  </div>
                </td>
                <td className="tnum t-caption px-2 py-2 text-right" style={{ color: r.adx > 20 ? "var(--text-2)" : "var(--warn)" }}>
                  {r.adx.toFixed(0)}
                </td>
                <td
                  className="tnum t-caption px-2 py-2 text-right"
                  style={{ color: r.profitFactor >= 1 ? "var(--up)" : "var(--down)" }}
                >
                  {r.profitFactor >= 99 ? "∞" : r.profitFactor.toFixed(2)}
                </td>
                <td className="tnum t-caption px-2 py-2 text-right">{r.winRatePct.toFixed(0)}%</td>
                <td
                  className="tnum t-caption px-2 py-2 text-right"
                  style={{ color: r.trades < 10 ? "var(--warn)" : undefined }}
                  title={r.trades < 10 ? "Thin sample: edge and win rate are discounted in the score" : undefined}
                >
                  {r.trades}
                </td>
                <td className="tnum t-caption px-2 py-2 text-right">{holdLabel(r.expectedHoldHours)}</td>
                <td className="tnum t-caption px-2 py-2 text-right">
                  {r.stopPct != null ? `${r.stopPct.toFixed(1)}%` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!loading && rows.length === 0 && (
        <p className="t-caption mt-4">No instruments returned data. Check your connection.</p>
      )}
    </div>
  );
}
