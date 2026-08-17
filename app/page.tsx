"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { ModelRow } from "@/app/api/models/route";
import type { ScanRow } from "@/app/api/scan/route";
import type { Candle } from "@/lib/indicators";
import { findInstrument, GROUP_ORDER, TIMEFRAMES, Timeframe, UNIVERSE } from "@/lib/markets";
import type { LiveSignal, Metrics as M, Trade } from "@/lib/strategy";
import type { Setup } from "@/lib/setups";
import type { Agreement } from "@/lib/validate";
import { DEFAULT_STRATEGY, STRATEGIES } from "@/lib/strategies";
import AskAI, { Turn } from "@/components/AskAI";
import Insight from "@/components/Insight";
import Metrics from "@/components/Metrics";
import ModelGrid from "@/components/ModelGrid";
import Scanner from "@/components/Scanner";
import Select from "@/components/Select";
import TradeSetups from "@/components/TradeSetups";
import SignalCard from "@/components/SignalCard";
import Position from "@/components/Position";
import TradePlan from "@/components/TradePlan";

// lightweight-charts touches `document` on import, so keep it off the server.
const Chart = dynamic(() => import("@/components/Chart"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse rounded-xl bg-black/5" />,
});

type Feed = {
  symbol: string;
  label: string;
  market: string;
  isFutures: boolean;
  candles: Candle[];
  overlays: { emaFast: number[]; emaSlow: number[]; rsi: number[]; adx: number[] };
  markers: { time: number; side: "buy" | "sell" }[];
  signal: LiveSignal | null;
  metrics: M;
  trades: Trade[];
};

type ModelsResponse = {
  rows: ModelRow[];
  setups: Setup[];
  agreement: Agreement;
  consensus: { long: number; short: number; flat: number; verdict: string };
  context: Record<string, number | string>;
  bars: number;
};

const REFRESH_MS = 30_000;

export default function Page() {
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [timeframe, setTimeframe] = useState<Timeframe>("1h");
  const [strategyId, setStrategyId] = useState(DEFAULT_STRATEGY);

  const [feed, setFeed] = useState<Feed | null>(null);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [lastTick, setLastTick] = useState<number | null>(null);
  const [ticks, setTicks] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [scan, setScan] = useState<ScanRow[]>([]);
  const [scanning, setScanning] = useState(true);

  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);

  const [insight, setInsight] = useState({ text: "", model: "", degraded: false, error: "" });
  const [insightLoading, setInsightLoading] = useState(false);

  const [turns, setTurns] = useState<Turn[]>([]);
  const [askLoading, setAskLoading] = useState(false);
  const [askError, setAskError] = useState("");

  const instrument = findInstrument(symbol);
  const isCrypto = instrument?.market === "crypto";

  const decimals = useMemo(() => {
    const p = livePrice ?? feed?.signal?.price ?? 100;
    return p >= 1000 ? 2 : p >= 1 ? 3 : 6;
  }, [livePrice, feed]);

  /** Every data arrival, streamed or polled, counts as a tick. */
  const registerTick = useCallback((price?: number) => {
    if (price != null) setLivePrice(price);
    setLastTick(Date.now());
    setTicks((n) => n + 1);
  }, []);

  /* ---------------------------------------------------------------- data */
  const loadFeed = useCallback(async () => {
    try {
      const res = await fetch(`/api/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&strategy=${strategyId}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load candles");
      setFeed(json);
      setError(null);
      // A poll is only a tick for instruments with no socket; crypto ticks from
      // the websocket and would otherwise double count.
      if (!isCrypto) registerTick(json.signal?.price);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load candles");
    } finally {
      setLoading(false);
    }
  }, [symbol, timeframe, strategyId, isCrypto, registerTick]);

  useEffect(() => {
    setLoading(true);
    setLivePrice(null);
    setLastTick(null);
    setTicks(0);
    loadFeed();
    const id = setInterval(loadFeed, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadFeed]);

  useEffect(() => {
    let cancelled = false;
    setScanning(true);
    fetch(`/api/scan?timeframe=${timeframe}`)
      .then((r) => r.json())
      .then((d) => !cancelled && setScan(d.rows ?? []))
      .catch(() => !cancelled && setScan([]))
      .finally(() => !cancelled && setScanning(false));
    return () => {
      cancelled = true;
    };
  }, [timeframe]);

  useEffect(() => {
    let cancelled = false;
    setModelsLoading(true);
    fetch(`/api/models?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}`)
      .then((r) => r.json())
      .then((d) => !cancelled && setModels(d.rows ? d : null))
      .catch(() => !cancelled && setModels(null))
      .finally(() => !cancelled && setModelsLoading(false));
    return () => {
      cancelled = true;
    };
  }, [symbol, timeframe]);

  /* ------------------------------------------------------------- insight */
  const lastInsightKey = useRef("");
  // read inside the callback without making it a dependency
  const activeStrategyRef = useRef("");
  activeStrategyRef.current =
    STRATEGIES.find((s) => s.id === strategyId)?.label ?? strategyId;
  const fetchInsight = useCallback(async () => {
    if (!feed?.signal) return;
    setInsightLoading(true);
    try {
      const res = await fetch("/api/insight", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: feed.symbol,
          label: feed.label,
          timeframe,
          strategy: activeStrategyRef.current,
          price: livePrice ?? feed.signal.price,
          signal: feed.signal,
          metrics: feed.metrics,
          top: scan.slice(0, 5).map((r) => ({
            symbol: r.symbol,
            action: r.action,
            score: Math.round(r.score),
          })),
        }),
      });
      const json = await res.json();
      setInsight({
        text: json.text ?? "",
        model: json.model ?? "",
        degraded: !!json.degraded,
        error: json.error ?? "",
      });
    } catch {
      setInsight({
        text: "Could not reach the insight service.",
        model: "",
        degraded: true,
        error: "network error",
      });
    } finally {
      setInsightLoading(false);
    }
    // livePrice deliberately excluded: it ticks constantly and would spam the model
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, timeframe, scan]);

  useEffect(() => {
    const key = `${feed?.symbol}-${timeframe}-${strategyId}-${feed?.signal?.action}-${feed?.signal?.state}`;
    if (!feed?.signal || key === lastInsightKey.current) return;
    lastInsightKey.current = key;
    fetchInsight();
  }, [feed, timeframe, strategyId, fetchInsight]);

  /* ----------------------------------------------------------------- ask */
  const ask = useCallback(
    async (question: string) => {
      setAskError("");
      setAskLoading(true);
      const history = turns.slice(-6);
      setTurns((t) => [...t, { role: "user", content: question }]);
      try {
        const res = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question,
            symbol,
            label: feed?.label,
            timeframe,
            context: models?.context,
            signal: feed?.signal,
            metrics: feed?.metrics,
            models: models?.rows?.map((r) => ({
              model: r.label,
              action: r.action,
              net: +r.netProfitPct.toFixed(1),
              pf: r.profitFactor,
              win: +r.winRatePct.toFixed(0),
              n: r.trades,
            })),
            history,
          }),
        });
        const json = await res.json();
        if (json.error) setAskError(json.error);
        if (json.text) setTurns((t) => [...t, { role: "assistant", content: json.text }]);
      } catch {
        setAskError("Could not reach the AI service.");
      } finally {
        setAskLoading(false);
      }
    },
    [turns, symbol, timeframe, feed, models],
  );

  // A new instrument or timeframe makes the previous conversation misleading.
  useEffect(() => {
    setTurns([]);
    setAskError("");
  }, [symbol, timeframe]);

  /* ----------------------------------------------------------------- ui */
  const activeStrategy = STRATEGIES.find((s) => s.id === strategyId) ?? STRATEGIES[0];

  return (
    <main className="mx-auto w-full max-w-7xl px-4 pb-16 pt-6 sm:px-6">
      <header className="material-thick sticky top-3 z-20 mb-5 flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="mr-auto">
          <h1 className="t-title">Quant Desk</h1>
          <p className="t-caption">{activeStrategy.label} · 2×ATR stop · 4×ATR target · 2% risk</p>
        </div>

        <div className="seg" role="tablist" aria-label="Timeframe">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.value}
              role="tab"
              aria-selected={timeframe === tf.value}
              data-on={timeframe === tf.value}
              className="seg-item"
              title={tf.horizon}
              onClick={() => setTimeframe(tf.value)}
            >
              {tf.label}
            </button>
          ))}
        </div>

        <Select
          label="Strategy model"
          value={strategyId}
          onChange={setStrategyId}
          options={STRATEGIES.map((s) => ({
            value: s.id,
            label: s.label,
            note: s.family,
          }))}
          minWidth={20}
        />

        <Select
          label="Instrument"
          value={symbol}
          onChange={setSymbol}
          groupOrder={GROUP_ORDER}
          options={UNIVERSE.map((i) => ({
            value: i.symbol,
            label: i.label,
            note: i.note ?? i.symbol,
            group: i.group,
          }))}
          searchable
          minWidth={22}
        />
      </header>

      {error && (
        <div
          className="material relative mb-5 p-4"
          style={{ borderColor: "var(--down)", color: "var(--down)" }}
        >
          <p className="t-body">{error}</p>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1.6fr_1fr]">
        {/* The right rail grows and shrinks with the trade state: a flat desk
            has no position panel, an open one adds ~400px. Grid stretches both
            columns to the taller of the two, so the slack has to go somewhere
            or the metrics card ends short of the rail. The chart keeps a fixed
            height and the metrics trade list takes the slack instead: a taller
            chart just stretches the same candles, a taller list shows more. */}
        <div className="flex flex-col gap-5">
          <div className="material relative h-[20rem] shrink-0 p-3 sm:h-[24rem]">
            {feed && (
              <Chart
                candles={feed.candles}
                emaFast={feed.overlays.emaFast}
                emaSlow={feed.overlays.emaSlow}
                markers={feed.markers}
                stop={feed.signal?.stop}
                target={feed.signal?.target}
                entry={feed.signal?.entryPrice}
                precision={decimals}
                stream={isCrypto ? `${symbol.toLowerCase()}@kline_${timeframe}` : undefined}
                onLivePrice={registerTick}
              />
            )}
            {loading && !feed && (
              <div className="flex h-full items-center justify-center">
                <p className="t-caption">Loading {symbol}…</p>
              </div>
            )}
          </div>

          {feed && (
            <Metrics
              metrics={feed.metrics}
              trades={feed.trades}
              timeframe={timeframe}
              decimals={decimals}
              bars={feed.candles.length}
            />
          )}
        </div>

        <div className="flex flex-col gap-5">
          <SignalCard
            signal={feed?.signal ?? null}
            label={feed?.label ?? symbol}
            symbol={symbol}
            livePrice={livePrice}
            decimals={decimals}
            streaming={!!isCrypto}
            lastTick={lastTick}
            ticks={ticks}
            candles={feed?.candles ?? []}
            timeframe={timeframe}
            isFutures={!!feed?.isFutures}
          />
          <Position
            signal={feed?.signal ?? null}
            livePrice={livePrice}
            decimals={decimals}
            timeframe={timeframe}
            candles={feed?.candles ?? []}
          />
          <TradePlan signal={feed?.signal ?? null} decimals={decimals} />
          <Insight
            text={insight.text}
            model={insight.model}
            degraded={insight.degraded}
            error={insight.error}
            loading={insightLoading}
            onRefresh={fetchInsight}
          />
        </div>
      </div>

      <div className="mt-5">
        <TradeSetups
          setups={models?.setups ?? []}
          symbol={symbol}
          timeframe={timeframe}
          loading={modelsLoading}
          decimals={decimals}
        />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1.6fr_1fr]">
        <ModelGrid
          rows={models?.rows ?? []}
          consensus={models?.consensus ?? null}
          context={models?.context ?? null}
          symbol={symbol}
          timeframe={timeframe}
          bars={models?.bars ?? 0}
          loading={modelsLoading}
          active={strategyId}
          onPick={setStrategyId}
          decimals={decimals}
          agreement={models?.agreement ?? null}
        />
        <AskAI
          turns={turns}
          loading={askLoading}
          error={askError}
          onAsk={ask}
          onClear={() => setTurns([])}
        />
      </div>

      <div className="mt-5">
        <Scanner rows={scan} active={symbol} loading={scanning} onPick={setSymbol} />
      </div>

      <footer className="t-caption mt-8 leading-relaxed">
        <p>
          Signals are mechanical output of a fixed rule set, computed from delayed or
          public-endpoint data. Backtested results are hypothetical and include commission and
          slippage assumptions that may not match your broker. This is not financial advice.
        </p>
      </footer>
    </main>
  );
}
