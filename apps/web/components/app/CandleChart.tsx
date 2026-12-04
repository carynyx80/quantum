"use client";
import type { Candle } from "@qubit/shared";
import { ColorType, createChart, CrosshairMode, LineStyle, PriceScaleMode, type IChartApi, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef } from "react";

const FG = "#EDEDED";
const ASH = "#8A8A8A";
const toSec = (t: number) => (t > 1e12 ? Math.floor(t / 1000) : Math.floor(t)) as UTCTimestamp;

function dedupe<T extends { time: UTCTimestamp }>(xs: T[]): T[] {
  const m = new Map<number, T>();
  for (const x of xs) m.set(x.time, x);
  return [...m.values()].sort((a, b) => a.time - b.time);
}

function baseChart(el: HTMLDivElement, height: number): IChartApi {
  return createChart(el, {
    height,
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: ASH, fontFamily: "var(--font-mono), ui-monospace, monospace", fontSize: 11 },
    grid: { vertLines: { color: "rgba(237,237,237,0.04)" }, horzLines: { color: "rgba(237,237,237,0.04)" } },
    rightPriceScale: { borderColor: "rgba(237,237,237,0.08)" },
    timeScale: { borderColor: "rgba(237,237,237,0.08)", timeVisible: true, secondsVisible: false },
    crosshair: { mode: CrosshairMode.Normal, vertLine: { color: ASH, labelBackgroundColor: "#1C1C1C" }, horzLine: { color: ASH, labelBackgroundColor: "#1C1C1C" } },
    localization: { priceFormatter: (p: number) => (p < 0.0001 ? p.toExponential(2) : p.toPrecision(5)) },
  });
}

export default function CandleChart({ candles, height = 320 }: { candles: Candle[]; height?: number }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current) return;
    const chart = baseChart(el.current, height);
    const series = chart.addCandlestickSeries({
      upColor: FG,
      borderUpColor: FG,
      wickUpColor: FG,
      downColor: "rgba(0,0,0,0)", // hollow
      borderDownColor: ASH,
      wickDownColor: ASH,
      priceFormat: { type: "custom", minMove: 1e-12, formatter: (p: number) => (p < 0.0001 ? p.toExponential(2) : p.toPrecision(5)) },
    });
    series.setData(dedupe(candles.map((c) => ({ time: toSec(c.t), open: c.o, high: c.h, low: c.l, close: c.c }))));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [candles, height]);
  return <div ref={el} style={{ height }} className="w-full" data-testid="candle-chart" />;
}

export interface LineSeriesInput { label: string; candles: Candle[] }

/** Shared view for entangled pairs: both price lines, normalized to % change so they share one axis. */
export function DualLineChart({ a, b, height = 300 }: { a: LineSeriesInput; b: LineSeriesInput; height?: number }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current) return;
    const chart = baseChart(el.current, height);
    chart.applyOptions({ rightPriceScale: { mode: PriceScaleMode.Percentage } });
    const sa = chart.addLineSeries({ color: FG, lineWidth: 2, title: a.label });
    const sb = chart.addLineSeries({ color: ASH, lineWidth: 2, lineStyle: LineStyle.Dashed, title: b.label });
    sa.setData(dedupe(a.candles.map((c) => ({ time: toSec(c.t), value: c.c }))));
    sb.setData(dedupe(b.candles.map((c) => ({ time: toSec(c.t), value: c.c }))));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [a, b, height]);
  return <div ref={el} style={{ height }} className="w-full" data-testid="dual-chart" />;
}
