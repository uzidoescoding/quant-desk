/**
 * Strategy + backtest engine - the TypeScript twin of backtest/strategy.py.
 *
 * Execution model is identical and deliberately conservative:
 *   - signals are read on a bar's CLOSE and filled at the NEXT bar's OPEN
 *   - stops/targets are checked intrabar against each bar's high/low
 *   - a bar containing both the stop and the target is assumed to hit the stop
 *   - commission and adverse slippage are charged on every fill
 */

import { adx, atr, Candle, ema, rsi } from "./indicators";
import { DEFAULT_STRATEGY, getStrategy } from "./strategies";

export type Params = {
  emaFast: number;
  emaSlow: number;
  rsiLen: number;
  atrLen: number;
  adxLen: number;
  adxMin: number;
  rsiConfirm: number;
  rsiOverbought: number;
  rsiOversold: number;
  atrStopMult: number;
  atrTpMult: number;
  riskPerTrade: number;
  maxLeverage: number;
  initialCapital: number;
  commission: number;
  slippage: number;
  allowShorts: boolean;
};

export const DEFAULTS: Params = {
  emaFast: 50,
  emaSlow: 200,
  rsiLen: 14,
  atrLen: 14,
  adxLen: 14,
  adxMin: 20,
  rsiConfirm: 50,
  rsiOverbought: 70,
  rsiOversold: 30,
  atrStopMult: 2,
  atrTpMult: 4,
  riskPerTrade: 0.02,
  maxLeverage: 1,
  initialCapital: 1_000,
  commission: 0.001,
  slippage: 0.0005,
  allowShorts: true,
};

export type Series = {
  emaFast: number[];
  emaSlow: number[];
  rsi: number[];
  atr: number[];
  adx: number[];
  plusDI: number[];
  minusDI: number[];
  longEntry: boolean[];
  shortEntry: boolean[];
  longExit: boolean[];
  shortExit: boolean[];
};

export type Trade = {
  direction: "long" | "short";
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  size: number;
  pnl: number;
  rMultiple: number;
  barsHeld: number;
  reason: "stop" | "target" | "signal";
};

export type Metrics = {
  netProfit: number;
  netProfitPct: number;
  finalEquity: number;
  cagrPct: number;
  trades: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  sharpe: number;
  sortino: number;
  expectancy: number;
  avgR: number;
  avgWin: number;
  avgLoss: number;
  grossProfit: number;
  grossLoss: number;
  years: number;
};

export function computeSeries(
  c: Candle[],
  p: Params = DEFAULTS,
  strategyId: string = DEFAULT_STRATEGY,
): Series {
  const close = c.map((b) => b.close);
  const a = atr(c, p.atrLen);
  const d = adx(c, p.adxLen);

  // The chart always draws EMA50/200 and the RSI/ADX read-out, whichever model
  // is selected, so these are computed independently of the signal rules.
  const sig = getStrategy(strategyId).signals(c, {
    adxMin: p.adxMin,
    rsiConfirm: p.rsiConfirm,
    rsiOverbought: p.rsiOverbought,
    rsiOversold: p.rsiOversold,
    allowShorts: p.allowShorts,
  });

  return {
    emaFast: ema(close, p.emaFast),
    emaSlow: ema(close, p.emaSlow),
    rsi: rsi(close, p.rsiLen),
    atr: a,
    adx: d.adx,
    plusDI: d.plusDI,
    minusDI: d.minusDI,
    ...sig,
  };
}

type OpenPos = {
  dir: 1 | -1;
  entryPrice: number;
  entryTime: number;
  size: number;
  stop: number;
  tp: number;
  riskAmount: number;
  barsHeld: number;
};

export function backtest(
  c: Candle[],
  p: Params = DEFAULTS,
  strategyId: string = DEFAULT_STRATEGY,
) {
  const s = computeSeries(c, p, strategyId);
  const trades: Trade[] = [];
  const equityCurve: { time: number; value: number }[] = [];

  let equity = p.initialCapital;
  let pos: OpenPos | null = null;
  let pendingEntry: 0 | 1 | -1 = 0;
  let pendingExit = false;

  const fill = (price: number, dir: number, isEntry: boolean) =>
    price * (1 + (isEntry ? dir : -dir) * p.slippage);

  const closePos = (exitPrice: number, time: number, reason: Trade["reason"]) => {
    if (!pos) return;
    const gross = (exitPrice - pos.entryPrice) * pos.size * pos.dir;
    const fees = (pos.entryPrice * pos.size + exitPrice * pos.size) * p.commission;
    const pnl = gross - fees;
    equity += pnl;
    trades.push({
      direction: pos.dir === 1 ? "long" : "short",
      entryTime: pos.entryTime,
      exitTime: time,
      entryPrice: pos.entryPrice,
      exitPrice,
      size: pos.size,
      pnl,
      rMultiple: pos.riskAmount ? pnl / pos.riskAmount : 0,
      barsHeld: pos.barsHeld,
      reason,
    });
    pos = null;
  };

  for (let i = 0; i < c.length; i++) {
    const bar = c[i];

    // A. fill orders queued on the previous close, at this bar's open
    if (pos && pendingExit) closePos(fill(bar.open, pos.dir, false), bar.time, "signal");
    pendingExit = false;

    if (!pos && pendingEntry !== 0 && Number.isFinite(s.atr[i]) && s.atr[i] > 0) {
      const dir = pendingEntry;
      const entryPrice = fill(bar.open, dir, true);
      const stopDist = p.atrStopMult * s.atr[i];
      const size = Math.min(
        (equity * p.riskPerTrade) / stopDist,
        (equity * p.maxLeverage) / entryPrice,
      );
      if (size > 0) {
        pos = {
          dir,
          entryPrice,
          entryTime: bar.time,
          size,
          stop: entryPrice - dir * stopDist,
          tp: entryPrice + dir * p.atrTpMult * s.atr[i],
          riskAmount: size * stopDist,
          barsHeld: 0,
        };
      }
    }
    pendingEntry = 0;

    // B. intrabar stop / target
    if (pos) {
      pos.barsHeld++;
      const hitStop = pos.dir === 1 ? bar.low <= pos.stop : bar.high >= pos.stop;
      const hitTp = pos.dir === 1 ? bar.high >= pos.tp : bar.low <= pos.tp;

      if (hitStop) {
        // GAP THROUGH THE STOP. If the bar OPENED beyond the stop, that price
        // was never available: the fill is the open, not the stop. Filling at
        // the stop regardless silently understates every gap loss, which is
        // exactly how a backtest flatters itself. It matters most on futures,
        // where a contract roll can gap ~50% overnight, and on earnings gaps.
        const gapped = pos.dir === 1 ? bar.open < pos.stop : bar.open > pos.stop;
        const exitPrice = gapped ? bar.open : pos.stop;
        closePos(fill(exitPrice, pos.dir, false), bar.time, "stop");
      } else if (hitTp) {
        // A favourable gap through the target would fill BETTER than the target.
        // We keep the target price, staying pessimistic on both sides.
        closePos(fill(pos.tp, pos.dir, false), bar.time, "target");
      }
    }

    // C. read this close, queue orders for the next open
    if (!pos) {
      if (s.longEntry[i]) pendingEntry = 1;
      else if (s.shortEntry[i]) pendingEntry = -1;
    } else if (pos.dir === 1 && s.longExit[i]) {
      pendingExit = true;
      if (s.shortEntry[i]) pendingEntry = -1;
    } else if (pos.dir === -1 && s.shortExit[i]) {
      pendingExit = true;
      if (s.longEntry[i]) pendingEntry = 1;
    }

    const unrealised = pos ? (bar.close - pos.entryPrice) * pos.size * pos.dir : 0;
    equityCurve.push({ time: bar.time, value: equity + unrealised });
  }

  // `pos` is whatever the strategy is still holding on the final bar - the
  // live read-out uses it directly instead of re-deriving it from the trades.
  return {
    series: s,
    trades,
    equityCurve,
    openPosition: pos as OpenPos | null,
    pendingEntry: pendingEntry as 0 | 1 | -1,
    metrics: metrics(trades, equityCurve, p),
  };
}

function metrics(
  trades: Trade[],
  curve: { time: number; value: number }[],
  p: Params,
): Metrics {
  const finalEquity = curve.length ? curve[curve.length - 1].value : p.initialCapital;
  const netProfit = finalEquity - p.initialCapital;

  const spanSec = curve.length > 1 ? curve[curve.length - 1].time - curve[0].time : 0;
  const years = Math.max(spanSec / (365.25 * 86400), 1e-9);
  const barsPerYear = curve.length / years;

  const rets: number[] = [];
  for (let i = 1; i < curve.length; i++) {
    const prev = curve[i - 1].value;
    if (prev > 0) rets.push(curve[i].value / prev - 1);
  }
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const sd = stdev(rets, mean);
  const downside = rets.filter((r) => r < 0);
  const dsd = stdev(downside, downside.length ? downside.reduce((a, b) => a + b, 0) / downside.length : 0);

  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(barsPerYear) : 0;
  const sortino = dsd > 0 ? (mean / dsd) * Math.sqrt(barsPerYear) : 0;

  let peak = -Infinity;
  let maxDd = 0;
  for (const pt of curve) {
    peak = Math.max(peak, pt.value);
    if (peak > 0) maxDd = Math.min(maxDd, pt.value / peak - 1);
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossProfit = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = -losses.reduce((a, t) => a + t.pnl, 0);

  return {
    netProfit,
    netProfitPct: (netProfit / p.initialCapital) * 100,
    finalEquity,
    cagrPct: finalEquity > 0 ? ((finalEquity / p.initialCapital) ** (1 / years) - 1) * 100 : 0,
    trades: trades.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    maxDrawdownPct: maxDd * 100,
    sharpe,
    sortino,
    expectancy: trades.length ? trades.reduce((a, t) => a + t.pnl, 0) / trades.length : 0,
    avgR: trades.length ? trades.reduce((a, t) => a + t.rMultiple, 0) / trades.length : 0,
    avgWin: wins.length ? grossProfit / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    grossProfit,
    grossLoss,
    years,
  };
}

function stdev(v: number[], mean: number) {
  if (v.length < 2) return 0;
  return Math.sqrt(v.reduce((a, x) => a + (x - mean) ** 2, 0) / (v.length - 1));
}

/* -------------------------------------------------------------------------
 * Live read-out: what the strategy says about the most recent bar.
 * ---------------------------------------------------------------------- */
export type LiveSignal = {
  action: "BUY" | "SELL" | "HOLD" | "FLAT";
  state: "long" | "short" | "flat";
  reason: string;
  price: number;
  rsi: number;
  adx: number;
  atr: number;
  emaFast: number;
  emaSlow: number;
  trendUp: boolean;
  barsSinceSignal: number;
  stop: number | null;
  target: number | null;
  riskRewardPct: { stop: number; target: number } | null;
  openPnlPct: number | null;
  entryPrice: number | null;
  /** When the open position was filled, so the desk can show how long it has run. */
  entryTime: number | null;
};

/**
 * How an open (or queued) trade is doing at a given mark.
 *
 * Lives here rather than in the component that draws it because every field
 * flips sign between long and short, and that is the easiest thing on the desk
 * to get backwards - a short showing a profit while it loses money is worse
 * than showing nothing. A pure function can be asserted against; JSX cannot.
 *
 * `toStopPct`/`toTargetPct` are the move PRICE still has to make, measured from
 * the mark. That is deliberately not the same as `riskRewardPct`, which is
 * measured from entry and does not change as the trade runs.
 */
export type TradeStats = {
  openPct: number;
  r: number;
  toStopPct: number;
  toTargetPct: number;
  /** 0 at the stop, 1 at the target, clamped. */
  progress: number;
};

export function openTradeStats(
  entry: number,
  stop: number,
  target: number,
  mark: number,
  dir: 1 | -1,
): TradeStats {
  const stopDist = Math.abs(entry - stop);
  const span = dir === 1 ? target - stop : stop - target;
  const travelled = dir === 1 ? mark - stop : stop - mark;

  return {
    openPct: ((mark - entry) / entry) * 100 * dir,
    r: stopDist > 0 ? ((mark - entry) * dir) / stopDist : 0,
    toStopPct: ((stop - mark) / mark) * 100,
    toTargetPct: ((target - mark) / mark) * 100,
    progress: span !== 0 ? Math.max(0, Math.min(1, travelled / span)) : 0,
  };
}

export function liveSignal(
  c: Candle[],
  p: Params = DEFAULTS,
  strategyId: string = DEFAULT_STRATEGY,
): LiveSignal | null {
  if (c.length < getStrategy(strategyId).warmup + 10) return null;
  const { series: s, openPosition: pos, pendingEntry } = backtest(c, p, strategyId);
  const i = c.length - 1;
  const last = c[i];
  const stopDist = p.atrStopMult * s.atr[i];

  // A fresh cross on the final bar is an order for the NEXT open - that is the
  // actionable BUY/SELL. Anything already open is a HOLD.
  let action: LiveSignal["action"];
  let reason: string;
  if (pendingEntry === 1) {
    action = "BUY";
    reason = `EMA${p.emaFast} crossed above EMA${p.emaSlow} - ADX ${s.adx[i].toFixed(0)}, RSI ${s.rsi[i].toFixed(0)}. Fills at the next open.`;
  } else if (pendingEntry === -1) {
    action = "SELL";
    reason = `EMA${p.emaFast} crossed below EMA${p.emaSlow} - ADX ${s.adx[i].toFixed(0)}, RSI ${s.rsi[i].toFixed(0)}. Fills at the next open.`;
  } else if (pos) {
    action = "HOLD";
    reason = `${pos.dir === 1 ? "Long" : "Short"} since ${new Date(pos.entryTime * 1000).toLocaleDateString()} - ${pos.barsHeld} bars held, trend intact`;
  } else {
    action = "FLAT";
    reason =
      s.adx[i] <= p.adxMin
        ? `Stand aside - ADX ${s.adx[i].toFixed(0)} is under the ${p.adxMin} trend threshold`
        : `Stand aside - waiting for an EMA${p.emaFast}/${p.emaSlow} cross`;
  }

  const dir = pos ? pos.dir : pendingEntry;
  const base = pos ? pos.entryPrice : last.close;

  return {
    action,
    state: pos ? (pos.dir === 1 ? "long" : "short") : "flat",
    reason,
    price: last.close,
    rsi: s.rsi[i],
    adx: s.adx[i],
    atr: s.atr[i],
    emaFast: s.emaFast[i],
    emaSlow: s.emaSlow[i],
    trendUp: s.emaFast[i] > s.emaSlow[i],
    barsSinceSignal: pos ? pos.barsHeld : -1,
    stop: pos ? pos.stop : dir !== 0 ? base - dir * stopDist : null,
    target: pos ? pos.tp : dir !== 0 ? base + dir * p.atrTpMult * s.atr[i] : null,
    riskRewardPct:
      dir !== 0
        ? { stop: (stopDist / base) * 100, target: ((p.atrTpMult * s.atr[i]) / base) * 100 }
        : null,
    openPnlPct: pos ? ((last.close - pos.entryPrice) / pos.entryPrice) * 100 * pos.dir : null,
    entryPrice: pos ? pos.entryPrice : null,
    entryTime: pos ? pos.entryTime : null,
  };
}
