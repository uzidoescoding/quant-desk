"use client";

import type { ModelRow } from "@/app/api/models/route";
import type { Agreement } from "@/lib/validate";
import Info from "./Info";

const ACTION_COLOR: Record<string, string> = {
  BUY: "var(--up)",
  SELL: "var(--down)",
  HOLD: "var(--accent)",
  FLAT: "var(--text-3)",
};

type Consensus = { long: number; short: number; flat: number; verdict: string };

const VERDICT_COLOR: Record<string, string> = {
  "holds up": "var(--up)",
  degrades: "var(--warn)",
  fails: "var(--down)",
  "not enough trades": "var(--text-3)",
};

export default function ModelGrid({
  rows,
  consensus,
  context,
  symbol,
  timeframe,
  bars,
  loading,
  active,
  onPick,
  decimals,
  agreement,
}: {
  rows: ModelRow[];
  consensus: Consensus | null;
  context: Record<string, number | string> | null;
  symbol: string;
  timeframe: string;
  bars: number;
  loading: boolean;
  active: string;
  onPick: (id: string) => void;
  decimals: number;
  agreement: Agreement | null;
}) {
  const verdictColor =
    consensus?.verdict === "long"
      ? "var(--up)"
      : consensus?.verdict === "short"
        ? "var(--down)"
        : "var(--warn)";

  const fmt = (v: number | null | undefined) =>
    v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: decimals });

  return (
    <div className="material relative p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="t-title">Every model on {symbol}</h3>
        <p className="t-caption">
          {loading ? "backtesting…" : `${rows.length} models · ${bars} ${timeframe} bars each`}
        </p>
      </div>

      <p className="t-caption mt-1">
        Seven different ways to read the same instrument. Each is tested twice on the identical
        bars: a <b>backtest</b> over the older 60%, then a <b>forward test</b> on the most recent
        40%, held back and scored as if unseen. A rule that made money before but fails the
        forward test is not working now. Click a row to load that model on the chart.
      </p>

      {consensus && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-3 py-2.5"
             style={{ background: "var(--accent-soft)" }}>
          <span className="t-label">
            Consensus
            <Info term="consensus" />
          </span>
          <span className="t-title" style={{ color: verdictColor }}>
            {consensus.verdict === "mixed" ? "No agreement" : `Leaning ${consensus.verdict}`}
          </span>
          <span className="t-caption">
            <b style={{ color: "var(--up)" }}>{consensus.long} long</b> ·{" "}
            <b style={{ color: "var(--down)" }}>{consensus.short} short</b> ·{" "}
            {consensus.flat} flat
          </span>
          {agreement && (
            <span className="t-caption">
              worth ~<b>{agreement.effectiveModels.toFixed(1)}</b> independent opinions
              <Info term="correlation" />
            </span>
          )}
          {context && (
            <span className="t-caption ml-auto">
              EMA structure <b>{context.structure}</b> · ADX{" "}
              <b>{Number(context.adx).toFixed(0)}</b> · RSI{" "}
              <b>{Number(context.rsi).toFixed(0)}</b> · ATR{" "}
              <b>{Number(context.atrPct).toFixed(2)}%</b>
            </span>
          )}
        </div>
      )}

      <div className="mt-3 -mx-2 overflow-x-auto">
        <table className="dtable w-full min-w-[54rem] text-left">
          <thead>
            <tr className="t-label">
              <th className="px-2 py-2 font-semibold">Model</th>
              <th className="px-2 py-2 text-center font-semibold">Now</th>
              <th className="px-2 py-2 text-right font-semibold">Entry</th>
              <th className="px-2 py-2 text-right font-semibold">Stop</th>
              <th className="px-2 py-2 text-right font-semibold">Target</th>
              <th className="px-2 py-2 text-right font-semibold">Net</th>
              <th className="px-2 py-2 text-right font-semibold">
                PF
              </th>
              <th className="px-2 py-2 text-right font-semibold">Win</th>
              <th className="px-2 py-2 text-right font-semibold">n</th>
              <th className="px-2 py-2 text-right font-semibold">Backtest</th>
              <th className="px-2 py-2 text-right font-semibold">Forward</th>
              <th className="px-2 py-2 text-center font-semibold">Verdict</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                onClick={() => onPick(r.id)}
                className="cursor-pointer align-top"
                style={{ background: r.id === active ? "var(--accent-soft)" : undefined }}
                title={r.blurb}
              >
                <td className="px-2 py-2">
                  <div className="t-body font-semibold">{r.label}</div>
                  <div className="t-caption">{r.family}</div>
                </td>
                <td className="px-2 py-2 text-center">
                  <span
                    className="rounded-full px-2 py-0.5 text-[0.6875rem] font-bold"
                    style={{
                      color: ACTION_COLOR[r.action],
                      background: `${ACTION_COLOR[r.action]}1a`,
                    }}
                  >
                    {r.action}
                  </span>
                </td>
                <td className="tnum t-caption px-2 py-2 text-right">{fmt(r.entry)}</td>
                <td className="tnum t-caption px-2 py-2 text-right" style={{ color: r.stop ? "var(--down)" : undefined }}>
                  {fmt(r.stop)}
                </td>
                <td className="tnum t-caption px-2 py-2 text-right" style={{ color: r.target ? "var(--up)" : undefined }}>
                  {fmt(r.target)}
                </td>
                <td
                  className="tnum t-caption px-2 py-2 text-right font-semibold"
                  style={{ color: r.netProfitPct >= 0 ? "var(--up)" : "var(--down)" }}
                >
                  {r.netProfitPct >= 0 ? "+" : ""}
                  {r.netProfitPct.toFixed(1)}%
                </td>
                <td
                  className="tnum t-caption px-2 py-2 text-right"
                  style={{ color: (r.profitFactor ?? 99) >= 1 ? "var(--up)" : "var(--down)" }}
                >
                  {r.profitFactor == null ? "∞" : r.profitFactor.toFixed(2)}
                </td>
                <td className="tnum t-caption px-2 py-2 text-right">{r.winRatePct.toFixed(0)}%</td>
                <td
                  className="tnum t-caption px-2 py-2 text-right"
                  style={{ color: r.thin ? "var(--warn)" : undefined }}
                  title={r.thin ? "Fewer than 10 closed trades: not statistically meaningful" : undefined}
                >
                  {r.trades}
                </td>
                <td className="tnum t-caption px-2 py-2 text-right">
                  {r.forward ? `${fmtR(r.forward.inSample.expectancyR)} (${r.forward.inSample.trades})` : "—"}
                </td>
                <td
                  className="tnum t-caption px-2 py-2 text-right font-semibold"
                  style={{
                    color: r.forward
                      ? r.forward.outOfSample.expectancyR > 0
                        ? "var(--up)"
                        : "var(--down)"
                      : undefined,
                  }}
                >
                  {r.forward ? `${fmtR(r.forward.outOfSample.expectancyR)} (${r.forward.outOfSample.trades})` : "—"}
                </td>
                <td className="px-2 py-2 text-center">
                  {r.forward ? (
                    <span
                      className="t-caption rounded-full px-2 py-0.5 font-semibold whitespace-nowrap"
                      style={{
                        color: VERDICT_COLOR[r.forward.verdict],
                        background: `${VERDICT_COLOR[r.forward.verdict]}1a`,
                      }}
                      title={r.forward.verdictNote}
                    >
                      {r.forward.verdict}
                    </span>
                  ) : (
                    <span className="t-caption">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {agreement && (
        <p className="t-caption mt-3 rounded-xl px-3 py-2" style={{ background: "var(--hairline)" }}>
          <b style={{ color: "var(--text-2)" }}>Are these seven really seven opinions?</b>{" "}
          {agreement.interpretation}
          {agreement.mostSimilar && (
            <>
              {" "}Most alike: {agreement.mostSimilar.a} and {agreement.mostSimilar.b} at{" "}
              {agreement.mostSimilar.r.toFixed(2)}.
            </>
          )}
        </p>
      )}

      <p className="t-caption mt-3">
        Backtest and Forward columns show expectancy in <b>R</b> per trade with the trade count in
        brackets. Amber <b>n</b> means fewer than 10 closed trades, where win rate and profit factor carry
        almost no information. A model that looks brilliant on 2 trades has told you nothing.
        Only the house EMA model is cross-checked against the Python engine; the rest share its
        execution engine but not its parity test.
      </p>
    </div>
  );
}


function fmtR(v: number) {
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}R`;
}
