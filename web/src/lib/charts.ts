import { tr, locale } from "./i18n";
import { theme } from "./theme.svelte";
import { THERMAL_STOPS } from "./format";
import { timeWindow } from "./range";

/** Couleurs du thème courant (lues sur :root). */
export function themeColors() {
  void [theme.mode, theme.palette, theme.accent, theme.ambiance, theme.glass]; // les graphes se redessinent quand on change de thème
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return { ink: v("--ink"), ink2: v("--ink-2"), ink3: v("--ink-3"), line: v("--line"), panel: v("--panel-solid") || v("--panel"), ember: v("--ember"), glacier: v("--glacier"), moss: v("--moss") };
}

const fr = (t: number, withDay: boolean) =>
  new Date(t).toLocaleString(locale, withDay ? { weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

/**
 * Périodes de chauffe : plages où le brûleur tournait, regroupées quand moins de
 * 20 minutes les séparent (une chaudière qui fait des cycles courts reste « en chauffe »).
 */
export function burnerBands(points: Array<[number, number]>, end: number, mergeMs = 20 * 60e3): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start: number | null = null;
  for (const [t, v] of points) {
    if (v && start === null) start = t;
    else if (!v && start !== null) {
      out.push([start, t]);
      start = null;
    }
  }
  if (start !== null) out.push([start, end]);
  const merged: Array<[number, number]> = [];
  for (const b of out) {
    const last = merged.at(-1);
    if (last && b[0] - last[1] < mergeMs) last[1] = b[1];
    else merged.push([...b]);
  }
  return merged;
}

export interface TempSeries {
  temperature: Array<[number, number]>;
  setpoint?: Array<[number, number]>;
  outside?: Array<[number, number]>;
  burner?: Array<[number, number]>;
  valve?: Array<[number, number]>;
}

/**
 * Courbe de température : le trait prend la couleur de la température (échelle thermique),
 * la consigne en marches pointillées, l'extérieur en gris, et les plages où le brûleur
 * tournait en fond braise.
 */
export function temperatureOption(s: TempSeries, opts: { range: string; compact?: boolean } = { range: "24h" }) {
  const c = themeColors();
  const now = Date.now();
  const withDay = opts.range !== "6h" && opts.range !== "24h";
  const all = [...s.temperature, ...(s.setpoint ?? []), ...(s.outside ?? [])].map((p) => p[1]);
  const min = all.length ? Math.floor(Math.min(...all) - 1) : 0;
  const max = all.length ? Math.ceil(Math.max(...all) + 1) : 25;
  const bands = s.burner?.length ? burnerBands(s.burner, now) : [];
  return {
    animationDuration: 500,
    grid: { left: 8, right: 12, top: opts.compact ? 10 : 28, bottom: opts.compact ? 8 : 52, containLabel: true },
    legend: opts.compact ? undefined : { top: 0, left: 0, icon: "roundRect", itemWidth: 14, itemHeight: 4, textStyle: { color: c.ink2, fontFamily: "Figtree" }, data: [tr("Température"), ...(s.setpoint?.length ? [tr("Consigne")] : []), ...(s.outside?.length ? [tr("Dehors")] : []), ...(bands.length ? [tr("Chaudière en chauffe")] : [])] },
    tooltip: {
      trigger: "axis",
      backgroundColor: c.panel,
      borderColor: c.line,
      textStyle: { color: c.ink, fontFamily: "Figtree" },
      valueFormatter: (v: unknown) => (typeof v === "number" ? `${v.toLocaleString(locale, { maximumFractionDigits: 1 })} °C` : "–"),
      axisPointer: { type: "line", lineStyle: { color: c.ink3 } },
    },
    xAxis: {
      type: "time",
      ...timeWindow(opts.range),
      axisLine: { lineStyle: { color: c.line } },
      axisLabel: { color: c.ink3, hideOverlap: true, formatter: (v: number) => fr(v, withDay) },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      min,
      max,
      splitNumber: 4,
      axisLabel: { color: c.ink3, formatter: (v: number) => `${v}°` },
      splitLine: { lineStyle: { color: c.line, type: [3, 4] } },
    },
    visualMap: {
      show: false,
      seriesIndex: 0,
      dimension: 1,
      pieces: THERMAL_STOPS.slice(0, -1).map(([t0, rgb], i) => ({ gte: i === 0 ? -50 : t0, lt: THERMAL_STOPS[i + 1]![0], color: `rgb(${rgb.join(",")})` })).concat([{ gte: THERMAL_STOPS.at(-1)![0], lt: 80, color: `rgb(${THERMAL_STOPS.at(-1)![1].join(",")})` }]),
    },
    dataZoom: opts.compact ? [] : [{ type: "inside" }, { type: "slider", height: 18, bottom: 8, borderColor: c.line, fillerColor: "rgba(47,143,234,0.12)", handleSize: 14, showDetail: false, dataBackground: { lineStyle: { color: c.line }, areaStyle: { color: c.line } } }],
    series: [
      {
        name: tr("Température"),
        type: "line",
        data: s.temperature,
        smooth: 0.3,
        showSymbol: false,
        lineStyle: { width: 3 },
        z: 3,
        markArea: bands.length ? { silent: true, itemStyle: { color: "rgba(255,107,44,0.10)" }, data: bands.map(([a, b]) => [{ xAxis: a }, { xAxis: b }]) } : undefined,
      },
      ...(s.setpoint?.length ? [{ name: tr("Consigne"), type: "line", step: "end", data: [...s.setpoint, [now, s.setpoint.at(-1)![1]]], showSymbol: false, lineStyle: { width: 1.5, type: [6, 4], color: c.ember }, itemStyle: { color: c.ember }, z: 2 }] : []),
      ...(s.outside?.length ? [{ name: tr("Dehors"), type: "line", data: s.outside, smooth: 0.3, showSymbol: false, lineStyle: { width: 1.5, color: c.ink3 }, itemStyle: { color: c.ink3 }, z: 1 }] : []),
      ...(bands.length ? [{ name: tr("Chaudière en chauffe"), type: "line", data: [], itemStyle: { color: "rgba(255,107,44,0.5)" } }] : []),
    ],
  };
}

/** Courbe simple d'une valeur (puissance, batterie, humidité…), en marches pour les états. */
export function seriesOption(points: Array<[number, number]>, opts: { unit?: string; color?: string; step?: boolean; range: string; name: string }) {
  const c = themeColors();
  const color = opts.color ?? c.glacier;
  const withDay = opts.range !== "6h" && opts.range !== "24h";
  return {
    animationDuration: 400,
    grid: { left: 8, right: 12, top: 16, bottom: 46, containLabel: true },
    tooltip: {
      trigger: "axis",
      backgroundColor: c.panel,
      borderColor: c.line,
      textStyle: { color: c.ink },
      valueFormatter: (v: unknown) => (typeof v === "number" ? `${v.toLocaleString(locale, { maximumFractionDigits: 2 })}${opts.unit ? ` ${opts.unit}` : ""}` : "–"),
    },
    xAxis: { type: "time", ...timeWindow(opts.range), axisLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.ink3, hideOverlap: true, formatter: (v: number) => fr(v, withDay) } },
    yAxis: { type: "value", scale: !opts.step, axisLabel: { color: c.ink3, formatter: (v: number) => (opts.step ? (v ? tr("oui") : tr("non")) : `${v}${opts.unit ? ` ${opts.unit}` : ""}`) }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } }, ...(opts.step ? { min: 0, max: 1, interval: 1 } : {}) },
    dataZoom: [{ type: "inside" }, { type: "slider", height: 18, bottom: 6, borderColor: c.line, showDetail: false }],
    series: [{ name: opts.name, type: "line", step: opts.step ? "end" : undefined, data: points, showSymbol: false, smooth: opts.step ? false : 0.25, lineStyle: { width: 2.5, color }, itemStyle: { color }, areaStyle: { color, opacity: 0.12 } }],
  };
}

/** Batterie (0-100 %) avec les périodes de charge en bandes vertes. */
export function batteryOption(points: Array<[number, number]>, bands: Array<[number, number]>, opts: { range: string; name: string }) {
  const base = seriesOption(points, { unit: "%", range: opts.range, name: opts.name, color: themeColors().moss });
  const s0 = base.series[0]!;
  return {
    ...base,
    yAxis: { ...base.yAxis, scale: false, min: 0, max: 100 },
    series: [
      {
        ...s0,
        smooth: false,
        markArea: bands.length
          ? { silent: true, itemStyle: { color: "rgba(46,170,110,0.16)" }, label: { show: true, position: "insideTop", color: themeColors().moss, formatter: tr("en charge") }, data: bands.map(([a, b]) => [{ xAxis: a }, { xAxis: b }]) }
          : undefined,
      },
    ],
  };
}
