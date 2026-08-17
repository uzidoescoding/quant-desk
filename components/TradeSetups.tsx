"use client";

import { useState } from "react";
import type { RiskLevel, Setup } from "@/lib/setups";
import { DEFAULTS } from "@/lib/strategy";
import Info from "./Info";

const RISK_COLOR: Record<RiskLevel, string> = {
  low: "var(--up)",
  medium: "var(--warn)",
  high: "#ff9f0a",
  "very high": "var(--down)",
};

const FLAG_COLOR = { ok: "var(--up)", warn: "var(--warn)", bad: "var(--down)" } as const;

export default function TradeSetups({
  setups,
  symbol,
  timeframe,
  loading,
  decimals,
}: {
  setups: Setup[];
  symbol: string;
  timeframe: string;
  loading: boolean;
  decimals: number;
}) {
  const [openId, setOpenId] = useState<string | null>(null);

  const fmt = (v: number) =>
    v.toLocaleString(undefined, { maximumFractionDigits: decimals });
  const money = (v: number) =>
    `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  return (
    <div className="material relative p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="t-title">Trade setups on {symbol}</h3>
        <p className="t-caption">
          {loading ? "building…" : `${setups.length} live · ${timeframe}`}
        </p>
      </div>

      <p className="t-caption mt-1">
        Every model with a live trigger or an open position, written out as an order you could
        actually place. Sizing assumes {money(DEFAULTS.initialCapital)} at 2% risk, unlevered.
        They are allowed to disagree: that disagreement is the signal.
      </p>

      {!loading && setups.length === 0 && (
        <p className="t-body mt-4" style={{ color: "var(--text-2)" }}>
          No model has a live trigger or an open position on {symbol} right now. Nothing to place.
        </p>
      )}

      <div className="mt-4 space-y-3">
        {setups.map((s) => {
          const long = s.direction === "long";
          const sideColor = long ? "var(--up)" : "var(--down)";
          const expanded = openId === s.modelId;

          return (
            <div key={s.modelId} className="setup">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span
                  className="rounded-full px-2 py-0.5 text-[0.6875rem] font-bold"
                  style={{ color: sideColor, background: `${sideColor}1a`, border: `1px solid ${sideColor}33` }}
                >
                  {long ? "LONG" : "SHORT"}
                </span>
                <span className="t-body font-semibold">{s.model}</span>
                <span className="t-caption">{s.family}</span>

                <span
                  className="t-caption rounded-full px-2 py-0.5 font-semibold"
                  style={{
                    color: s.status === "new" ? "var(--accent)" : "var(--text-3)",
                    background: s.status === "new" ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  {s.status === "new" ? "new trigger" : `open ${s.barsHeld} bars`}
                </span>

                <span className="ml-auto flex items-center gap-2">
                  {s.openPnlPct != null && (
                    <span
                      className="tnum t-caption font-semibold"
                      style={{ color: s.openPnlPct >= 0 ? "var(--up)" : "var(--down)" }}
                    >
                      {s.openPnlPct >= 0 ? "+" : ""}
                      {s.openPnlPct.toFixed(2)}%
                    </span>
                  )}
                  <span
                    className="t-caption rounded-full px-2 py-0.5 font-semibold"
                    style={{ color: RISK_COLOR[s.risk], background: `${RISK_COLOR[s.risk]}1a` }}
                    title={`Risk score ${s.riskScore}/100, lower is safer`}
                  >
                    {s.risk} risk
                  </span>
                </span>
              </div>

              {/* The three levels, in the order a trader reads them. */}
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <Level
                  k="Entry"
                  info="entry"
                  v={fmt(s.entry)}
                  sub={s.entryNote}
                  color="var(--text)"
                />
                <Level
                  k="Stop loss"
                  info="stop"
                  v={fmt(s.stop)}
                  sub={`${s.stopPct.toFixed(2)}% away · risk ${money(s.riskCash)}`}
                  color="var(--down)"
                />
                <Level
                  k="Take profit zone"
                  info="target"
                  v={`${fmt(s.tp1)} → ${fmt(s.tp2)}`}
                  sub={`${s.tp1Pct.toFixed(2)}% to ${s.tp2Pct.toFixed(2)}% · pays ${money(s.rewardCash)}`}
                  color="var(--up)"
                />
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="t-caption">
                  Reward to risk<Info term="rr" />{" "}
                  <b className="tnum" style={{ color: s.rr >= 2 ? "var(--up)" : "var(--text-2)" }}>
                    {s.rr.toFixed(2)} : 1
                  </b>
                </span>
                <span className="t-caption">
                  <Info term="position" />Size <b className="tnum">{s.size < 1 ? s.size.toFixed(4) : s.size.toFixed(2)}</b> units,{" "}
                  <b className="tnum">{money(s.notional)}</b> notional
                </span>
                <button
                  onClick={() => setOpenId(expanded ? null : s.modelId)}
                  className="chip pressable ml-auto"
                  aria-expanded={expanded}
                >
                  {expanded ? "Hide risk detail" : "Risk detail"}
                </button>
              </div>

              <p className="t-caption mt-2.5" style={{ color: "var(--text-2)" }}>
                {s.summary}
              </p>

              {expanded && (
                <div className="mt-3 space-y-1.5 border-t pt-3" style={{ borderColor: "var(--hairline)" }}>
                  {s.flags.map((f) => (
                    <div key={f.key} className="flex items-baseline gap-2">
                      <span
                        className="mt-1 inline-block size-1.5 shrink-0 rounded-full"
                        style={{ background: FLAG_COLOR[f.level] }}
                      />
                      <span className="t-caption">
                        <b style={{ color: "var(--text-2)" }}>{f.label}</b> {f.detail}
                      </span>
                    </div>
                  ))}
                  <p className="t-caption pt-1">
                    Risk score <b className="tnum">{s.riskScore}/100</b>, lower is safer. Weighted
                    toward sample size and historical edge, because a model with neither makes
                    every other number here meaningless.
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <p className="t-caption mt-4">
        The profit zone spans 1R to 2R. The mechanical rule exits the whole position at 2R
        (4×ATR); 1R is offered as a partial if you prefer to bank early. Levels are fixed at entry
        and do not trail.
      </p>
    </div>
  );
}

function Level({
  k,
  v,
  sub,
  color,
  info,
}: {
  k: string;
  v: string;
  sub: string;
  color: string;
  info?: Parameters<typeof Info>[0]["term"];
}) {
  return (
    <div className="rounded-xl px-3 py-2" style={{ background: `${color}0d`, borderLeft: `3px solid ${color}` }}>
      <p className="t-label" style={{ color }}>
        {k}
        {info && <Info term={info} />}
      </p>
      <p className="tnum t-title mt-0.5" style={{ color }}>
        {v}
      </p>
      <p className="t-caption">{sub}</p>
    </div>
  );
}
