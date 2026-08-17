"use client";

import { useEffect, useState } from "react";
import type { Candle } from "@/lib/indicators";
import { TF_SECONDS, Timeframe } from "@/lib/markets";
import { openTradeStats, type LiveSignal } from "@/lib/strategy";

/**
 * What the strategy is doing RIGHT NOW, as opposed to what it did over the
 * backtest window. Same engine either way - `backtest()` carries a position
 * through to the final bar and `liveSignal` hands it over - but the desk used
 * to go quiet whenever that position was flat, which reads as "nothing is
 * running" when in fact the rules are being evaluated on every bar.
 *
 * The state strip therefore always renders. The position panel only appears
 * when there is a trade (or a queued one) to describe.
 */

type Phase = "in-trade" | "armed" | "flat";

export default function Position({
  signal,
  livePrice,
  decimals,
  timeframe,
  candles,
}: {
  signal: LiveSignal | null;
  livePrice: number | null;
  decimals: number;
  timeframe: Timeframe;
  candles: Candle[];
}) {
  // Anything derived from the wall clock or the viewer's locale has to wait for
  // mount, or the server-rendered markup and the first client render disagree.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (!signal) return null;

  const dir =
    signal.state === "long"
      ? 1
      : signal.state === "short"
        ? -1
        : signal.action === "BUY"
          ? 1
          : signal.action === "SELL"
            ? -1
            : 0;

  const phase: Phase = signal.state !== "flat" ? "in-trade" : dir !== 0 ? "armed" : "flat";

  const tone =
    phase === "in-trade"
      ? dir === 1
        ? "var(--up)"
        : "var(--down)"
      : phase === "armed"
        ? "var(--warn)"
        : "var(--text-3)";

  const fmt = (v: number | null | undefined) =>
    v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: decimals });
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

  /* ------------------------------------------------------------ next close */
  // The feed hands back the forming bar last, so its open plus one interval is
  // when the rules next get to speak.
  const lastBar = candles.length ? candles[candles.length - 1].time : null;
  const nextClose = lastBar != null ? (lastBar + TF_SECONDS[timeframe]) * 1000 : null;
  // Not clamped at zero: the candle feed is cached for 30s, so just after a bar
  // rolls the newest candle can still be the previous one. Clamping showed a
  // frozen "in 0s", which reads as a broken clock rather than as stale data.
  const countdown =
    now != null && nextClose != null ? Math.floor((nextClose - now) / 1000) : null;

  return (
    <>
      {/* ---------------------------------------------------------- state */}
      <div className="material relative p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="flex items-center gap-2">
            <span
              className="inline-block size-2 shrink-0 rounded-full"
              style={{
                background: tone,
                boxShadow: phase === "flat" ? undefined : `0 0 0 4px ${tone}22`,
              }}
            />
            <span className="t-title" style={{ color: tone }}>
              {phase === "in-trade" ? "In trade" : phase === "armed" ? "Armed" : "Flat"}
            </span>
          </span>

          <span className="t-caption">
            {phase === "in-trade"
              ? signal.entryTime != null && now != null
                ? `since ${new Date(signal.entryTime * 1000).toLocaleString(undefined, {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })} · ${signal.barsSinceSignal} bars`
                : `${signal.barsSinceSignal} bars held`
              : phase === "armed"
                ? "order queued, fills at the next open"
                : "no position, rules still evaluated every bar"}
          </span>

          <span className="t-caption ml-auto tnum">
            next {timeframe} close{" "}
            <span style={{ color: "var(--text-2)" }}>
              {countdown == null ? "—" : countdown <= 0 ? "due" : formatCountdown(countdown)}
            </span>
          </span>
        </div>
      </div>

      {/* ------------------------------------------------------- position */}
      {dir !== 0 && signal.stop != null && signal.target != null && (
        <PositionPanel
          signal={signal}
          dir={dir}
          tone={tone}
          livePrice={livePrice}
          fmt={fmt}
          pct={pct}
        />
      )}
    </>
  );
}

function PositionPanel({
  signal,
  dir,
  tone,
  livePrice,
  fmt,
  pct,
}: {
  signal: LiveSignal;
  dir: number;
  tone: string;
  livePrice: number | null;
  fmt: (v: number | null | undefined) => string;
  pct: (v: number) => string;
}) {
  const stop = signal.stop as number;
  const target = signal.target as number;
  const entry = signal.entryPrice ?? signal.price;
  const mark = livePrice ?? signal.price;

  // R is the honest unit for an open trade: percentages flatter a wide stop.
  const s = openTradeStats(entry, stop, target, mark, dir === 1 ? 1 : -1);
  // Nothing is filled yet on a queued order, so there is no P&L to report.
  const openPct = signal.entryPrice != null ? s.openPct : null;
  const { r, toStopPct: toStop, toTargetPct: toTarget, progress } = s;

  return (
    <div className="material relative p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="t-title">Position</h3>
        <span
          className="rounded-full px-2.5 py-1 text-xs font-bold"
          style={{ color: tone, background: `${tone}1a`, border: `1px solid ${tone}33` }}
        >
          {dir === 1 ? "LONG" : "SHORT"}
          {signal.entryPrice == null && " (queued)"}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
        <Cell
          k="Entry"
          v={fmt(entry)}
          sub={signal.entryPrice == null ? "fills at next open" : `${signal.barsSinceSignal} bars ago`}
        />
        <Cell
          k="Mark"
          v={fmt(mark)}
          sub={openPct == null ? "not filled yet" : `${pct(openPct)} · ${r >= 0 ? "+" : ""}${r.toFixed(2)}R`}
          tone={openPct == null ? undefined : openPct >= 0 ? "var(--up)" : "var(--down)"}
        />
      </div>

      {/* Where price sits between the stop and the target. */}
      <div className="mt-4">
        <div className="relative py-2">
          <div className="h-2 overflow-hidden rounded-full" style={{ background: "var(--hairline)" }}>
            <div
              className="h-full rounded-full transition-[width] duration-500 ease-out"
              style={{
                width: `${progress * 100}%`,
                background: "linear-gradient(90deg, var(--down), var(--warn), var(--up))",
              }}
            />
          </div>
          <span
            className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-[left] duration-500 ease-out"
            style={{
              left: `clamp(0.4375rem, ${progress * 100}%, calc(100% - 0.4375rem))`,
              background: "var(--elevated)",
              borderColor: "var(--text)",
              boxShadow: "0 1px 4px rgb(0 0 0 / 0.45)",
            }}
          />
        </div>
        <div className="t-caption flex items-baseline justify-between gap-2">
          <span className="tnum" style={{ color: "var(--down)" }}>
            stop {fmt(stop)}
          </span>
          <span className="tnum font-semibold" style={{ color: "var(--text-2)" }}>
            now {fmt(mark)}
          </span>
          <span className="tnum" style={{ color: "var(--up)" }}>
            target {fmt(target)}
          </span>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
        <Cell k="Price to stop" v={pct(toStop)} sub="move that ends the trade" tone="var(--down)" />
        <Cell k="Price to target" v={pct(toTarget)} sub="move that banks it" tone="var(--up)" />
      </div>
    </div>
  );
}

function Cell({ k, v, sub, tone }: { k: string; v: string; sub?: string; tone?: string }) {
  return (
    <div>
      <p className="t-label">{k}</p>
      <p className="tnum t-title mt-0.5" style={tone ? { color: tone } : undefined}>
        {v}
      </p>
      {sub && <p className="t-caption">{sub}</p>}
    </div>
  );
}

function formatCountdown(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `in ${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `in ${m}m ${String(sec).padStart(2, "0")}s`;
  return `in ${sec}s`;
}
