/**
 * Validation: forward testing and model-agreement statistics.
 *
 * WHAT A FORWARD TEST IS HERE, PRECISELY
 * ---------------------------------------
 * No parameters are fitted anywhere in this project. Every model ships fixed,
 * conventional settings (EMA 50/200, RSI 14, ATR 14). So splitting the data is
 * NOT guarding against curve-fitting in the classic sense: there is no fit to
 * over-tune.
 *
 * What it does test is regime persistence. A rule can look excellent across a
 * long history purely because one stretch of it suited that rule, and be dead
 * in the recent tape. Holding out the most recent slice and scoring only trades
 * that opened inside it answers the question that actually matters: is this
 * edge still working NOW.
 *
 * Statistics are reported in R multiples, not currency, because R is
 * independent of position size and compounding. That makes the two windows
 * directly comparable without rebasing equity.
 */

import type { Candle } from "./indicators";
import { backtest, DEFAULTS, type Params, type Trade } from "./strategy";
import { getStrategy, STRATEGIES } from "./strategies";

export type SegmentStats = {
  bars: number;
  from: number;
  to: number;
  trades: number;
  winRatePct: number;
  profitFactor: number | null; // null when there are no losers
  expectancyR: number;
  totalR: number;
  maxDrawdownR: number;
};

export type Verdict = "holds up" | "degrades" | "fails" | "not enough trades";

export type ForwardTest = {
  splitRatio: number;
  inSample: SegmentStats;
  outOfSample: SegmentStats;
  verdict: Verdict;
  verdictNote: string;
};

function statsFrom(trades: Trade[], bars: number, from: number, to: number): SegmentStats {
  const wins = trades.filter((t) => t.pnl > 0);
  const grossWin = wins.reduce((a, t) => a + t.rMultiple, 0);
  const grossLoss = -trades.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.rMultiple, 0);
  const totalR = trades.reduce((a, t) => a + t.rMultiple, 0);

  // Drawdown of the cumulative-R curve: how deep a losing run went, in units
  // of the risk taken per trade.
  let peak = 0;
  let running = 0;
  let maxDd = 0;
  for (const t of trades) {
    running += t.rMultiple;
    peak = Math.max(peak, running);
    maxDd = Math.min(maxDd, running - peak);
  }

  return {
    bars,
    from,
    to,
    trades: trades.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? null : 0,
    expectancyR: trades.length ? totalR / trades.length : 0,
    totalR,
    maxDrawdownR: maxDd,
  };
}

/**
 * Split the series in two and score each window separately.
 *
 * The out-of-sample run is given the bars immediately before the cut so its
 * indicators are warm at the boundary. That is not lookahead: warmup only ever
 * reads data older than the trade. Only trades that OPEN at or after the cut
 * are counted.
 */
export function forwardTest(
  candles: Candle[],
  p: Params = DEFAULTS,
  strategyId: string = STRATEGIES[0].id,
  splitRatio = 0.6,
): ForwardTest | null {
  const warmup = getStrategy(strategyId).warmup + 10;
  const cut = Math.floor(candles.length * splitRatio);
  if (cut <= warmup || candles.length - cut <= warmup / 2) return null;

  const cutTime = candles[cut].time;

  // In-sample: a clean run over the first window only.
  const isRun = backtest(candles.slice(0, cut), p, strategyId);

  // Out-of-sample: warm the indicators on prior bars, then count only the
  // trades that open inside the held-out window.
  const oosRun = backtest(candles.slice(Math.max(0, cut - warmup)), p, strategyId);
  const oosTrades = oosRun.trades.filter((t) => t.entryTime >= cutTime);

  const inSample = statsFrom(isRun.trades, cut, candles[0].time, cutTime);
  const outOfSample = statsFrom(
    oosTrades,
    candles.length - cut,
    cutTime,
    candles[candles.length - 1].time,
  );

  const { verdict, note } = judge(inSample, outOfSample);
  return { splitRatio, inSample, outOfSample, verdict, verdictNote: note };
}

/** Below this, expectancy is indistinguishable from breaking even. */
const FLAT_R = 0.05;

function judge(is: SegmentStats, oos: SegmentStats): { verdict: Verdict; note: string } {
  const a = is.expectancyR.toFixed(2);
  const b = oos.expectancyR.toFixed(2);

  if (oos.trades < 5) {
    return {
      verdict: "not enough trades",
      note: `Only ${oos.trades} trade${oos.trades === 1 ? "" : "s"} in the held-out window. Nothing can be concluded either way.`,
    };
  }

  if (oos.expectancyR <= 0) {
    return {
      verdict: "fails",
      note:
        is.expectancyR > 0
          ? `Made ${a}R per trade in the older window but ${b}R on recent unseen bars. The edge is not there now.`
          : `Lost money in both windows: ${a}R per trade before, ${b}R since. This rule does not work on this instrument.`,
    };
  }

  // Positive but too small to distinguish from break-even after costs.
  if (oos.expectancyR < FLAT_R) {
    return {
      verdict: "degrades",
      note: `Effectively break-even on recent unseen bars at ${b}R per trade, against ${a}R before. Too close to zero to trade on.`,
    };
  }

  // Profitable now, but it was not profitable before. There was no edge to
  // persist, so this is far weaker evidence than a rule that worked in both.
  if (is.expectancyR <= 0) {
    return {
      verdict: "degrades",
      note: `Positive recently (${b}R per trade) but negative in the older window (${a}R). Nothing persisted here, so this is more likely a small-sample swing than a real edge.`,
    };
  }

  // Losing more than half the edge is a meaningful deterioration.
  if (oos.expectancyR < is.expectancyR * 0.5) {
    return {
      verdict: "degrades",
      note: `Still positive but weaker: ${a}R per trade before, ${b}R since. Treat the older result as optimistic.`,
    };
  }

  return {
    verdict: "holds up",
    note: `Profitable in both windows: ${a}R per trade before, ${b}R on recent unseen bars. The edge persisted.`,
  };
}

/* -------------------------------------------------------------------------
 * Model agreement.
 *
 * A vote count ("5 of 7 models are long") is close to meaningless on its own:
 * if the models are near-copies of each other, five agreeing votes are one
 * opinion counted five times. This measures how independent they actually are,
 * so the consensus can be read honestly.
 * ---------------------------------------------------------------------- */

export type Agreement = {
  /** Mean pairwise correlation of the models' bar-by-bar position series. */
  meanCorrelation: number;
  /** Highest correlated pair, the one most likely to be double counting. */
  mostSimilar: { a: string; b: string; r: number } | null;
  leastSimilar: { a: string; b: string; r: number } | null;
  /** Effective independent opinions, from the average correlation. */
  effectiveModels: number;
  interpretation: string;
};

/** Position of each bar under a strategy: +1 long, -1 short, 0 flat. */
function positionSeries(candles: Candle[], p: Params, strategyId: string): number[] {
  const { series } = backtest(candles, p, strategyId);
  const pos = new Array<number>(candles.length).fill(0);
  let cur = 0;
  for (let i = 0; i < candles.length; i++) {
    if (cur === 0) {
      if (series.longEntry[i]) cur = 1;
      else if (series.shortEntry[i]) cur = -1;
    } else if (cur === 1 && series.longExit[i]) cur = 0;
    else if (cur === -1 && series.shortExit[i]) cur = 0;
    pos[i] = cur;
  }
  return pos;
}

function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    sa += a[i];
    sb += b[i];
  }
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  // A model that never takes a position has zero variance: undefined, not zero
  // correlation. Reporting 0 would understate agreement, so it is skipped.
  if (da <= 0 || db <= 0) return NaN;
  return num / Math.sqrt(da * db);
}

export function modelAgreement(candles: Candle[], p: Params = DEFAULTS): Agreement {
  const series = STRATEGIES.map((s) => ({
    id: s.id,
    label: s.label,
    pos: positionSeries(candles, p, s.id),
  }));

  const pairs: { a: string; b: string; r: number }[] = [];
  for (let i = 0; i < series.length; i++) {
    for (let j = i + 1; j < series.length; j++) {
      const r = pearson(series[i].pos, series[j].pos);
      if (Number.isFinite(r)) pairs.push({ a: series[i].label, b: series[j].label, r });
    }
  }

  if (!pairs.length) {
    return {
      meanCorrelation: 0,
      mostSimilar: null,
      leastSimilar: null,
      effectiveModels: STRATEGIES.length,
      interpretation: "Not enough positions taken to measure agreement.",
    };
  }

  const mean = pairs.reduce((a, x) => a + x.r, 0) / pairs.length;
  const sorted = [...pairs].sort((x, y) => y.r - x.r);

  // Effective sample size under equicorrelation: n / (1 + (n-1) * rho).
  // With rho = 0 the models are independent and all n count; with rho = 1 they
  // are the same model and only one does.
  const n = STRATEGIES.length;
  const rho = Math.max(0, mean);
  const effective = n / (1 + (n - 1) * rho);

  const interpretation =
    mean > 0.7
      ? `The models are largely the same bet (mean correlation ${mean.toFixed(2)}). A big majority is roughly ${effective.toFixed(1)} independent opinions, not ${n}.`
      : mean > 0.4
        ? `The models overlap a fair amount (mean correlation ${mean.toFixed(2)}), worth about ${effective.toFixed(1)} independent opinions out of ${n}.`
        : `The models are fairly independent (mean correlation ${mean.toFixed(2)}), worth about ${effective.toFixed(1)} of ${n} independent opinions, so agreement between them carries real information.`;

  return {
    meanCorrelation: mean,
    mostSimilar: sorted[0],
    leastSimilar: sorted[sorted.length - 1],
    effectiveModels: effective,
    interpretation,
  };
}
