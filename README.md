# Quant Desk

A live trend tracker and backtester for one mechanical strategy, with the same
rules implemented three times so they can be cross-checked: Python (research),
TypeScript (the website), and Pine Script v5 (TradingView charts).

```
backtest/strategy.py     research engine, full history, the source of truth
backtest/strategy.pine   Pine v5 twin for the TradingView Strategy Tester
lib/strategy.ts          TypeScript twin that powers the live site
scripts/parity.mjs       proves the Python and TypeScript engines agree
```

## The strategy

| | |
|---|---|
| **Long entry** | EMA50 crosses above EMA200, ADX(14) > 20, RSI(14) > 50 |
| **Short entry** | EMA50 crosses below EMA200, ADX(14) > 20, RSI(14) < 50 |
| **Exit** | first of: 2×ATR stop, 4×ATR target, opposite EMA cross, RSI rollover out of 70/30 |
| **Sizing** | 2% of equity risked per trade, capped at 1× equity notional |
| **Costs** | 0.10% commission per side, 0.05% adverse slippage per side |

RSI 70/30 are **exit** levels, not entry filters. Gating entries on "RSI < 70"
vetoes exactly the strong crosses a trend follower exists to catch, so RSI is
used at entry only to confirm direction.

### Execution model

Every engine uses the same conservative assumptions:

- Signals are read on a bar's **close** and filled at the **next bar's open**. No lookahead.
- Stops and targets are checked intrabar against each bar's high/low.
- A bar whose range contains **both** the stop and the target is assumed to hit the **stop**.
- **A bar that gaps through the stop fills at the open, not the stop.** If price opened beyond
  the stop, that price never traded. Filling at the stop regardless caps every gap loss near
  -1R and quietly flatters the backtest. This matters most on futures rolls and earnings gaps.
- A favourable gap through the *target* still fills at the target, so the engine stays
  pessimistic on both sides.
- Commission and adverse slippage are charged on every fill.

## Running the backtest

```bash
cd backtest
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt   # Linux/macOS: .venv/bin/python

# self-check: indicators, sizing, execution, costs, no-lookahead
.venv/Scripts/python.exe strategy.py --self-check

# real runs
.venv/Scripts/python.exe strategy.py --symbol BTCUSDT --market crypto --timeframe 4h --start 2020-01-01
.venv/Scripts/python.exe strategy.py --symbol AAPL --market stock --timeframe 1d --start 2015-01-01 --no-shorts
```

Useful flags: `--risk 0.01`, `--commission 0.002`, `--no-shorts`,
`--rsi-exit extreme` (the literal "exit the moment RSI > 70" rule),
`--csv trades.csv`.

Sample output, BTCUSDT 4h, 2020-01-01 to 2026-08-17, 14,522 bars:

```
Net profit             $2,421.79  (+24.22%)
Trades                 64          Win rate      51.56%
Profit factor          1.50        Max drawdown  -11.25%
Sharpe ratio           0.52        Expectancy    +0.17 R

Exit breakdown
  signal     37 trades   win  59.5%   net $  1,660.02
  stop       16 trades   win   0.0%   net $ -3,723.72
  target     11 trades   win 100.0%   net $  4,491.19
```

Stops winning 0% and targets winning 100% is the expected shape of an engine
that is not cheating.

## Running the website

```bash
npm install
cp .env.local.example .env.local   # optional, for Groq desk notes
npm run dev
```

Open http://localhost:3000.

- **Chart** — candlesticks with EMA50/EMA200, BUY/SELL markers, and dashed entry/stop/target lines.
  Crypto streams live over Binance's public WebSocket; stocks poll every 30s.
- **Live badge** — proof the feed is actually alive: a pulse on every tick, a running age since
  the last one, and the tick count. It turns amber and says "stale" if data stops arriving,
  because a static "live" label tells you nothing when a socket quietly dies.
- **Signal card** — the mechanical BUY / SELL / HOLD / FLAT call and why. The price tints green
  or red for a moment in the direction it just moved.
- **Trade setups** — every model with a live trigger or an open position, written as an order
  you could place: entry, stop, and a take-profit zone (1R partial, 2R rule exit), with
  reward-to-risk, position size, cash at risk, and a graded risk read. One instrument usually
  has several, and they are allowed to disagree.
- **Instrument picker** — a custom listbox, not the native `<select>` (whose popup is drawn by
  the OS and cannot be themed). Grouped, searchable, full keyboard support.
- **Trade plan** — the order ticket. Entry, stop and take profit as actual prices, the distance to
  each in percent, position size for 2% risk on $10,000, cash at risk, cash if the target pays,
  and reward-to-risk. A bar shows where price currently sits between the stop and the target.
- **Every model on this instrument** — all seven strategies backtested on the identical bars,
  side by side, with a consensus line. Click a row to load that model on the chart.
- **Ask about this instrument** — a question box wired to the same data the page is showing.
- **Backtest panel** — the active model over the loaded window, with a thin-sample warning.
- **What to trade now** — the whole universe ranked, so "what should I trade this week" is a table.
- **Desk note** — a short automatic read on the active model.

## Backtest and forward test

Every model is scored **twice on the same bars**:

- **Backtest** — the older 60% of the loaded window.
- **Forward test** — the most recent 40%, held back and scored separately. Its
  indicators are warmed on earlier bars (warmup only ever reads data older than
  the trade), but only trades that *open* at or after the cut are counted.

Both are reported as expectancy in **R** per trade, not currency, because R is
independent of position size and compounding, so the two windows compare directly.

Each model then gets a verdict:

| Verdict | Meaning |
|---|---|
| holds up | Profitable in **both** windows. |
| degrades | Positive but much weaker, near break-even, or positive only recently with no prior edge. |
| fails | Loses money on the recent unseen bars. |
| not enough trades | Under 5 trades held out; nothing can be concluded. |

**What this does and does not prove.** No parameters are fitted anywhere in this
project, so the split is not guarding against curve-fitting: there is no fit to
over-tune. What it tests is *regime persistence*. A rule can look excellent over
a long history purely because one stretch suited it, and be dead in the current
tape. The forward test asks the question that matters: is this edge still working
now. A `fails` verdict floors the setup's risk grade regardless of how good the
backtest looked.

## Are the models independent?

A vote count is close to meaningless on its own. If the seven models are
near-copies, "five agree" is one opinion counted five times. So the app measures
the mean pairwise Pearson correlation of the models' bar-by-bar position series
(+1 long, 0 flat, -1 short) and converts it to an effective number of independent
opinions under equicorrelation:

```
effective = n / (1 + (n - 1) * rho)
```

On BTCUSDT 1h this currently reads rho = 0.10, about **4.4 of 7** independent
opinions, with Donchian and SuperTrend the most alike at r = 0.78 (both are
breakout rules on price extremes, so that is the expected pairing).

### The seven models

All of them share the engine: same sizing, same 2×ATR stop and 4×ATR target, same commission,
slippage and next-bar fills. Only the entry and exit rules differ, which is what makes the
columns comparable.

| Model | Family | Idea |
|---|---|---|
| EMA 50/200 + ADX | Trend | The house strategy. Golden/death cross with a trend filter. |
| EMA 9/21 | Trend | Same idea, much shorter memory. Turns early, whipsaws more. |
| MACD 12/26/9 | Momentum | Signal-line cross from the far side of zero. |
| Donchian 20 breakout | Breakout | The turtle rule: break of the 20-bar high or low. |
| SuperTrend 10/3 | Trend | ATR bands that ratchet behind price and flip on a close through. |
| Bollinger 20/2 breakout | Breakout | Trades expansion out of the bands, exits at the middle. |
| RSI 14 mean reversion | Reversion | The opposite bet, included so you can see when an instrument is ranging rather than trending. |

The consensus line counts how many models are long, short or flat. Disagreement is information:
if the trend models hold and the reversion model is flat, the tape is probably ranging.

Only the house EMA model is cross-checked against the Python engine by `npm run parity`. The
other six share its execution engine but have no Python twin.

### Groq desk notes

Put your key in **`.env.local`** (not `.env.local.example`, which is only a
template Next.js never reads):

```bash
cp .env.local.example .env.local   # then paste the key into GROQ_API_KEY
```

Default model is `openai/gpt-oss-120b`. Groq retires models regularly, so if the
note falls back with a `model_not_found` error, list what your account can
actually reach:

```bash
curl https://api.groq.com/openai/v1/models -H "Authorization: Bearer $GROQ_API_KEY"
```

`llama-3.3-70b-versatile` and the other Llama chat models have been
decommissioned. gpt-oss spends completion tokens on hidden reasoning before it
writes, so the route sends `reasoning_effort: "low"` and a 1024-token ceiling;
with a tight cap the reasoning eats the budget and the note returns a stub.

Without a key, the panel runs a deterministic rule-based read-out and everything
else is unaffected. Config failures are shown in the panel rather than silently
degraded.

### Backdrop

The animated field is react-bits `DarkVeil`, installed with:

```bash
npx shadcn@latest add @react-bits/DarkVeil-JS-CSS
```

It arrives as `components/DarkVeil.jsx` and pulls in `ogl` (WebGL). Local changes
on top of the vendored file:

- A `"use client"` directive. The registry ships it without one, and it is loaded
  through `next/dynamic` with `ssr: false`.
- `components/Background.tsx` wraps it. DarkVeil has no `pause` prop, so under
  `prefers-reduced-motion` it is not mounted at all and a still gradient stands
  in. A `.scrim` edge vignette sits on top; card legibility comes from
  `--surface-alpha`, not from darkening the backdrop into nothing.

Chrome pauses `requestAnimationFrame` in hidden tabs, so it costs nothing in the
background.

### The universe

28 instruments in five groups:

| Group | Instruments |
|---|---|
| S&P 500 | `^GSPC` |
| Stocks | NVDA, AAPL, MSFT, TSLA, AMZN |
| Forex | EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CAD |
| Commodities | Gold `GC=F`, Silver `SI=F`, Platinum `PL=F`, Palladium `PA=F`, Copper `HG=F`, Aluminum `ALI=F`, Crude `CL=F`, Nat Gas `NG=F`, Corn `ZC=F`, Uranium `URA`, Lithium `LIT`, Rare Earths `REMX` |
| Crypto | BTC, ETH, SOL, XRP, BNB |

**Futures carry a caveat.** Yahoo's `=F` tickers are front-month contracts, not a
back-adjusted continuous series, so they jump when the contract rolls. Measured
overnight gaps over five years of daily bars:

| Symbol | mean gap | 99th pct | max | gaps > 3% |
|---|---|---|---|---|
| `PA=F` Palladium | **2.09%** | 8.73% | 16.95% | **293** |
| `PL=F` Platinum | 1.46% | 5.72% | 14.71% | 133 |
| `NG=F` Nat Gas | 1.30% | 12.50% | **49.84%** | 107 |
| `ALI=F` Aluminum | 1.18% | 4.91% | 8.24% | 79 |
| `SI=F` Silver | 1.01% | 5.12% | 9.28% | 74 |
| `HG=F` Copper | 0.70% | 3.15% | 17.50% | 15 |
| `CL=F` Crude | 0.51% | 4.10% | 11.91% | 24 |
| `GC=F` Gold | 0.41% | 2.24% | 4.76% | 4 |
| `ZC=F` Corn | 0.28% | 3.47% | 14.63% | 16 |
| `^GSPC` (spot, for scale) | 0.35% | 1.86% | 3.66% | 2 |

A roll jump is not a real market move and can trigger a false breakout. The app
labels every futures instrument with this warning rather than hiding it.

The white metals are the worst offenders in the universe. Palladium gaps more
than 3% on 293 of 1,255 sessions, roughly one day in four, so treat any breakout
signal on `PA=F` and `PL=F` as suspect until the move survives a second bar. The
`URA`, `LIT` and `REMX` rows are ETFs rather than futures, so they carry no roll
gap at all, but they track miners and will drift from the underlying mineral.

Index and FX tickers carry characters that break a raw query string (`^GSPC`,
`EURUSD=X`), so every symbol that reaches a URL is `encodeURIComponent`-ed on
both client and server. USD/JPY uses `JPY=X`: the `USDJPY=X` alias returns daily
bars but nothing intraday.

The scanner runs all 23 with a concurrency cap of 8, so Yahoo does not rate-limit
the sweep.

### Data sources

Both are keyless public endpoints. Crypto comes from Binance, stocks, indices and
ETFs from Yahoo Finance (delayed). Yahoo blocks cross-origin browser requests, so
all fetching happens server-side in `/api/candles` and `/api/scan`. Yahoo has
no 4h bar, so 4h is resampled from 1h.

### The scanner score

Out of 100, and every component is shown in the row's tooltip:

| Component | Max | What it measures |
|---|---|---|
| Trend | 30 | ADX above the 20 threshold |
| Edge | 30 | this symbol's own backtested profit factor |
| Consistency | 15 | backtested win rate |
| Freshness | 25 | a brand-new cross scores full; an aged position decays |

Edge and consistency are **shrunk by `min(1, trades/10)`**. A 100% win rate over
one trade carries no information, and without shrinkage it would sit at the top
of the table. Rows with fewer than 10 closed trades show an amber `n`.

## Verifying the engines agree

```bash
npm run parity              # BTCUSDT 1h
npm run parity ETHUSDT 4h 1000
```

Fetches one set of bars, runs both engines on it, and fails if any metric
diverges. Current result on real data:

```
metric              TypeScript        Python       delta
trades                  7.0000        7.0000    0.000000  ok
net profit           -108.8144     -108.8144    0.000000  ok
win rate %             57.1429       57.1429    0.000000  ok
profit factor           0.6714        0.6714    0.000000  ok
max drawdown %         -3.1091       -3.1091    0.000000  ok
```

If you change a formula in `lib/indicators.ts`, change it in `strategy.py` too
and re-run this. Two engines drifting apart is the failure mode that matters
here: the site would show signals the backtest never validated.

```bash
npm run check               # all four JS self-checks
npm run check:engine        # execution engine, incl. gap-through-stop
npm run check:text          # model-prose normalisation
npm run check:setups        # setup risk grading
npm run backtest:check      # Python engine self-check
```

`check:setups` exists because of a real bug: MACD on ^GSPC printed "low risk"
while its own profit factor was 0.51, meaning the rule had lost money on that
symbol. A calm ATR and a strong ADX had averaged the broken edge away. Risk
grading now applies floors, so a negative edge, a sample under 10 trades, or a
missing trend can never be diluted into a low grade.

`check:text` exists because of a real bug: models write minus signs as en
dashes, and an earlier normaliser turned `-20.7%` into `20.7%`, printing a loss
as a gain. It now asserts that the sign of every number survives cleaning.

## Pine Script

Paste `backtest/strategy.pine` into the TradingView Pine editor and add it to a
chart. Same rules, same costs, same next-bar fills, so the Strategy Tester should
land close to the Python numbers over the same range.

## Known limits

- The website backtests only the **loaded window** (up to 1000 bars). EMA200 warmup
  eats 200 of them, so short timeframes produce few trades. `strategy.py` pulls full
  history and is the number to trust.
- Yahoo data is delayed and unadjusted for splits/dividends on intraday ranges.
- One trend rule with no regime filter beyond ADX. It gives back money in chop, which
  the stop-exit column in the report shows plainly.
- No walk-forward or parameter-stability analysis. Parameters here are conventional
  defaults, not fitted, which is deliberate but also means they are not optimised.

## Not financial advice

Signals are the mechanical output of a fixed rule set over public, partly delayed
data. Backtested results are hypothetical and depend on cost assumptions that may
not match your broker.
