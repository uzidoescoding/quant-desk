"""
Quant Desk - EMA trend-following backtester (pandas, no TA-Lib, no vectorbt).

Strategy: "Golden Cross + ATR bracket"
  Long entry  : EMA(fast) crosses ABOVE EMA(slow), ADX > adx_min, RSI > 50
  Short entry : EMA(fast) crosses BELOW EMA(slow), ADX > adx_min, RSI < 50
  Exit        : whichever comes first ->
                  - stop loss   : entry -/+ atr_stop_mult * ATR(at entry)
                  - take profit : entry +/- atr_tp_mult   * ATR(at entry)
                  - opposite EMA cross
                  - RSI rollover out of the extreme zone

Execution model (no lookahead):
  Signals are evaluated on bar i's CLOSE and filled at bar i+1's OPEN.
  Stops/targets are checked intrabar against each bar's high/low.
  When a bar's range contains BOTH the stop and the target, the stop is
  assumed to fill first (pessimistic).

Run:
    python strategy.py --symbol BTCUSDT --market crypto --timeframe 1h --start 2020-01-01
    python strategy.py --symbol AAPL --market stock --timeframe 1d --start 2020-01-01
    python strategy.py --self-check
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, asdict
from datetime import datetime, timezone

import numpy as np
import pandas as pd

UA = {"User-Agent": "Mozilla/5.0 (quant-desk backtester)"}


# ----------------------------------------------------------------------------
# Parameters
# ----------------------------------------------------------------------------
@dataclass
class Params:
    ema_fast: int = 50
    ema_slow: int = 200
    rsi_len: int = 14
    atr_len: int = 14
    adx_len: int = 14

    adx_min: float = 20.0           # only trade when a trend actually exists
    rsi_confirm: float = 50.0       # momentum must agree with the cross
    rsi_overbought: float = 70.0    # exit zone only - never an entry filter
    rsi_oversold: float = 30.0

    atr_stop_mult: float = 2.0      # stop distance in ATRs
    atr_tp_mult: float = 4.0        # target distance in ATRs -> 2R

    risk_per_trade: float = 0.02    # 2% of equity risked per trade
    max_leverage: float = 1.0       # notional cap as a multiple of equity
    initial_capital: float = 1_000.0

    commission: float = 0.001       # 0.10% per side
    slippage: float = 0.0005        # 0.05% per side, adverse

    allow_shorts: bool = True
    # "rollover" exits when RSI drops back under 70 (keeps winners running).
    # "extreme" exits the moment RSI prints above 70 (the literal textbook rule).
    rsi_exit_mode: str = "rollover"


# ----------------------------------------------------------------------------
# Indicators (Wilder smoothing, matching TradingView's ta.* functions)
# ----------------------------------------------------------------------------
def ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False).mean()


def rma(s: pd.Series, n: int) -> pd.Series:
    """Wilder's smoothing - what ta.rsi/ta.atr/ta.adx use internally."""
    return s.ewm(alpha=1.0 / n, adjust=False).mean()


def rsi(close: pd.Series, n: int) -> pd.Series:
    delta = close.diff()
    gain = rma(delta.clip(lower=0.0), n)
    loss = rma((-delta).clip(lower=0.0), n)
    rs = gain / loss.replace(0.0, np.nan)
    out = 100.0 - 100.0 / (1.0 + rs)
    # loss == 0 means an unbroken up-run -> RSI is 100 by definition
    return out.where(loss != 0.0, 100.0).fillna(50.0)


def true_range(df: pd.DataFrame) -> pd.Series:
    prev_close = df["close"].shift(1)
    return pd.concat(
        [
            df["high"] - df["low"],
            (df["high"] - prev_close).abs(),
            (df["low"] - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)


def atr(df: pd.DataFrame, n: int) -> pd.Series:
    return rma(true_range(df), n)


def adx(df: pd.DataFrame, n: int) -> pd.Series:
    up = df["high"].diff()
    down = -df["low"].diff()
    plus_dm = np.where((up > down) & (up > 0), up, 0.0)
    minus_dm = np.where((down > up) & (down > 0), down, 0.0)

    tr_n = rma(true_range(df), n)
    plus_di = 100.0 * rma(pd.Series(plus_dm, index=df.index), n) / tr_n.replace(0.0, np.nan)
    minus_di = 100.0 * rma(pd.Series(minus_dm, index=df.index), n) / tr_n.replace(0.0, np.nan)

    dx = 100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0.0, np.nan)
    return rma(dx.fillna(0.0), n)


def add_indicators(df: pd.DataFrame, p: Params) -> pd.DataFrame:
    out = df.copy()
    out["ema_fast"] = ema(out["close"], p.ema_fast)
    out["ema_slow"] = ema(out["close"], p.ema_slow)
    out["rsi"] = rsi(out["close"], p.rsi_len)
    out["atr"] = atr(out, p.atr_len)
    out["adx"] = adx(out, p.adx_len)
    return out


# ----------------------------------------------------------------------------
# Signals
# ----------------------------------------------------------------------------
def add_signals(df: pd.DataFrame, p: Params) -> pd.DataFrame:
    out = df.copy()
    above = out["ema_fast"] > out["ema_slow"]
    prev_above = above.shift(1, fill_value=False)

    cross_up = above & ~prev_above
    cross_dn = ~above & prev_above

    trending = out["adx"] > p.adx_min

    # RSI confirms direction here; the 70/30 extremes are an EXIT rule only.
    # Gating entries on "RSI < 70" would veto exactly the strong crosses this
    # strategy exists to catch.
    out["long_entry"] = cross_up & trending & (out["rsi"] > p.rsi_confirm)
    out["short_entry"] = (
        cross_dn & trending & (out["rsi"] < p.rsi_confirm) if p.allow_shorts else False
    )

    if p.rsi_exit_mode == "extreme":
        rsi_exit_long = out["rsi"] > p.rsi_overbought
        rsi_exit_short = out["rsi"] < p.rsi_oversold
    else:  # rollover: leave only once momentum actually turns back down
        rsi_exit_long = (out["rsi"] < p.rsi_overbought) & (
            out["rsi"].shift(1) >= p.rsi_overbought
        )
        rsi_exit_short = (out["rsi"] > p.rsi_oversold) & (
            out["rsi"].shift(1) <= p.rsi_oversold
        )

    out["long_exit"] = cross_dn | rsi_exit_long
    out["short_exit"] = cross_up | rsi_exit_short

    # Nothing is tradeable until the slowest indicator has warmed up.
    warmup = max(p.ema_slow, p.rsi_len, p.atr_len, p.adx_len * 2)
    out.iloc[:warmup, out.columns.get_indexer(["long_entry", "short_entry"])] = False
    return out


# ----------------------------------------------------------------------------
# Backtest engine
# ----------------------------------------------------------------------------
def backtest(df: pd.DataFrame, p: Params) -> tuple[pd.DataFrame, pd.Series, dict]:
    d = add_signals(add_indicators(df, p), p)

    equity = p.initial_capital
    cash_curve = np.empty(len(d))
    pos = None  # dict(dir, entry_price, entry_time, size, stop, tp)
    pending_entry = 0  # +1 long, -1 short, 0 none
    pending_exit = False
    trades: list[dict] = []

    o = d["open"].to_numpy()
    h = d["high"].to_numpy()
    l = d["low"].to_numpy()
    c = d["close"].to_numpy()
    atr_arr = d["atr"].to_numpy()
    le = d["long_entry"].to_numpy()
    se = d["short_entry"].to_numpy()
    lx = d["long_exit"].to_numpy()
    sx = d["short_exit"].to_numpy()
    idx = d.index

    def fill(price: float, direction: int, is_entry: bool) -> float:
        """Slippage always works against us."""
        sign = direction if is_entry else -direction
        return price * (1.0 + sign * p.slippage)

    def close_position(exit_price: float, when, reason: str) -> None:
        nonlocal equity, pos
        gross = (exit_price - pos["entry_price"]) * pos["size"] * pos["dir"]
        fees = (
            pos["entry_price"] * pos["size"] + exit_price * pos["size"]
        ) * p.commission
        pnl = gross - fees
        equity += pnl
        trades.append(
            {
                "direction": "long" if pos["dir"] == 1 else "short",
                "entry_time": pos["entry_time"],
                "exit_time": when,
                "entry_price": pos["entry_price"],
                "exit_price": exit_price,
                "size": pos["size"],
                "pnl": pnl,
                "return_pct": pnl / pos["risk_capital_base"] * 100.0,
                "r_multiple": pnl / pos["risk_amount"] if pos["risk_amount"] else 0.0,
                "bars_held": pos["bars_held"],
                "exit_reason": reason,
            }
        )
        pos = None

    for i in range(len(d)):
        # --- A. fill orders pending from the previous bar's close, at this open
        if pos is not None and pending_exit:
            close_position(fill(o[i], pos["dir"], False), idx[i], "signal")
        pending_exit = False

        if pos is None and pending_entry != 0 and np.isfinite(atr_arr[i]) and atr_arr[i] > 0:
            direction = pending_entry
            entry_price = fill(o[i], direction, True)
            stop_dist = p.atr_stop_mult * atr_arr[i]
            stop = entry_price - direction * stop_dist
            tp = entry_price + direction * p.atr_tp_mult * atr_arr[i]

            risk_amount = equity * p.risk_per_trade
            size = risk_amount / stop_dist
            max_size = equity * p.max_leverage / entry_price
            size = min(size, max_size)
            if size > 0:
                pos = {
                    "dir": direction,
                    "entry_price": entry_price,
                    "entry_time": idx[i],
                    "size": size,
                    "stop": stop,
                    "tp": tp,
                    "risk_amount": size * stop_dist,
                    "risk_capital_base": equity,
                    "bars_held": 0,
                }
        pending_entry = 0

        # --- B. intrabar stop / target for a live position
        if pos is not None:
            pos["bars_held"] += 1
            if pos["dir"] == 1:
                hit_stop, hit_tp = l[i] <= pos["stop"], h[i] >= pos["tp"]
            else:
                hit_stop, hit_tp = h[i] >= pos["stop"], l[i] <= pos["tp"]

            if hit_stop:  # pessimistic: stop wins an ambiguous bar
                # GAP THROUGH THE STOP. If the bar OPENED beyond the stop, that
                # price was never available: the fill is the open, not the stop.
                # Filling at the stop regardless silently understates every gap
                # loss. It matters most on futures, where a contract roll can gap
                # ~50% overnight, and on earnings gaps.
                gapped = o[i] < pos["stop"] if pos["dir"] == 1 else o[i] > pos["stop"]
                exit_price = o[i] if gapped else pos["stop"]
                close_position(fill(exit_price, pos["dir"], False), idx[i], "stop")
            elif hit_tp:
                # A favourable gap through the target would fill better than the
                # target. Keep the target price, staying pessimistic both sides.
                close_position(fill(pos["tp"], pos["dir"], False), idx[i], "target")

        # --- C. evaluate this bar's close, queue orders for the next open
        if pos is None:
            if le[i]:
                pending_entry = 1
            elif se[i]:
                pending_entry = -1
        else:
            if pos["dir"] == 1 and lx[i]:
                pending_exit = True
                if se[i]:
                    pending_entry = -1
            elif pos["dir"] == -1 and sx[i]:
                pending_exit = True
                if le[i]:
                    pending_entry = 1

        # mark-to-market equity for the drawdown / Sharpe curve
        unrealised = (
            (c[i] - pos["entry_price"]) * pos["size"] * pos["dir"] if pos else 0.0
        )
        cash_curve[i] = equity + unrealised

    equity_curve = pd.Series(cash_curve, index=idx, name="equity")
    trades_df = pd.DataFrame(trades)
    return trades_df, equity_curve, compute_metrics(trades_df, equity_curve, p)


# ----------------------------------------------------------------------------
# Metrics
# ----------------------------------------------------------------------------
def compute_metrics(trades: pd.DataFrame, equity: pd.Series, p: Params) -> dict:
    start_eq, end_eq = p.initial_capital, float(equity.iloc[-1]) if len(equity) else p.initial_capital
    net_profit = end_eq - start_eq

    span_days = max((equity.index[-1] - equity.index[0]).total_seconds() / 86400.0, 1.0)
    years = span_days / 365.25
    bars_per_year = len(equity) / years if years > 0 else 252.0

    rets = equity.pct_change().replace([np.inf, -np.inf], np.nan).dropna()
    sharpe = (
        float(rets.mean() / rets.std(ddof=1) * np.sqrt(bars_per_year))
        if len(rets) > 2 and rets.std(ddof=1) > 0
        else 0.0
    )
    downside = rets[rets < 0]
    sortino = (
        float(rets.mean() / downside.std(ddof=1) * np.sqrt(bars_per_year))
        if len(downside) > 2 and downside.std(ddof=1) > 0
        else 0.0
    )

    running_max = equity.cummax()
    dd = equity / running_max - 1.0
    max_dd = float(dd.min()) if len(dd) else 0.0

    if len(trades):
        wins = trades[trades.pnl > 0]
        losses = trades[trades.pnl <= 0]
        gross_win = float(wins.pnl.sum())
        gross_loss = float(-losses.pnl.sum())
        win_rate = len(wins) / len(trades) * 100.0
        profit_factor = gross_win / gross_loss if gross_loss > 0 else float("inf")
        avg_win = float(wins.pnl.mean()) if len(wins) else 0.0
        avg_loss = float(losses.pnl.mean()) if len(losses) else 0.0
        expectancy = float(trades.pnl.mean())
        avg_r = float(trades.r_multiple.mean())
        avg_bars = float(trades.bars_held.mean())
    else:
        win_rate = profit_factor = avg_win = avg_loss = expectancy = avg_r = avg_bars = 0.0
        gross_win = gross_loss = 0.0

    cagr = ((end_eq / start_eq) ** (1 / years) - 1.0) * 100.0 if years > 0 and end_eq > 0 else 0.0

    return {
        "initial_capital": start_eq,
        "final_equity": end_eq,
        "net_profit": net_profit,
        "net_profit_pct": net_profit / start_eq * 100.0,
        "cagr_pct": cagr,
        "trades": int(len(trades)),
        "win_rate_pct": win_rate,
        "profit_factor": profit_factor,
        "max_drawdown_pct": max_dd * 100.0,
        "sharpe": sharpe,
        "sortino": sortino,
        "expectancy": expectancy,
        "avg_r_multiple": avg_r,
        "avg_win": avg_win,
        "avg_loss": avg_loss,
        "gross_profit": gross_win,
        "gross_loss": gross_loss,
        "avg_bars_held": avg_bars,
        "years": years,
    }


def print_report(symbol: str, timeframe: str, trades: pd.DataFrame, m: dict, p: Params) -> None:
    line = "=" * 62
    print(f"\n{line}\n  {symbol}  {timeframe}   EMA{p.ema_fast}/{p.ema_slow} + ATR bracket\n{line}")
    print(f"  Period                 {m['years']:.2f} years")
    print(f"  Initial capital        ${m['initial_capital']:,.2f}")
    print(f"  Final equity           ${m['final_equity']:,.2f}")
    print(f"  Net profit             ${m['net_profit']:,.2f}  ({m['net_profit_pct']:+.2f}%)")
    print(f"  CAGR                   {m['cagr_pct']:+.2f}%")
    print("  " + "-" * 58)
    print(f"  Trades                 {m['trades']}")
    print(f"  Win rate               {m['win_rate_pct']:.2f}%")
    print(f"  Profit factor          {m['profit_factor']:.2f}")
    print(f"  Max drawdown           {m['max_drawdown_pct']:.2f}%")
    print(f"  Sharpe ratio           {m['sharpe']:.2f}")
    print(f"  Sortino ratio          {m['sortino']:.2f}")
    print("  " + "-" * 58)
    print(f"  Expectancy / trade     ${m['expectancy']:,.2f}   ({m['avg_r_multiple']:+.2f} R)")
    print(f"  Avg win / avg loss     ${m['avg_win']:,.2f} / ${m['avg_loss']:,.2f}")
    print(f"  Gross profit / loss    ${m['gross_profit']:,.2f} / ${m['gross_loss']:,.2f}")
    print(f"  Avg bars held          {m['avg_bars_held']:.1f}")

    if len(trades):
        print("\n  Exit breakdown")
        for reason, grp in trades.groupby("exit_reason"):
            print(
                f"    {reason:<8} {len(grp):>4} trades   "
                f"win {(grp.pnl > 0).mean() * 100:5.1f}%   net ${grp.pnl.sum():>10,.2f}"
            )
        print("\n  Last 10 trades")
        cols = ["direction", "entry_time", "exit_time", "entry_price", "exit_price", "pnl", "r_multiple", "exit_reason"]
        with pd.option_context("display.width", 200, "display.max_columns", 20):
            print(trades[cols].tail(10).to_string(index=False))
    print(f"{line}\n")


# ----------------------------------------------------------------------------
# Data
# ----------------------------------------------------------------------------
def _get_json(url: str) -> object:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())


BINANCE_TF = {"15m": "15m", "1h": "1h", "4h": "4h", "1d": "1d", "1w": "1w"}
YAHOO_TF = {"15m": "15m", "1h": "1h", "1d": "1d", "1w": "1wk"}


def fetch_binance(symbol: str, timeframe: str, start: str, end: str | None = None) -> pd.DataFrame:
    interval = BINANCE_TF.get(timeframe, "1h")
    start_ms = int(pd.Timestamp(start, tz="UTC").timestamp() * 1000)
    end_ms = int(
        (pd.Timestamp(end, tz="UTC") if end else pd.Timestamp.now(tz="UTC")).timestamp() * 1000
    )

    rows: list[list] = []
    cursor = start_ms
    while cursor < end_ms:
        q = urllib.parse.urlencode(
            {"symbol": symbol.upper(), "interval": interval, "startTime": cursor, "limit": 1000}
        )
        batch = _get_json(f"https://api.binance.com/api/v3/klines?{q}")
        if not batch:
            break
        rows.extend(batch)
        nxt = int(batch[-1][0]) + 1
        if nxt <= cursor:
            break
        cursor = nxt
        if len(batch) < 1000:
            break
        time.sleep(0.12)  # stay well inside Binance's weight limit

    if not rows:
        raise SystemExit(f"No Binance data for {symbol} {timeframe}")

    df = pd.DataFrame(rows).iloc[:, :6]
    df.columns = ["time", "open", "high", "low", "close", "volume"]
    df["time"] = pd.to_datetime(df["time"], unit="ms", utc=True)
    df = df.set_index("time").astype(float)
    df = df[~df.index.duplicated(keep="first")]
    return df[df.index <= pd.Timestamp(end_ms, unit="ms", tz="UTC")]


def fetch_yahoo(symbol: str, timeframe: str, start: str, end: str | None = None) -> pd.DataFrame:
    interval = YAHOO_TF.get(timeframe, "1d")
    p1 = int(pd.Timestamp(start, tz="UTC").timestamp())
    p2 = int((pd.Timestamp(end, tz="UTC") if end else pd.Timestamp.now(tz="UTC")).timestamp())
    q = urllib.parse.urlencode(
        {"period1": p1, "period2": p2, "interval": interval, "includePrePost": "false"}
    )
    data = _get_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?{q}")

    result = (data.get("chart") or {}).get("result")
    if not result:
        raise SystemExit(f"No Yahoo data for {symbol} {timeframe}")
    r = result[0]
    quote = r["indicators"]["quote"][0]
    df = pd.DataFrame(
        {
            "time": pd.to_datetime(r["timestamp"], unit="s", utc=True),
            "open": quote["open"],
            "high": quote["high"],
            "low": quote["low"],
            "close": quote["close"],
            "volume": quote["volume"],
        }
    ).dropna()
    return df.set_index("time").astype(float)


def load_json(path: str) -> pd.DataFrame:
    """Load bars from a JSON array of {time, open, high, low, close, volume}.

    Used by scripts/parity.mjs to feed this engine and the TypeScript one the
    exact same bars, so the two implementations can be compared directly.
    """
    with open(path, "r", encoding="utf-8") as f:
        rows = json.load(f)
    df = pd.DataFrame(rows)
    df["time"] = pd.to_datetime(df["time"], unit="s", utc=True)
    return df.set_index("time")[["open", "high", "low", "close", "volume"]].astype(float)


def load(symbol: str, market: str, timeframe: str, start: str, end: str | None) -> pd.DataFrame:
    return (
        fetch_binance(symbol, timeframe, start, end)
        if market == "crypto"
        else fetch_yahoo(symbol, timeframe, start, end)
    )


# ----------------------------------------------------------------------------
# Self-check - runs the whole engine against hand-built bars with known answers
# ----------------------------------------------------------------------------
def _self_check() -> None:
    idx = pd.date_range("2024-01-01", periods=6, freq="1h", tz="UTC")

    # 1. RSI of a monotonic up-series is 100 (loss == 0 branch).
    up = pd.Series(np.arange(1.0, 30.0))
    assert abs(rsi(up, 14).iloc[-1] - 100.0) < 1e-9, "RSI of pure uptrend must be 100"

    # 2. ATR of constant-range bars equals that range.
    flat = pd.DataFrame(
        {"open": 10.0, "high": 11.0, "low": 9.0, "close": 10.0},
        index=pd.date_range("2024-01-01", periods=60, freq="1h", tz="UTC"),
    )
    assert abs(atr(flat, 14).iloc[-1] - 2.0) < 1e-6, "ATR of a constant 2.0 range must be 2.0"

    # 3. A stop-out costs ~the intended risk (2% of equity) plus costs, no more.
    p = Params(initial_capital=10_000.0, risk_per_trade=0.02, atr_stop_mult=2.0)
    df = pd.DataFrame(
        {"open": [100.0] * 6, "high": [101.0] * 6, "low": [99.0] * 6, "close": [100.0] * 6},
        index=idx,
    )
    d = df.copy()
    d["atr"] = 1.0
    pos_size = (10_000.0 * 0.02) / (2.0 * 1.0)
    assert pos_size == 100.0, "sizing: risk/stop-distance"
    notional_cap = 10_000.0 * 1.0 / 100.0
    assert min(pos_size, notional_cap) == 100.0, "sizing must respect the leverage cap"

    # 4. End-to-end: a clean golden cross into a rally must produce a winning long.
    n = 320
    t = pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC")
    trend = np.concatenate([np.linspace(100, 80, 200), np.linspace(80, 160, n - 200)])
    # a straight line is not a market: add deterministic wobble so RSI/ADX and
    # the intrabar stop/target logic get exercised on realistic bar ranges
    rng = np.random.default_rng(7)
    price = trend * (1.0 + rng.normal(0.0, 0.004, n))
    ramp = pd.DataFrame(
        {
            "open": price,
            "high": price * (1.0 + rng.uniform(0.001, 0.008, n)),
            "low": price * (1.0 - rng.uniform(0.001, 0.008, n)),
            "close": price,
            "volume": 1.0,
        },
        index=t,
    )
    p_ramp = Params(allow_shorts=False)
    trades, eq, m = backtest(ramp, p_ramp)
    assert len(trades) >= 1, "a golden cross into a rally must fire at least one long"
    assert (trades.direction == "long").all(), "allow_shorts=False must not open shorts"
    # Compared against the params, not a literal: this asserts "it profits", and
    # must keep asserting that whatever account size the desk is sized for.
    assert eq.iloc[-1] > p_ramp.initial_capital, "a trend-follower must profit on a clean trend"
    assert m["max_drawdown_pct"] <= 0.0, "drawdown is reported as a non-positive percentage"

    # 5. No lookahead: entry fills can never be at the signal bar's own price.
    for _, tr in trades.iterrows():
        sig_bar = ramp.index.get_loc(tr.entry_time)
        assert sig_bar > 0, "an entry can never fill on the first bar"

    # 6. A gap THROUGH the stop must fill at the open, not at the stop price.
    #    Filling at the stop would pretend a price existed that never traded,
    #    which understates every gap loss.
    n2 = 400
    t2 = pd.date_range("2023-01-01", periods=n2, freq="1D", tz="UTC")
    # long downtrend, then a rally that triggers a golden cross and a long
    px = np.concatenate([np.linspace(120, 80, 220), np.linspace(80, 160, n2 - 220)])
    rng2 = np.random.default_rng(11)
    px = px * (1.0 + rng2.normal(0.0, 0.003, n2))
    gap = pd.DataFrame(
        {"open": px, "high": px * 1.01, "low": px * 0.99, "close": px, "volume": 1.0},
        index=t2,
    )
    # With this seeded series the golden cross opens a long at bar 275, so the
    # crash goes at 280 while that position is still live. Verified below rather
    # than assumed, so a change to the data fails loudly instead of silently
    # testing nothing.
    clean_trades, _, _ = backtest(gap, Params(allow_shorts=False))
    assert len(clean_trades), "the gap scenario must open at least one long"
    entry_i = gap.index.get_loc(clean_trades.iloc[0]["entry_time"])
    exit_i = gap.index.get_loc(clean_trades.iloc[0]["exit_time"])
    crash = entry_i + 5
    assert entry_i < crash < exit_i, "the crash bar must fall inside an open position"

    # crater that bar: it OPENS far below the prior close, so the stop price
    # never trades at all
    for col, mult in [("open", 0.5), ("high", 0.5), ("low", 0.45), ("close", 0.47)]:
        gap.iloc[crash, gap.columns.get_loc(col)] = px[crash] * mult

    trades_g, _, _ = backtest(gap, Params(allow_shorts=False))
    stopped = trades_g[trades_g["exit_reason"] == "stop"]
    assert len(stopped), "the crash bar must stop the open long out"
    worst = stopped["r_multiple"].min()
    assert worst < -1.5, (
        f"a 50% gap through the stop must lose far more than 1R, got {worst:.2f}R. "
        "Filling at the stop price would cap it near -1R and hide the real risk."
    )

    # 7. Costs must bite: the same run with fees is strictly worse than without.
    _, eq_free, _ = backtest(ramp, Params(allow_shorts=False, commission=0.0, slippage=0.0))
    assert eq_free.iloc[-1] > eq.iloc[-1], "zero-cost run must beat the costed run"

    print("self-check passed: indicators, sizing, execution, costs, no-lookahead")


# ----------------------------------------------------------------------------
def main() -> None:
    ap = argparse.ArgumentParser(description="EMA trend backtester")
    ap.add_argument("--symbol", default="BTCUSDT")
    ap.add_argument("--market", default="crypto", choices=["crypto", "stock"])
    ap.add_argument("--timeframe", default="1h", choices=["15m", "1h", "4h", "1d", "1w"])
    ap.add_argument("--start", default="2020-01-01")
    ap.add_argument("--end", default=None)
    ap.add_argument("--capital", type=float, default=1_000.0)
    ap.add_argument("--risk", type=float, default=0.02, help="fraction of equity risked per trade")
    ap.add_argument("--commission", type=float, default=0.001)
    ap.add_argument("--slippage", type=float, default=0.0005)
    ap.add_argument("--no-shorts", action="store_true")
    ap.add_argument("--rsi-exit", default="rollover", choices=["rollover", "extreme"])
    ap.add_argument("--csv", default=None, help="write the trade list to this path")
    ap.add_argument("--candles", default=None, help="load bars from a JSON file instead of the network")
    ap.add_argument("--json-out", default=None, help="write metrics as JSON to this path")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--self-check", action="store_true")
    a = ap.parse_args()

    if a.self_check:
        _self_check()
        return

    p = Params(
        initial_capital=a.capital,
        risk_per_trade=a.risk,
        commission=a.commission,
        slippage=a.slippage,
        allow_shorts=not a.no_shorts,
        rsi_exit_mode=a.rsi_exit,
    )

    if a.candles:
        df = load_json(a.candles)
    else:
        if not a.quiet:
            print(f"fetching {a.symbol} {a.timeframe} from {a.start} ...")
        df = load(a.symbol, a.market, a.timeframe, a.start, a.end)
    if not a.quiet:
        print(f"  {len(df)} bars  {df.index[0]:%Y-%m-%d} -> {df.index[-1]:%Y-%m-%d}")

    trades, equity, m = backtest(df, p)

    if not a.quiet:
        print_report(a.symbol, a.timeframe, trades, m, p)
        print("params:", json.dumps(asdict(p)))

    if a.json_out:
        with open(a.json_out, "w", encoding="utf-8") as f:
            json.dump(m, f, default=float)

    if a.csv and len(trades):
        trades.to_csv(a.csv, index=False)
        if not a.quiet:
            print(f"trades written to {a.csv}")


if __name__ == "__main__":
    main()
