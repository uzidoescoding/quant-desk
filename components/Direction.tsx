"use client";

import type { Candle } from "@/lib/indicators";

/**
 * The plain "is it up or down" read, separate from anything the strategy says.
 * A trader glances at this first; the mechanical BUY/SELL is a different
 * question and lives on its own badge.
 */
export function changeOver(candles: Candle[], bars: number): number | null {
  if (candles.length < 2) return null;
  const last = candles[candles.length - 1].close;
  const prior = candles[Math.max(0, candles.length - 1 - bars)].close;
  if (!prior) return null;
  return ((last - prior) / prior) * 100;
}

export default function Direction({
  pct,
  size = "md",
  label,
}: {
  pct: number | null;
  size?: "sm" | "md" | "lg";
  label?: string;
}) {
  if (pct == null || !Number.isFinite(pct)) return null;

  // A near-zero move is neither up nor down, and colouring it green or red
  // would overstate what happened.
  const flat = Math.abs(pct) < 0.05;
  const up = pct > 0;
  const color = flat ? "var(--text-3)" : up ? "var(--up)" : "var(--down)";
  const arrow = flat ? "→" : up ? "▲" : "▼";
  const word = flat ? "flat" : up ? "up" : "down";

  const font = size === "lg" ? "1rem" : size === "sm" ? "0.6875rem" : "0.8125rem";

  return (
    <span
      className="dir-pill"
      style={{ color, background: flat ? "transparent" : `${color}1a`, fontSize: font }}
      title={`${label ?? "Price"} is ${word} ${Math.abs(pct).toFixed(2)}%`}
    >
      <span aria-hidden style={{ fontSize: "0.8em" }}>
        {arrow}
      </span>
      <span>
        {up && !flat ? "+" : ""}
        {pct.toFixed(2)}%
      </span>
      {label && (
        <span style={{ color: "var(--text-3)", fontWeight: 500, fontSize: "0.85em" }}>{label}</span>
      )}
    </span>
  );
}
