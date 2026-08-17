/**
 * Strategy registry.
 *
 * Each entry only decides WHEN to be long or short. Position sizing, the ATR
 * bracket, commission, slippage and next-bar fills all live in the shared
 * engine in strategy.ts, so every model here is judged on the same terms and
 * the comparison table is apples to apples.
 */

import {
  adx,
  atr,
  bollinger,
  Candle,
  donchian,
  ema,
  macd,
  rsi,
  supertrend,
} from "./indicators";

export type SignalSet = {
  longEntry: boolean[];
  shortEntry: boolean[];
  longExit: boolean[];
  shortExit: boolean[];
};

export type StrategyParams = {
  adxMin: number;
  rsiConfirm: number;
  rsiOverbought: number;
  rsiOversold: number;
  allowShorts: boolean;
};

export type StrategyDef = {
  id: string;
  label: string;
  family: "Trend" | "Momentum" | "Breakout" | "Reversion";
  blurb: string;
  /** Bars of history the slowest input needs before any signal is trustworthy. */
  warmup: number;
  signals: (c: Candle[], p: StrategyParams) => SignalSet;
};

const blank = (n: number): SignalSet => ({
  longEntry: new Array(n).fill(false),
  shortEntry: new Array(n).fill(false),
  longExit: new Array(n).fill(false),
  shortExit: new Array(n).fill(false),
});

/** true on the bar where a first crosses above b. */
function crossUp(a: number[], b: number[], i: number) {
  return i > 0 && a[i] > b[i] && a[i - 1] <= b[i - 1];
}
function crossDn(a: number[], b: number[], i: number) {
  return i > 0 && a[i] < b[i] && a[i - 1] >= b[i - 1];
}

export const STRATEGIES: StrategyDef[] = [
  {
    id: "ema-cross",
    label: "EMA 50/200 + ADX",
    family: "Trend",
    blurb:
      "The house strategy. Golden/death cross, only when ADX confirms a real trend and RSI agrees with the direction.",
    warmup: 200,
    signals: (c, p) => {
      const close = c.map((b) => b.close);
      const fast = ema(close, 50);
      const slow = ema(close, 200);
      const r = rsi(close, 14);
      const d = adx(c, 14).adx;
      const s = blank(c.length);

      for (let i = 0; i < c.length; i++) {
        const up = crossUp(fast, slow, i);
        const dn = crossDn(fast, slow, i);
        const trending = d[i] > p.adxMin;
        s.longEntry[i] = i >= 200 && up && trending && r[i] > p.rsiConfirm;
        s.shortEntry[i] = p.allowShorts && i >= 200 && dn && trending && r[i] < p.rsiConfirm;
        s.longExit[i] = dn || (r[i] < p.rsiOverbought && i > 0 && r[i - 1] >= p.rsiOverbought);
        s.shortExit[i] = up || (r[i] > p.rsiOversold && i > 0 && r[i - 1] <= p.rsiOversold);
      }
      return s;
    },
  },
  {
    id: "ema-fast",
    label: "EMA 9/21",
    family: "Trend",
    blurb:
      "The same idea on a much shorter memory. Reacts to turns far sooner, at the cost of many more false starts in chop.",
    warmup: 21,
    signals: (c, p) => {
      const close = c.map((b) => b.close);
      const fast = ema(close, 9);
      const slow = ema(close, 21);
      const d = adx(c, 14).adx;
      const s = blank(c.length);

      for (let i = 0; i < c.length; i++) {
        const up = crossUp(fast, slow, i);
        const dn = crossDn(fast, slow, i);
        const trending = d[i] > p.adxMin;
        s.longEntry[i] = i >= 25 && up && trending;
        s.shortEntry[i] = p.allowShorts && i >= 25 && dn && trending;
        s.longExit[i] = dn;
        s.shortExit[i] = up;
      }
      return s;
    },
  },
  {
    id: "macd",
    label: "MACD 12/26/9",
    family: "Momentum",
    blurb:
      "Buys when the MACD line crosses above its signal line while the histogram is expanding. Momentum rather than price level.",
    warmup: 35,
    signals: (c, p) => {
      const close = c.map((b) => b.close);
      const m = macd(close);
      const s = blank(c.length);

      for (let i = 0; i < c.length; i++) {
        const up = crossUp(m.line, m.signal, i);
        const dn = crossDn(m.line, m.signal, i);
        s.longEntry[i] = i >= 35 && up && m.line[i] < 0; // cross from below zero
        s.shortEntry[i] = p.allowShorts && i >= 35 && dn && m.line[i] > 0;
        s.longExit[i] = dn;
        s.shortExit[i] = up;
      }
      return s;
    },
  },
  {
    id: "donchian",
    label: "Donchian 20 breakout",
    family: "Breakout",
    blurb:
      "The turtle rule. Long on a break of the 20-bar high, short on a break of the 20-bar low. Catches the start of big moves and bleeds in ranges.",
    warmup: 25,
    signals: (c, p) => {
      const ch = donchian(c, 20);
      const s = blank(c.length);

      for (let i = 0; i < c.length; i++) {
        if (!Number.isFinite(ch.upper[i])) continue;
        const brokeUp = c[i].close > ch.upper[i];
        const brokeDn = c[i].close < ch.lower[i];
        s.longEntry[i] = brokeUp;
        s.shortEntry[i] = p.allowShorts && brokeDn;
        s.longExit[i] = brokeDn;
        s.shortExit[i] = brokeUp;
      }
      return s;
    },
  },
  {
    id: "supertrend",
    label: "SuperTrend 10/3",
    family: "Trend",
    blurb:
      "ATR bands that ratchet behind price and flip on a close through them. A trailing-stop trend follower with very few whipsaws per move.",
    warmup: 20,
    signals: (c, p) => {
      const st = supertrend(c, 10, 3);
      const s = blank(c.length);

      for (let i = 1; i < c.length; i++) {
        const flipUp = st.dir[i] === 1 && st.dir[i - 1] === -1;
        const flipDn = st.dir[i] === -1 && st.dir[i - 1] === 1;
        s.longEntry[i] = i >= 20 && flipUp;
        s.shortEntry[i] = p.allowShorts && i >= 20 && flipDn;
        s.longExit[i] = flipDn;
        s.shortExit[i] = flipUp;
      }
      return s;
    },
  },
  {
    id: "bollinger-breakout",
    label: "Bollinger 20/2 breakout",
    family: "Breakout",
    blurb:
      "Trades expansion: long on a close above the upper band, short below the lower. Exits back at the middle band.",
    warmup: 25,
    signals: (c, p) => {
      const close = c.map((b) => b.close);
      const bb = bollinger(close, 20, 2);
      const s = blank(c.length);

      for (let i = 0; i < c.length; i++) {
        if (!Number.isFinite(bb.upper[i])) continue;
        s.longEntry[i] = close[i] > bb.upper[i];
        s.shortEntry[i] = p.allowShorts && close[i] < bb.lower[i];
        s.longExit[i] = close[i] < bb.mid[i];
        s.shortExit[i] = close[i] > bb.mid[i];
      }
      return s;
    },
  },
  {
    id: "rsi-reversion",
    label: "RSI 14 mean reversion",
    family: "Reversion",
    blurb:
      "The opposite bet to everything above: buys oversold, sells overbought. Included so you can see when an instrument is ranging rather than trending.",
    warmup: 20,
    signals: (c, p) => {
      const r = rsi(c.map((b) => b.close), 14);
      const s = blank(c.length);

      for (let i = 1; i < c.length; i++) {
        s.longEntry[i] = i >= 20 && r[i] > p.rsiOversold && r[i - 1] <= p.rsiOversold;
        s.shortEntry[i] =
          p.allowShorts && i >= 20 && r[i] < p.rsiOverbought && r[i - 1] >= p.rsiOverbought;
        s.longExit[i] = r[i] >= 55;
        s.shortExit[i] = r[i] <= 45;
      }
      return s;
    },
  },
];

export const DEFAULT_STRATEGY = "ema-cross";

export function getStrategy(id: string): StrategyDef {
  return STRATEGIES.find((s) => s.id === id) ?? STRATEGIES[0];
}

/** Read-only trend context shown alongside the comparison grid. */
export function trendContext(c: Candle[]) {
  const close = c.map((b) => b.close);
  const i = c.length - 1;
  const e50 = ema(close, 50);
  const e200 = ema(close, 200);
  const d = adx(c, 14);
  const a = atr(c, 14);

  return {
    price: close[i],
    ema50: e50[i],
    ema200: e200[i],
    structure: e50[i] > e200[i] ? "uptrend" : "downtrend",
    adx: d.adx[i],
    plusDI: d.plusDI[i],
    minusDI: d.minusDI[i],
    atr: a[i],
    atrPct: (a[i] / close[i]) * 100,
    rsi: rsi(close, 14)[i],
  };
}
