"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * Plain-English glossary. Every term the dashboard uses that a non-trader
 * would have to look up lives here, so the wording stays consistent across
 * the whole page.
 */
export const GLOSSARY: Record<string, { title: string; body: string }> = {
  entry: {
    title: "Entry",
    body: "The price you buy or sell at to open the trade. Orders here fill at the opening price of the next bar, never the current one, because the signal is only confirmed once the current bar has closed.",
  },
  stop: {
    title: "Stop loss",
    body: "A price where you give up and close the trade for a loss. It is set before you enter and does not move. Its whole job is to cap how much one bad trade can cost you.",
  },
  target: {
    title: "Take profit",
    body: "A price where you close the trade for a gain. Shown as a zone: the nearer number is one unit of risk (bank part of it there if you like), the further one is where the rule itself exits.",
  },
  rr: {
    title: "Reward to risk",
    body: "How much you stand to make compared with what you stand to lose. 2 : 1 means the target is twice as far away as the stop, so one win pays for two losses.",
  },
  r: {
    title: "R (risk unit)",
    body: "One R is the money you put at risk on a trade, the distance from entry to stop. A result of +2R means you made twice what you risked. Using R instead of dollars lets trades of different sizes be compared directly.",
  },
  expectancy: {
    title: "Expectancy",
    body: "The average result per trade, in R. +0.2R means that across many trades you make about a fifth of what you risk each time. Below zero means the rule loses money on average.",
  },
  winRate: {
    title: "Win rate",
    body: "The share of trades that made money. On its own it means little: a rule can win 30% of the time and still be very profitable if the wins are much bigger than the losses.",
  },
  profitFactor: {
    title: "Profit factor",
    body: "Total winnings divided by total losses. Above 1 means the rule made money, below 1 means it lost money. Around 1.5 is respectable.",
  },
  drawdown: {
    title: "Drawdown",
    body: "The worst peak-to-trough fall in the account. It answers the question that actually makes people quit: how bad did it get before it recovered.",
  },
  sharpe: {
    title: "Sharpe ratio",
    body: "Return compared with how bumpy the ride was. Higher is better; above 1 is good. It penalises a strategy that makes money in a wild, unpredictable way.",
  },
  adx: {
    title: "ADX (trend strength)",
    body: "Measures how strongly price is trending, regardless of direction. Below 20 the market is drifting sideways and trend rules tend to fail. Above 25 there is a real trend to follow.",
  },
  rsi: {
    title: "RSI (momentum)",
    body: "A 0 to 100 gauge of how hard price has been pushed recently. Above 70 is called overbought, below 30 oversold. Here it is used to confirm direction, not to predict reversals.",
  },
  atr: {
    title: "ATR (typical range)",
    body: "The average distance price travels in one bar. It sizes the stop: a volatile instrument gets a wider stop and therefore a smaller position, so the money at risk stays the same.",
  },
  ema: {
    title: "EMA (moving average)",
    body: "A smoothed average of recent prices that reacts faster to new data than a plain average. When a short EMA crosses above a long one it is read as an uptrend starting.",
  },
  backtest: {
    title: "Backtest",
    body: "Replaying the rules over past prices to see what would have happened. It is a sanity check, not a promise: it assumes you would have taken every trade exactly as the rule says.",
  },
  forwardTest: {
    title: "Forward test",
    body: "The most recent stretch of data is held back and scored separately, as if it had not been seen. A rule that worked before but fails here is not working now, whatever the long history says.",
  },
  sample: {
    title: "Sample size (n)",
    body: "How many completed trades the statistics are based on. Under about 10 the numbers are noise: a 100% win rate over 2 trades tells you nothing at all.",
  },
  consensus: {
    title: "Consensus",
    body: "How many of the models currently point the same way. Read it together with the correlation figure: if the models are near-copies of each other, several agreeing is one opinion counted several times.",
  },
  correlation: {
    title: "Model correlation",
    body: "How similarly the models behave, from 0 (completely independent) to 1 (identical). It converts a raw vote count into a number of genuinely independent opinions.",
  },
  slippage: {
    title: "Slippage",
    body: "The gap between the price you expected and the price you actually got. Always assumed to work against you here, so results are not flattered.",
  },
  commission: {
    title: "Commission",
    body: "The broker's fee, charged on both entering and leaving a trade. Included in every number on this page.",
  },
  position: {
    title: "Position size",
    body: "How many units to buy or sell. Worked out from the stop distance so that being wrong costs a fixed 2% of the account, no matter which instrument you trade.",
  },
  change: {
    title: "Price change",
    body: "How far the price has moved over the period shown, as a percentage. Green is up, red is down. It describes what has already happened, not what comes next.",
  },
};

export default function Info({ term, className }: { term: keyof typeof GLOSSARY; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const entry = GLOSSARY[term];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!entry) return null;

  return (
    <span ref={ref} className={`info-wrap ${className ?? ""}`}>
      <button
        type="button"
        className="info-dot"
        aria-label={`What does ${entry.title} mean?`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onPointerEnter={() => setOpen(true)}
        onPointerLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        i
      </button>
      {open && (
        <span id={id} role="tooltip" className="info-pop">
          <b className="info-pop-title">{entry.title}</b>
          {entry.body}
        </span>
      )}
    </span>
  );
}
