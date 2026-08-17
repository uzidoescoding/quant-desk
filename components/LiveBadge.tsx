"use client";

import { useEffect, useState } from "react";

/**
 * Proof of life for the data feed. A static "live" label tells you nothing when
 * a socket quietly dies, so this shows three things that only move if data is
 * genuinely arriving: a pulse on each tick, a running age since the last tick,
 * and the tick count.
 */
export default function LiveBadge({
  lastTick,
  ticks,
  streaming,
}: {
  lastTick: number | null;
  ticks: number;
  streaming: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!lastTick) return;
    // Resync the clock on arrival. Without this the 1s interval can still hold a
    // timestamp from before the tick, and the age renders negative ("-1s ago").
    setNow(Date.now());
    setFlash(true);
    const id = setTimeout(() => setFlash(false), 420);
    return () => clearTimeout(id);
  }, [lastTick]);

  const ageMs = lastTick ? now - lastTick : null;
  const ageSec = ageMs == null ? null : Math.max(0, Math.floor(ageMs / 1000));

  // Stale is judged against how often this feed should tick, not a fixed number.
  const staleAfter = streaming ? 20 : 75;
  const stale = ageSec != null && ageSec > staleAfter;
  const waiting = lastTick == null;

  const color = waiting ? "var(--text-3)" : stale ? "var(--warn)" : "var(--up)";
  const label = waiting
    ? streaming ? "connecting" : "loading"
    : stale
      ? `stale ${fmtAge(ageSec!)}`
      : streaming
        ? "live"
        : "polling";

  return (
    <span
      className="t-caption inline-flex items-center gap-1.5 whitespace-nowrap"
      title={
        waiting
          ? "No data received yet"
          : `${ticks} update${ticks === 1 ? "" : "s"} received, last ${fmtAge(ageSec!)} ago` +
            (streaming ? " over the Binance websocket" : " by polling every 30s")
      }
      aria-live="off"
    >
      <span className="relative inline-flex size-2 items-center justify-center">
        {/* the ring only expands when a tick actually lands */}
        {flash && !stale && (
          <span
            className="absolute inline-flex size-2 rounded-full opacity-70"
            style={{ background: color, animation: "tick-ping 420ms ease-out" }}
          />
        )}
        <span
          className="relative inline-flex size-2 rounded-full"
          style={{
            background: color,
            animation: !stale && !waiting && streaming ? "tick-breathe 2.4s ease-in-out infinite" : undefined,
          }}
        />
      </span>
      <span style={{ color: stale ? "var(--warn)" : undefined }}>{label}</span>
      {!waiting && !stale && (
        <span className="tnum" style={{ color: "var(--text-3)" }}>
          {ageSec === 0 ? "now" : `${fmtAge(ageSec!)} ago`}
        </span>
      )}
    </span>
  );
}

function fmtAge(sec: number) {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  return `${Math.floor(sec / 3600)}h`;
}
