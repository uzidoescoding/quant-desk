/**
 * Indicators - a line-for-line mirror of backtest/strategy.py.
 *
 * Both sides use Wilder smoothing (pandas `ewm(alpha=1/n, adjust=False)`),
 * which is what TradingView's ta.rsi / ta.atr / ta.dmi use internally. If you
 * change a formula here, change it there too or the live signals will drift
 * away from the backtested ones.
 */

export type Candle = {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

/** Exponential MA - pandas ewm(span=n, adjust=False). */
export function ema(values: number[], n: number): number[] {
  const alpha = 2 / (n + 1);
  const out = new Array<number>(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = alpha * values[i] + (1 - alpha) * out[i - 1];
  }
  return out;
}

/** Wilder's smoothing - pandas ewm(alpha=1/n, adjust=False). */
export function rma(values: number[], n: number, from = 0): number[] {
  const alpha = 1 / n;
  const out = new Array<number>(values.length).fill(NaN);
  out[from] = values[from];
  for (let i = from + 1; i < values.length; i++) {
    out[i] = alpha * values[i] + (1 - alpha) * out[i - 1];
  }
  return out;
}

export function rsi(close: number[], n: number): number[] {
  const gains = new Array<number>(close.length).fill(0);
  const losses = new Array<number>(close.length).fill(0);
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1];
    gains[i] = d > 0 ? d : 0;
    losses[i] = d < 0 ? -d : 0;
  }
  // seed at index 1, matching pandas skipping the leading NaN from .diff()
  const avgGain = rma(gains, n, 1);
  const avgLoss = rma(losses, n, 1);

  return close.map((_, i) => {
    if (i === 0) return 50;
    // an unbroken up-run has zero average loss -> RSI is 100 by definition
    if (avgLoss[i] === 0) return 100;
    return 100 - 100 / (1 + avgGain[i] / avgLoss[i]);
  });
}

export function trueRange(c: Candle[]): number[] {
  return c.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;
    const pc = c[i - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - pc), Math.abs(bar.low - pc));
  });
}

export function atr(c: Candle[], n: number): number[] {
  return rma(trueRange(c), n);
}

export function adx(c: Candle[], n: number) {
  const plusDM = new Array<number>(c.length).fill(0);
  const minusDM = new Array<number>(c.length).fill(0);
  for (let i = 1; i < c.length; i++) {
    const up = c[i].high - c[i - 1].high;
    const down = c[i - 1].low - c[i].low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }

  const trN = rma(trueRange(c), n);
  const plusS = rma(plusDM, n);
  const minusS = rma(minusDM, n);

  const plusDI = trN.map((t, i) => (t > 0 ? (100 * plusS[i]) / t : 0));
  const minusDI = trN.map((t, i) => (t > 0 ? (100 * minusS[i]) / t : 0));
  const dx = plusDI.map((p, i) => {
    const sum = p + minusDI[i];
    return sum > 0 ? (100 * Math.abs(p - minusDI[i])) / sum : 0;
  });

  return { adx: rma(dx, n), plusDI, minusDI };
}

export function macd(close: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(close, fast);
  const s = ema(close, slow);
  const line = f.map((v, i) => v - s[i]);
  const sig = ema(line, signal);
  return { line, signal: sig, hist: line.map((v, i) => v - sig[i]) };
}

/** Donchian channel - the classic turtle breakout band. */
export function donchian(c: Candle[], n = 20) {
  const upper = new Array<number>(c.length).fill(NaN);
  const lower = new Array<number>(c.length).fill(NaN);
  for (let i = n; i < c.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    // window EXCLUDES the current bar, otherwise a breakout can never happen
    for (let j = i - n; j < i; j++) {
      hi = Math.max(hi, c[j].high);
      lo = Math.min(lo, c[j].low);
    }
    upper[i] = hi;
    lower[i] = lo;
  }
  return { upper, lower };
}

/** SuperTrend: ATR bands that ratchet in the direction of trend. */
export function supertrend(c: Candle[], n = 10, mult = 3) {
  const a = atr(c, n);
  const dir = new Array<number>(c.length).fill(1);
  const line = new Array<number>(c.length).fill(NaN);

  let upper = 0;
  let lower = 0;
  for (let i = 0; i < c.length; i++) {
    const mid = (c[i].high + c[i].low) / 2;
    const band = Number.isFinite(a[i]) ? mult * a[i] : 0;
    let up = mid + band;
    let lo = mid - band;

    if (i > 0) {
      // bands only ever tighten while price stays the same side of them
      up = up < upper || c[i - 1].close > upper ? up : upper;
      lo = lo > lower || c[i - 1].close < lower ? lo : lower;
      dir[i] =
        c[i].close > upper ? 1 : c[i].close < lower ? -1 : dir[i - 1];
    }
    upper = up;
    lower = lo;
    line[i] = dir[i] === 1 ? lo : up;
  }
  return { dir, line };
}

/** Standard 20/2 Bollinger Bands - used for the squeeze read-out only. */
export function bollinger(close: number[], n = 20, mult = 2) {
  const mid = new Array<number>(close.length).fill(NaN);
  const upper = [...mid];
  const lower = [...mid];
  const width = [...mid];

  let sum = 0;
  for (let i = 0; i < close.length; i++) {
    sum += close[i];
    if (i >= n) sum -= close[i - n];
    if (i < n - 1) continue;

    const mean = sum / n;
    let sq = 0;
    for (let j = i - n + 1; j <= i; j++) sq += (close[j] - mean) ** 2;
    const sd = Math.sqrt(sq / n);

    mid[i] = mean;
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
    width[i] = mean > 0 ? ((upper[i] - lower[i]) / mean) * 100 : 0;
  }
  return { mid, upper, lower, width };
}
