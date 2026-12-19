<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Droplet, Snowflake } from "@lucide/svelte";
  import Chart from "../components/Chart.svelte";
  import WeatherCards from "../components/WeatherCards.svelte";
  import { get } from "../lib/api";
  import { themeColors } from "../lib/charts";
  import { deg, THERMAL_STOPS, thermal, time } from "../lib/format";
  import { dayKey, dayName, wxIcon, type Wx } from "../lib/weather";

  let w = $state<Wx | null>(null);
  let sel = $state(0);
  let error = $state<string | null>(null);
  $effect(() => {
    get<Wx>("/api/weather").then((x) => (w = x)).catch((e) => (error = (e as Error).message));
  });

  const day = (d: string, i: number) => dayName(d, i, true);
  const hours = $derived(w ? w.hourly.filter((h) => h.t >= Date.now() - 3600e3).slice(0, 48) : []);
  /** Heure par heure du jour choisi (les prochaines heures pour aujourd'hui). */
  const strip = $derived.by(() => {
    if (!w) return [];
    const d = w.daily[sel];
    if (!d) return [];
    if (sel === 0) return w.hourly.filter((h) => h.t >= Date.now() - 3600e3).slice(0, 24);
    return w.hourly.filter((h) => dayKey(h.t) === d.date);
  });
  const span = $derived(w && w.daily.length ? { lo: Math.min(...w.daily.map((d) => d.tmin)), hi: Math.max(...w.daily.map((d) => d.tmax)) } : { lo: 0, hi: 1 });
  const hh = (t: number) => `${new Date(t).getHours()} h`;

  const hourlyOption = $derived.by(() => {
    if (!hours.length) return {};
    const c = themeColors();
    return {
      grid: { left: 8, right: 8, top: 30, bottom: 8, containLabel: true },
      legend: { top: 0, right: 0, data: [tr("Température"), { name: tr("Pluie"), icon: "roundRect" }], textStyle: { color: c.ink2 }, itemWidth: 12, itemHeight: 8, formatter: (n: string) => (n === tr("Pluie") ? tr("Risque de pluie") : n) },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink } },
      xAxis: { type: "time", axisLabel: { color: c.ink3, formatter: (v: number) => time(v) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: [
        { type: "value", axisLabel: { color: c.ink3, formatter: "{value}°" }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } }, scale: true },
        { type: "value", min: 0, max: 100, axisLabel: { show: false }, splitLine: { show: false } },
      ],
      visualMap: { show: false, seriesIndex: 0, dimension: 1, pieces: THERMAL_STOPS.slice(0, -1).map(([t0, rgb], i) => ({ gte: i === 0 ? -50 : t0, lt: THERMAL_STOPS[i + 1]![0], color: `rgb(${rgb.join(",")})` })) },
      series: [
        { name: tr("Température"), type: "line", data: hours.map((h) => [h.t, h.temp]), smooth: 0.3, showSymbol: false, lineStyle: { width: 3 }, z: 3, tooltip: { valueFormatter: (v: number) => `${v} °C` } },
        { name: tr("Pluie"), type: "bar", yAxisIndex: 1, data: hours.map((h) => [h.t, h.precipProb ?? 0]), itemStyle: { color: "rgba(47,143,234,0.65)", borderRadius: [2, 2, 0, 0] }, barWidth: 5, z: 1, tooltip: { valueFormatter: (v: number) => `${v} %` } },
      ],
    };
  });
</script>

<header class="head"><h1>{tr("Météo")}</h1></header>
{#if error}
  <p class="muted">{error}</p>
{:else if !w}
  <p class="muted">{tr("Lecture des prévisions…")}</p>
{:else}
  <WeatherCards {w} day={sel} />

  {#if w.outlook.frostDays.length || w.outlook.snowCm}
    <section class="outlook" class:warn={w.outlook.level === "warning"}>
      <Snowflake size={20} />
      <p>
        {#if w.outlook.frostDays.length}{tr("Gel prévu {length} jour", { length: w.outlook.frostDays.length })}{w.outlook.frostDays.length > 1 ? "s" : ""} {tr("sur 7")}{#if w.outlook.coldest}{tr(", jusqu'à")} <b>{deg(w.outlook.coldest.tmin)}</b> ({day(w.outlook.coldest.date, w.daily.findIndex((d) => d.date === w!.outlook.coldest!.date)).toLowerCase()}){/if}.{/if}
        {#if w.outlook.snowCm} {tr("Neige attendue : environ {snowCm} cm.", { snowCm: w.outlook.snowCm })}{/if}
        {tr("Pense au hors-gel si la maison reste vide.")}
      </p>
    </section>
  {/if}

  <section>
    <h2 class="section-head">{tr("Heure par heure")} <small>{sel === 0 ? tr("les prochaines heures") : day(w.daily[sel]!.date, sel)}</small></h2>
    {#if !strip.length}
      <p class="muted">{tr("Pas de détail heure par heure pour ce jour.")}</p>
    {:else}
      <div class="hours panel">
        {#each strip as x (x.t)}
          {@const I = wxIcon(x.code, x.isDay)}
          <div class="hour">
            <span class="hh">{hh(x.t)}</span>
            <span class="hi-ico" style:color={thermal(x.temp)}><I size={24} /></span>
            <b class="num" style:color={thermal(x.temp)}>{deg(x.temp, 0)}</b>
            <span class="rain">{#if x.precipProb !== null && x.precipProb >= 10}<Droplet size={11} />{x.precipProb} %{/if}</span>
          </div>
        {/each}
      </div>
    {/if}
  </section>

  <section>
    <h2 class="section-head">{tr("{n} jours", { n: w.daily.length })} <small>{tr("touche un jour pour son détail")}</small></h2>
    <div class="days">
      {#each w.daily as d, i (d.date)}
        {@const I = wxIcon(d.code)}
        {@const left = ((d.tmin - span.lo) / (span.hi - span.lo || 1)) * 100}
        {@const width = ((d.tmax - d.tmin) / (span.hi - span.lo || 1)) * 100}
        <button class="tile" class:on={sel === i} onclick={() => (sel = i)} aria-pressed={sel === i}>
          <span class="dn">{dayName(d.date, i)}</span>
          <span style:color={thermal(d.tmax)}><I size={30} strokeWidth={1.7} /></span>
          <span class="mm"><b class="num" style:color={thermal(d.tmax)}>{deg(d.tmax, 0)}</b> <span class="num">{deg(d.tmin, 0)}</span></span>
          <span class="range"><span style:left="{left}%" style:width="{Math.max(width, 4)}%" style:background="linear-gradient(90deg, {thermal(d.tmin)}, {thermal(d.tmax)})"></span></span>
          <span class="rain">{#if d.precipProb !== null && d.precipProb >= 20}<Droplet size={11} />{d.precipProb} %{/if}</span>
        </button>
      {/each}
    </div>
  </section>

  <section class="panel pad">
    <h2 class="section-head">{tr("Prochaines 48 heures")} <small>{tr("barres bleues : risque de pluie")}</small></h2>
    <Chart height={240} label={tr("Température et pluie heure par heure")} option={hourlyOption} />
  </section>
  <p class="help src">{tr("Prévisions")} {w.model.includes("meteofrance") ? tr("Météo-France (AROME/ARPEGE)") : w.model} {tr("via Open-Meteo, mises à jour {fetchedAt}.", { fetchedAt: time(w.fetchedAt) })}</p>
{/if}

<style>
  .head {
    margin-bottom: 18px;
  }
  section {
    margin-top: 18px;
  }
  .outlook {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px 16px;
    border-radius: var(--r-m);
    background: var(--glacier-soft);
    color: var(--glacier);
  }
  .outlook p {
    margin: 0;
  }
  .outlook.warn {
    background: var(--alert-soft);
    color: var(--alert);
  }
  .hours {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(62px, 1fr);
    overflow-x: auto;
    padding: 12px 6px;
    scrollbar-width: thin;
  }
  .hour {
    display: grid;
    justify-items: center;
    gap: 5px;
    padding: 2px 4px;
    border-right: 1px solid var(--line);
  }
  .hour:last-child {
    border-right: 0;
  }
  .hh {
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--ink-2);
  }
  .hour b {
    font-size: 1.05rem;
  }
  .rain {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 15px;
    font-size: 0.74rem;
    color: var(--glacier);
  }
  .days {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 10px;
  }
  .tile {
    display: grid;
    justify-items: center;
    gap: 6px;
    padding: 12px 6px 10px;
    border-radius: var(--r-m);
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--ink);
    font: inherit;
    cursor: pointer;
    min-width: 0;
  }
  .tile.on {
    border-color: var(--accent, #ff6b2c);
    box-shadow: 0 0 0 1px var(--accent, #ff6b2c) inset;
  }
  .tile.on .dn {
    color: var(--accent, #ff6b2c);
  }
  .dn {
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--ink-2);
    text-transform: capitalize;
    white-space: nowrap;
  }
  .mm b {
    font-size: 1.1rem;
  }
  .mm span {
    color: var(--ink-2);
    font-weight: 700;
    font-size: 0.9rem;
  }
  .range {
    position: relative;
    width: 100%;
    height: 6px;
    border-radius: 6px;
    background: var(--bg-2);
  }
  .range span {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 6px;
  }
  .pad {
    padding: 18px;
  }
  .src {
    margin-top: 10px;
  }
  @media (max-width: 900px) {
    .days {
      grid-template-columns: repeat(4, 1fr);
    }
  }
</style>
