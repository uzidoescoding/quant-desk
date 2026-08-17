"use client";

import type { LiveSignal } from "@/lib/strategy";

/**
 * The order ticket. Every number a trader needs to actually place the trade:
 * where to get in, where the stop goes, where to take profit, how big the
 * position is for the configured risk, and what it pays if it works.
 */
export default function TradePlan({
  signal,
  decimals,
  livePrice,
  capital = 10_000,
  riskPct = 2,
}: {
  signal: LiveSignal | null;
  decimals: number;
  livePrice: number | null;
  capital?: number;
  riskPct?: number;
}) {
  if (!signal) return null;

  const dir = signal.state === "long" ? 1 : signal.state === "short" ? -1 : signal.action === "BUY" ? 1 : signal.action === "SELL" ? -1 : 0;

  if (dir === 0 || signal.stop == null || signal.target == null) {
    return (
      <div className="material relative p-5">
        <h3 className="t-title">Trade plan</h3>
        <p className="t-body mt-2" style={{ color: "var(--text-2)" }}>
          No position and no entry trigger, so there are no levels to place. The plan appears the
          moment the rules fire.
        </p>
        <p className="t-caption mt-3">{signal.reason}</p>
      </div>
    );
  }

  const side = dir === 1 ? "LONG" : "SHORT";
  const sideColor = dir === 1 ? "var(--up)" : "var(--down)";
  const entry = signal.entryPrice ?? signal.price;
  const mark = livePrice ?? signal.price;

  const stopDist = Math.abs(entry - signal.stop);
  const tpDist = Math.abs(signal.target - entry);
  const rr = stopDist > 0 ? tpDist / stopDist : 0;

  // Size from risk, then cap at unlevered notional. Same rule as the engine.
  const riskCash = capital * (riskPct / 100);
  const sizeByRisk = stopDist > 0 ? riskCash / stopDist : 0;
  const size = Math.min(sizeByRisk, capital / entry);
  const notional = size * entry;
  const lossAtStop = size * stopDist;
  const gainAtTarget = size * tpDist;

  const fmt = (v: number) =>
    v.toLocaleString(undefined, { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
  const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  // How far price has travelled from entry toward the stop or the target.
  const progress =
    dir === 1
      ? (mark - signal.stop) / (signal.target - signal.stop)
      : (signal.stop - mark) / (signal.stop - signal.target);
  const pct = Math.max(0, Math.min(1, progress));

  return (
    <div className="material relative p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="t-title">Trade plan</h3>
        <span
          className="rounded-full px-2.5 py-1 text-xs font-bold"
          style={{ color: sideColor, background: `${sideColor}1a`, border: `1px solid ${sideColor}33` }}
        >
          {side}
        </span>
      </div>

      {/* Where price sits between the stop and the target, right now.
          The marker lives OUTSIDE the track: the track needs overflow-hidden to
          clip its gradient fill, and the marker is taller than the track, so
          nesting it inside sliced the dot in half. It is also clamped
          horizontally so it stays fully visible at 0% and 100%. */}
      <div className="mt-4">
        <div className="relative py-2" role="img" aria-label={`Price ${fmt(mark)} sits ${(pct * 100).toFixed(0)}% of the way from the stop at ${fmt(signal.stop)} to the target at ${fmt(signal.target)}`}>
          <div
            className="h-2 overflow-hidden rounded-full"
            style={{ background: "var(--hairline)" }}
          >
            <div
              className="h-full rounded-full transition-[width] duration-500 ease-out"
              style={{
                width: `${pct * 100}%`,
                background: "linear-gradient(90deg, var(--down), var(--warn), var(--up))",
              }}
            />
          </div>
          <span
            className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-[left] duration-500 ease-out"
            style={{
              left: `clamp(0.4375rem, ${pct * 100}%, calc(100% - 0.4375rem))`,
              background: "var(--elevated)",
              borderColor: "var(--text)",
              boxShadow: "0 1px 4px rgb(0 0 0 / 0.45)",
            }}
          />
        </div>
        <div className="t-caption flex items-baseline justify-between gap-2">
          <span className="tnum" style={{ color: "var(--down)" }}>
            stop {fmt(signal.stop)}
          </span>
          <span className="tnum font-semibold" style={{ color: "var(--text-2)" }}>
            now {fmt(mark)}
          </span>
          <span className="tnum" style={{ color: "var(--up)" }}>
            target {fmt(signal.target)}
          </span>
        </div>
      </div>

      <div className="mt-4 space-y-2">
        <Level
          label="Entry"
          hint={signal.entryPrice ? "filled" : "fills at next open"}
          price={fmt(entry)}
          note={`${side} ${size < 1 ? size.toFixed(4) : size.toFixed(2)} units, ${money(notional)} notional`}
          color="var(--text)"
        />
        <Level
          label="Stop loss"
          hint={`${signal.riskRewardPct?.stop.toFixed(2)}% from entry`}
          price={fmt(signal.stop)}
          note={`risk ${money(lossAtStop)}, ${riskPct}% of ${money(capital)}`}
          color="var(--down)"
        />
        <Level
          label="Take profit"
          hint={`${signal.riskRewardPct?.target.toFixed(2)}% from entry`}
          price={fmt(signal.target)}
          note={`pays ${money(gainAtTarget)} at ${rr.toFixed(1)}:1 reward to risk`}
          color="var(--up)"
        />
      </div>

      {signal.openPnlPct != null && (
        <p className="t-caption mt-3">
          Open P&L{" "}
          <span
            className="tnum font-semibold"
            style={{ color: signal.openPnlPct >= 0 ? "var(--up)" : "var(--down)" }}
          >
            {signal.openPnlPct >= 0 ? "+" : ""}
            {signal.openPnlPct.toFixed(2)}%
          </span>{" "}
          after {signal.barsSinceSignal} bars.
        </p>
      )}

      <p className="t-caption mt-3">
        Sizing assumes {money(capital)} of capital at {riskPct}% risk, unlevered. The stop is
        2×ATR and the target 4×ATR, both measured at entry, so they do not move with price.
      </p>
    </div>
  );
}

function Level({
  label,
  hint,
  price,
  note,
  color,
}: {
  label: string;
  hint?: string;
  price: string;
  note: string;
  color: string;
}) {
  return (
    <div
      className="flex flex-wrap items-baseline gap-x-2 rounded-xl px-3 py-2"
      style={{ background: `${color}0d`, borderLeft: `3px solid ${color}` }}
    >
      <span className="t-label" style={{ color }}>
        {label}
      </span>
      <span className="tnum t-title" style={{ color }}>
        {price}
      </span>
      {hint && <span className="t-caption">{hint}</span>}
      <span className="t-caption w-full">{note}</span>
    </div>
  );
}
