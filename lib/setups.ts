/**
 * Trade setups: the plain-English version of what a model is saying.
 *
 * One instrument produces up to one setup per model, so a symbol normally has
 * several live at once. Each carries its own levels and its own risk read, and
 * they are deliberately allowed to disagree.
 */

import { DEFAULTS, type LiveSignal, type Metrics } from "./strategy";
import type { ForwardTest } from "./validate";

export type RiskLevel = "low" | "medium" | "high" | "very high";

export type RiskFlag = {
  key: string;
  label: string;
  detail: string;
  level: "ok" | "warn" | "bad";
};

export type Setup = {
  modelId: string;
  model: string;
  family: string;
  status: "new" | "open"; // a fresh trigger, or a position already running
  direction: "long" | "short";
  /** Where the order fills. Null price means "at the next bar's open". */
  entry: number;
  entryNote: string;
  stop: number;
  stopPct: number;
  /** Partial at 1R, then the rule's own exit at 2R. */
  tp1: number;
  tp2: number;
  tp1Pct: number;
  tp2Pct: number;
  rr: number;
  /** Cash figures for the configured account size. */
  size: number;
  notional: number;
  riskCash: number;
  rewardCash: number;
  risk: RiskLevel;
  riskScore: number; // 0 (safest) to 100
  flags: RiskFlag[];
  summary: string;
  openPnlPct: number | null;
  barsHeld: number;
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Matches DEFAULTS.adxMin in strategy.ts. */
const DEFAULT_ADX_MIN = 20;

export function buildSetup(
  modelId: string,
  model: string,
  family: string,
  sig: LiveSignal,
  metrics: Metrics,
  opts: { capital?: number; riskPct?: number; forward?: ForwardTest | null } = {},
): Setup | null {
  // Only an actionable trigger or a live position is a setup. FLAT is not.
  const isNew = sig.action === "BUY" || sig.action === "SELL";
  const isOpen = sig.state !== "flat";
  if (!isNew && !isOpen) return null;
  if (sig.stop == null || sig.target == null) return null;

  // One source of truth: the desk, the order tickets and the backtest all size
  // off the same account, so a change here can never disagree with the metrics.
  const capital = opts.capital ?? DEFAULTS.initialCapital;
  const riskPct = opts.riskPct ?? 2;

  const direction: "long" | "short" =
    sig.state !== "flat" ? (sig.state as "long" | "short") : sig.action === "BUY" ? "long" : "short";
  const dir = direction === "long" ? 1 : -1;

  const entry = sig.entryPrice ?? sig.price;
  const stopDist = Math.abs(entry - sig.stop);
  if (!(stopDist > 0)) return null;

  // The rule exits fully at 2R. 1R is offered as a partial, which is why the
  // target is presented as a zone rather than a single line.
  const tp1 = entry + dir * stopDist;
  const tp2 = sig.target;

  const size = Math.min((capital * (riskPct / 100)) / stopDist, capital / entry);
  const rr = Math.abs(tp2 - entry) / stopDist;

  const atrPct = (sig.atr / sig.price) * 100;
  const pf = Number.isFinite(metrics.profitFactor) ? metrics.profitFactor : 3;

  const flags: RiskFlag[] = [
    {
      key: "sample",
      label: `${metrics.trades} backtested trades`,
      detail:
        metrics.trades >= 20
          ? "Enough history to mean something."
          : metrics.trades >= 10
            ? "Thin but usable sample."
            : "Too few trades to judge this model on this symbol.",
      level: metrics.trades >= 20 ? "ok" : metrics.trades >= 10 ? "warn" : "bad",
    },
    {
      key: "edge",
      label: `Profit factor ${pf.toFixed(2)}`,
      detail:
        pf >= 1.3
          ? "This rule has paid on this symbol."
          : pf >= 1
            ? "Barely break-even historically."
            : "This rule has lost money on this symbol.",
      level: pf >= 1.3 ? "ok" : pf >= 1 ? "warn" : "bad",
    },
    {
      key: "regime",
      label: `ADX ${sig.adx.toFixed(0)}`,
      detail:
        sig.adx >= 25
          ? "A real trend is in place."
          : sig.adx >= 20
            ? "Trend is present but weak."
            : "No trend: breakouts are likely to fail here.",
      level: sig.adx >= 25 ? "ok" : sig.adx >= 20 ? "warn" : "bad",
    },
    {
      key: "volatility",
      label: `ATR ${atrPct.toFixed(2)}% of price`,
      detail:
        atrPct <= 1.5
          ? "Calm: the stop sits close to entry."
          : atrPct <= 3
            ? "Normal volatility for this timeframe."
            : "Volatile: the stop has to sit far away, so position size shrinks.",
      level: atrPct <= 1.5 ? "ok" : atrPct <= 3 ? "warn" : "bad",
    },
    {
      key: "drawdown",
      label: `Worst drawdown ${metrics.maxDrawdownPct.toFixed(1)}%`,
      detail:
        metrics.maxDrawdownPct > -10
          ? "Historically shallow drawdowns."
          : metrics.maxDrawdownPct > -20
            ? "Expect double-digit equity dips."
            : "This model has bled badly here before.",
      level: metrics.maxDrawdownPct > -10 ? "ok" : metrics.maxDrawdownPct > -20 ? "warn" : "bad",
    },
  ];

  const fw = opts.forward ?? null;
  if (fw) {
    const ok = fw.verdict === "holds up";
    flags.push({
      key: "forward",
      label: `Forward test: ${fw.verdict}`,
      detail: fw.verdictNote,
      level: ok ? "ok" : fw.verdict === "degrades" ? "warn" : fw.verdict === "fails" ? "bad" : "warn",
    });
  }

  const blended =
    100 *
    clamp01(
      0.3 * (1 - clamp01(metrics.trades / 20)) +
        0.3 * (1 - clamp01(pf / 1.6)) +
        0.2 * (1 - clamp01((sig.adx - 12) / 20)) +
        0.2 * clamp01(atrPct / 4),
    );

  // Floors, not just weights. A blend let a model with a profit factor of 0.51,
  // meaning it has LOST money on this symbol, still print "low risk" because a
  // calm ATR and a strong ADX averaged the failure away. These conditions are
  // disqualifying on their own and must not be diluted by the others.
  const floors: number[] = [];
  if (pf < 1) floors.push(70); // the rule loses money here
  if (metrics.trades < 10) floors.push(60); // no basis to judge it at all
  if (sig.adx < DEFAULT_ADX_MIN) floors.push(50); // no trend for a trend rule
  if (atrPct > 5) floors.push(50); // stop must sit a long way off
  // The forward test is the strongest single signal we have: a rule that made
  // money historically but loses on recent unseen bars is the classic trap.
  if (fw?.verdict === "fails") floors.push(75);
  if (fw?.verdict === "degrades") floors.push(45);
  if (fw?.verdict === "not enough trades") floors.push(40);

  const riskScore = Math.round(Math.max(blended, ...floors, 0));
  const risk: RiskLevel =
    riskScore < 30 ? "low" : riskScore < 50 ? "medium" : riskScore < 70 ? "high" : "very high";

  if (pf < 1) {
    flags.push({
      key: "disqualifier",
      label: "Negative edge",
      detail:
        "This model has lost money on this symbol historically, so the risk grade is floored regardless of how calm the tape looks.",
      level: "bad",
    });
  }

  const verb = direction === "long" ? "Buy" : "Sell short";
  const summary = isNew
    ? `${verb} at about ${fmt(entry)} on the next bar. Exit at ${fmt(sig.stop)} if wrong, take profit between ${fmt(tp1)} and ${fmt(tp2)}. Risking ${money(size * stopDist)} to make ${money(size * Math.abs(tp2 - entry))}.`
    : `Already ${direction}, filled at ${fmt(entry)}. Stop stays at ${fmt(sig.stop)}, profit zone ${fmt(tp1)} to ${fmt(tp2)}.`;

  return {
    modelId,
    model,
    family,
    status: isNew ? "new" : "open",
    direction,
    entry,
    entryNote: isNew ? "fills at the next bar's open" : "already filled",
    stop: sig.stop,
    stopPct: (stopDist / entry) * 100,
    tp1,
    tp2,
    tp1Pct: (Math.abs(tp1 - entry) / entry) * 100,
    tp2Pct: (Math.abs(tp2 - entry) / entry) * 100,
    rr,
    size,
    notional: size * entry,
    riskCash: size * stopDist,
    rewardCash: size * Math.abs(tp2 - entry),
    risk,
    riskScore,
    flags,
    summary,
    openPnlPct: sig.openPnlPct,
    barsHeld: sig.barsSinceSignal,
  };
}

function fmt(v: number) {
  const d = v >= 1000 ? 2 : v >= 1 ? 3 : 6;
  return v.toLocaleString(undefined, { maximumFractionDigits: d });
}
function money(v: number) {
  return `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}
