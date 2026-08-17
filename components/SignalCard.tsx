"use client";

import { useEffect, useRef, useState } from "react";
import LiveBadge from "./LiveBadge";
import Direction, { changeOver, rangeOver } from "./Direction";
import Info from "./Info";
import type { LiveSignal } from "@/lib/strategy";
import type { Candle } from "@/lib/indicators";

const TONE = {
  BUY: { fg: "var(--up)", bg: "var(--up-soft)", verb: "Buy" },
  SELL: { fg: "var(--down)", bg: "var(--down-soft)", verb: "Sell" },
  HOLD: { fg: "var(--accent)", bg: "var(--accent-soft)", verb: "Hold" },
  FLAT: { fg: "var(--text-3)", bg: "transparent", verb: "Stand aside" },
} as const;

export default function SignalCard({
  signal,
  label,
  symbol,
  livePrice,
  decimals,
  streaming,
  lastTick,
  ticks,
  candles,
  timeframe,
  isFutures,
}: {
  signal: LiveSignal | null;
  label: string;
  symbol: string;
  livePrice: number | null;
  decimals: number;
  streaming: boolean;
  lastTick: number | null;
  ticks: number;
  candles: Candle[];
  timeframe: string;
  isFutures: boolean;
}) {
  // Tint the price for a moment in the direction it just moved. Hooks must run
  // before any early return, so this sits above the null check.
  const prev = useRef<number | null>(null);
  const [dirClass, setDirClass] = useState("");
  const shown = livePrice ?? signal?.price ?? null;

  useEffect(() => {
    if (shown == null) return;
    if (prev.current != null && shown !== prev.current) {
      setDirClass(shown > prev.current ? "tick-up" : "tick-down");
      const id = setTimeout(() => setDirClass(""), 600);
      prev.current = shown;
      return () => clearTimeout(id);
    }
    prev.current = shown;
  }, [shown]);

  if (!signal) {
    return (
      <div className="material relative p-5">
        <p className="t-caption">Not enough history to evaluate this instrument.</p>
      </div>
    );
  }

  const tone = TONE[signal.action];
  const price = livePrice ?? signal.price;
  const fmt = (v: number | null | undefined) =>
    v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: decimals });
  const range = rangeOver(candles, price);

  return (
    <div className="material relative overflow-hidden p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="t-label">{symbol}</p>
          <h2 className="t-display mt-0.5 truncate">{label}</h2>
        </div>

        {/* Deliberately not animated. This badge is the single most important
            thing on the page, and every mount-animation approach tried here
            (AnimatePresence, then a keyed remount) could strand it at opacity 0
            while the price feed re-rendered the card. Colour already carries the
            state change; a fade is not worth a chance of an invisible signal. */}
        <div
          className="badge-swap shrink-0 rounded-full px-3.5 py-1.5 text-sm font-semibold"
          style={{ color: tone.fg, background: tone.bg, border: `1px solid ${tone.fg}33` }}
        >
          {signal.action}
        </div>
      </div>

      <div className="mt-4 flex items-baseline gap-3">
        {/* Not keyed on the price: that remounts on every websocket tick, which
            is both wasteful and enough to starve sibling mount animations. The
            colour class carries the movement instead. */}
        <span className={`tnum text-3xl font-semibold tracking-tight ${dirClass}`}>
          {fmt(price)}
        </span>
        {signal.openPnlPct != null && (
          <span
            className="tnum t-body font-semibold"
            style={{ color: signal.openPnlPct >= 0 ? "var(--up)" : "var(--down)" }}
          >
            {signal.openPnlPct >= 0 ? "+" : ""}
            {signal.openPnlPct.toFixed(2)}% open
          </span>
        )}
        <span className="ml-auto">
          <LiveBadge lastTick={lastTick} ticks={ticks} streaming={streaming} />
        </span>
      </div>

      {/* The plain up/down read, kept separate from the mechanical call. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Direction pct={changeOver(candles, 1)} label={`last ${timeframe}`} />
        <Direction pct={changeOver(candles, 24)} label="24 bars" />
        <Direction pct={changeOver(candles, 120)} label="120 bars" />
        <Info term="change" />
      </div>

      {range && <RangeBar range={range} price={price} timeframe={timeframe} bars={candles.length} fmt={fmt} />}

      <p className="t-body mt-3" style={{ color: "var(--text-2)" }}>
        {signal.reason}
      </p>

      {isFutures && (
        <p
          className="t-caption mt-3 rounded-xl px-3 py-2"
          style={{ background: "var(--down-soft)", color: "var(--text-2)" }}
        >
          <b style={{ color: "var(--warn)" }}>Front-month futures.</b> This series is not
          back-adjusted, so it jumps when the contract rolls. Those jumps are not real market
          moves and can trigger false breakouts. Natural Gas has gapped as much as 50% overnight
          in this history.
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Stat k="Stop" info="stop" v={fmt(signal.stop)} sub={signal.riskRewardPct && `${signal.riskRewardPct.stop.toFixed(2)}% away`} tone="var(--down)" />
        <Stat k="Target" info="target" v={fmt(signal.target)} sub={signal.riskRewardPct && `${signal.riskRewardPct.target.toFixed(2)}% away`} tone="var(--up)" />
        <Stat k="RSI(14)" info="rsi" v={signal.rsi.toFixed(1)} sub={signal.rsi > 70 ? "overbought" : signal.rsi < 30 ? "oversold" : "neutral"} />
        <Stat
          k="ADX(14)"
          info="adx"
          v={signal.adx.toFixed(1)}
          sub={signal.adx > 25 ? "strong trend" : signal.adx > 20 ? "trending" : "no trend"}
          tone={signal.adx > 20 ? undefined : "var(--warn)"}
        />
      </div>
    </div>
  );
}

/**
 * Highest and lowest traded over the window, for the selected timeframe, with
 * the mark placed between them. The percentages are what matters day to day:
 * "3% off the high" is the read a trader actually uses.
 */
function RangeBar({
  range,
  price,
  timeframe,
  bars,
  fmt,
}: {
  range: NonNullable<ReturnType<typeof rangeOver>>;
  price: number;
  timeframe: string;
  bars: number;
  fmt: (v: number | null | undefined) => string;
}) {
  const offHigh = ((price - range.high) / range.high) * 100;
  const offLow = ((price - range.low) / range.low) * 100;
  const when = (t: number) =>
    new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });

  return (
    <div className="mt-4">
      <div className="t-label flex items-baseline justify-between gap-2">
        <span>Range · last {bars} {timeframe} bars</span>
      </div>

      <div className="relative mt-2 py-2">
        <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--hairline)" }}>
          <div
            className="h-full rounded-full transition-[width] duration-500 ease-out"
            style={{ width: `${range.position * 100}%`, background: "var(--text-3)" }}
          />
        </div>
        <span
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-[left] duration-500 ease-out"
          style={{
            left: `clamp(0.375rem, ${range.position * 100}%, calc(100% - 0.375rem))`,
            background: "var(--elevated)",
            borderColor: "var(--text)",
          }}
        />
      </div>

      <div className="t-caption flex items-baseline justify-between gap-2">
        <span className="tnum">
          <span style={{ color: "var(--down)" }}>low {fmt(range.low)}</span> · {when(range.lowTime)} ·{" "}
          {offLow >= 0 ? "+" : ""}
          {offLow.toFixed(2)}%
        </span>
        <span className="tnum text-right">
          <span style={{ color: "var(--up)" }}>high {fmt(range.high)}</span> · {when(range.highTime)} ·{" "}
          {offHigh.toFixed(2)}%
        </span>
      </div>
    </div>
  );
}

function Stat({
  k,
  v,
  sub,
  tone,
  info,
}: {
  k: string;
  v: string;
  sub?: string | null | false;
  tone?: string;
  info?: Parameters<typeof Info>[0]["term"];
}) {
  return (
    <div>
      <p className="t-label">
        {k}
        {info && <Info term={info} />}
      </p>
      <p className="tnum t-title mt-0.5" style={tone ? { color: tone } : undefined}>
        {v}
      </p>
      {sub && <p className="t-caption">{sub}</p>}
    </div>
  );
}
