"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  IChartApi,
  ISeriesApi,
  LineSeries,
  LineStyle,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import type { Candle } from "@/lib/indicators";

export type Marker = { time: number; side: "buy" | "sell" };

type Props = {
  candles: Candle[];
  emaFast: number[];
  emaSlow: number[];
  markers: Marker[];
  stop?: number | null;
  target?: number | null;
  entry?: number | null;
  precision: number;
  /** Binance stream name, e.g. "btcusdt@kline_1h". Omitted for stocks. */
  stream?: string;
  onLivePrice?: (price: number) => void;
};

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

export default function Chart({
  candles,
  emaFast,
  emaSlow,
  markers,
  stop,
  target,
  entry,
  precision,
  stream,
  onLivePrice,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const fastRef = useRef<ISeriesApi<"Line"> | null>(null);
  const slowRef = useRef<ISeriesApi<"Line"> | null>(null);
  const priceLines = useRef<ReturnType<ISeriesApi<"Candlestick">["createPriceLine"]>[]>([]);
  const livePrice = useRef(onLivePrice);
  livePrice.current = onLivePrice;

  // --- build once, and rebuild only when the colour scheme flips -----------
  useEffect(() => {
    if (!host.current) return;
    let chart: IChartApi | null = null;

    const build = () => {
      if (!host.current) return;
      chart?.remove();

      const text3 = css("--text-3", "#8a8a8e");
      const up = css("--up", "#1a9c53");
      const down = css("--down", "#d7263d");

      chart = createChart(host.current, {
        layout: {
          background: { type: ColorType.Solid, color: "transparent" },
          textColor: text3,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
          fontSize: 11,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: css("--hairline", "rgba(120,120,128,0.12)") },
          horzLines: { color: css("--hairline", "rgba(120,120,128,0.12)") },
        },
        rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.18 } },
        timeScale: { borderVisible: false, rightOffset: 4, secondsVisible: false },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { color: text3, width: 1, style: LineStyle.Dotted, labelBackgroundColor: up },
          horzLine: { color: text3, width: 1, style: LineStyle.Dotted, labelBackgroundColor: up },
        },
        handleScale: { axisPressedMouseMove: { time: true, price: false } },
        autoSize: true,
      });

      priceRef.current = chart.addSeries(CandlestickSeries, {
        upColor: up,
        downColor: down,
        borderUpColor: up,
        borderDownColor: down,
        wickUpColor: up,
        wickDownColor: down,
        priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
      });
      fastRef.current = chart.addSeries(LineSeries, {
        color: css("--accent", "#0a7cff"),
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      slowRef.current = chart.addSeries(LineSeries, {
        color: text3,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

      chartRef.current = chart;
      paint();
    };

    build();

    // autoSize handles resizing; this only rebuilds when the theme flips.
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", build);

    return () => {
      mq.removeEventListener("change", build);
      chart?.remove();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [precision]);

  // --- data -----------------------------------------------------------------
  const paint = () => {
    const price = priceRef.current;
    if (!price || !candles.length) return;

    price.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );

    const line = (vals: number[]) =>
      candles
        .map((c, i) => ({ time: c.time as UTCTimestamp, value: vals[i] }))
        .filter((p) => Number.isFinite(p.value));

    fastRef.current?.setData(line(emaFast));
    slowRef.current?.setData(line(emaSlow));

    createSeriesMarkers(
      price,
      markers.map((m) => ({
        time: m.time as Time,
        position: m.side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
        color: m.side === "buy" ? css("--up", "#1a9c53") : css("--down", "#d7263d"),
        shape: m.side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
        text: m.side === "buy" ? "BUY" : "SELL",
      })),
    );

    // Bracket levels for whatever is currently open.
    for (const l of priceLines.current) price.removePriceLine(l);
    priceLines.current = [];
    const add = (value: number, color: string, title: string) =>
      priceLines.current.push(
        price.createPriceLine({
          price: value,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title,
        }),
      );
    if (entry) add(entry, css("--text-2", "#56565c"), "entry");
    if (stop) add(stop, css("--down", "#d7263d"), "stop");
    if (target) add(target, css("--up", "#1a9c53"), "target");

    chartRef.current?.timeScale().fitContent();
  };

  useEffect(paint, [candles, emaFast, emaSlow, markers, stop, target, entry]);

  // --- live bars over Binance's public websocket ----------------------------
  useEffect(() => {
    if (!stream) return;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const connect = () => {
      ws = new WebSocket(`wss://stream.binance.com:9443/ws/${stream}`);

      ws.onmessage = (ev) => {
        const k = JSON.parse(ev.data)?.k;
        if (!k || !priceRef.current) return;
        const bar = {
          time: Math.floor(k.t / 1000) as UTCTimestamp,
          open: +k.o,
          high: +k.h,
          low: +k.l,
          close: +k.c,
        };
        // `update` handles both "same bar moved" and "new bar opened".
        priceRef.current.update(bar);
        livePrice.current?.(bar.close);
      };

      ws.onclose = () => {
        if (!closed) retry = setTimeout(connect, 3000);
      };
      ws.onerror = () => ws?.close();
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }, [stream]);

  return <div ref={host} className="h-full w-full" />;
}
