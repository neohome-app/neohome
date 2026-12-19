<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Activity } from "@lucide/svelte";
  import Chart from "./Chart.svelte";
  import { get } from "../lib/api";
  import { themeColors } from "../lib/charts";
  import { ago, time } from "../lib/format";
  import { app } from "../lib/state.svelte";

  /** Compteur Linky en direct, lu par le module TIC Zigbee (ZLinky). */
  const meter = $derived(app.devices.find((d) => /zlinky/i.test(d.model ?? "")) ?? null);
  const r = $derived((meter?.readings ?? {}) as Record<string, unknown>);
  const at = $derived((meter?.readingsAt ?? {}) as Record<string, number>);
  const n = (k: string) => (typeof r[k] === "number" ? (r[k] as number) : null);

  const va = $derived(n("apparentPowerVA"));
  const phases = $derived(
    [1, 2, 3].map((i) => ({ i, a: n(`currentA${i}`) })).some((p) => p.a !== null)
      ? [1, 2, 3].map((i) => ({ i, a: n(`currentA${i}`) }))
      : n("currentA") !== null
        ? [{ i: 1, a: n("currentA") }]
        : [],
  );
  const scale = $derived(Math.max(20, ...phases.map((p) => (p.a ?? 0) * 1.25)));
  const indexes = $derived(Object.entries(r).filter(([k, v]) => k.startsWith("index_") && typeof v === "number") as Array<[string, number]>);
  const total = $derived(n("energyKWh"));
  const lastAt = $derived(Math.max(0, ...Object.values(at)));

  const fmtVA = (v: number) => (v >= 1000 ? `${(v / 1000).toLocaleString(locale, { maximumFractionDigits: 2 })} kVA` : `${Math.round(v)} VA`);
  const kwh = (v: number) => `${Math.round(v).toLocaleString(locale)} kWh`;

  let range = $state<"6h" | "24h">("6h");
  let points = $state<Array<[number, number]>>([]);
  $effect(() => {
    void app.tick;
    const id = meter?.id;
    const rg = range;
    if (!id) return;
    get<{ points: Array<[number, number]> }>(`/api/devices/${id}/history?key=apparentPowerVA&range=${rg}`)
      .then((x) => (points = x.points))
      .catch(() => {});
  });

  const option = $derived.by(() => {
    if (points.length < 2) return null;
    const c = themeColors();
    const data = [...points, ...(va !== null ? [[Date.now(), va] as [number, number]] : [])];
    return {
      grid: { left: 8, right: 8, top: 12, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink }, valueFormatter: (v: number) => fmtVA(v) },
      xAxis: { type: "time", axisLabel: { color: c.ink3, formatter: (v: number) => time(v) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", axisLabel: { color: c.ink3, formatter: (v: number) => (v >= 1000 ? `${v / 1000} k` : `${v}`) }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      series: [{ name: tr("Puissance appelée"), type: "line", step: "end", data, showSymbol: false, lineStyle: { width: 1.5, color: "#F5B700" }, areaStyle: { color: "#F5B700", opacity: 0.15 } }],
    };
  });
</script>

{#if meter}
  <section class="panel pad live">
    <div class="section-head">
      <h2><Activity size={20} /> {tr("En direct")}</h2>
      <span class="faint">{lastAt ? tr("mis à jour {lastAt}", { lastAt: ago(lastAt) }) : tr("en attente du compteur")}</span>
    </div>

    <div class="grid">
      <div class="now">
        <span class="l">{tr("Puissance appelée")}</span>
        <span class="v num">{va !== null ? fmtVA(va) : "–"}</span>
        {#if typeof r.tariffPeriod === "string"}<span class="s">{r.tariffPeriod}</span>{/if}
      </div>

      {#if phases.length}
        <div class="phases" aria-label={tr("Intensité par phase")}>
          {#each phases as p (p.i)}
            <div class="ph">
              <span class="pl">{phases.length > 1 ? tr("Phase {i}", { i: p.i }) : tr("Intensité")}</span>
              <span class="bar"><i style:width="{p.a !== null ? Math.min(100, (p.a / scale) * 100) : 0}%"></i></span>
              <b class="num">{p.a !== null ? `${p.a} A` : "…"}</b>
            </div>
          {/each}
        </div>
      {/if}

      {#if total !== null || indexes.length}
        <div class="idx">
          <span class="l">{tr("Index")}</span>
          {#if indexes.length > 1}
            {#each indexes as [k, v] (k)}<span class="num">{kwh(v)} <small>{k.slice(6).toLowerCase()}</small></span>{/each}
          {:else if total !== null}
            <span class="num big">{kwh(total)}</span>
          {/if}
        </div>
      {/if}
    </div>

    <div class="chart-head">
      <span class="faint">{tr("Puissance appelée")}</span>
      <div class="seg" role="group" aria-label={tr("Période")}>
        <button class:on={range === "6h"} onclick={() => (range = "6h")}>6 h</button>
        <button class:on={range === "24h"} onclick={() => (range = "24h")}>24 h</button>
      </div>
    </div>
    {#if option}
      <Chart height={200} label={tr("Puissance électrique appelée en direct")} {option} />
    {:else}
      <p class="muted small">{tr("La courbe se remplit au fil des relevés du module (toutes les quelques secondes à minutes).")}</p>
    {/if}

    <p class="faint small foot">
      {tr("Module TIC Zigbee sur le Linky")}{r.ticMode ? tr(" · mode {ticMode}", { ticMode: r.ticMode }) : ""}{typeof r.linkquality === "number" ? tr(" · signal {linkquality}/255", { linkquality: r.linkquality }) : ""}.
      {#if r.ticMode === "historique"}{tr("Le mode standard du Linky (gratuit, à demander au fournisseur) ajoute la tension et la puissance phase par phase.")}{/if}
    </p>
  </section>
{/if}

<style>
  .live {
    margin-bottom: 16px;
  }
  .section-head h2 {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(160px, 1fr) minmax(220px, 1.4fr) minmax(140px, 1fr);
    gap: 18px;
    align-items: center;
    margin: 6px 0 14px;
  }
  .now,
  .idx {
    display: grid;
    gap: 2px;
  }
  .l {
    font-size: 13px;
    color: var(--ink-3);
  }
  .now .v {
    font: 700 34px var(--display);
    color: var(--ink);
    line-height: 1.1;
  }
  .s {
    font-size: 13px;
    color: var(--ink-2);
  }
  .idx .big {
    font: 700 20px var(--display);
  }
  .idx small {
    color: var(--ink-3);
  }
  .phases {
    display: grid;
    gap: 8px;
  }
  .ph {
    display: grid;
    grid-template-columns: 64px 1fr 52px;
    gap: 10px;
    align-items: center;
    font-size: 13px;
  }
  .pl {
    color: var(--ink-2);
  }
  .bar {
    height: 8px;
    border-radius: 99px;
    background: var(--bg-2);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    border-radius: 99px;
    background: #f5b700;
    transition: width 0.4s;
  }
  .ph b {
    text-align: right;
  }
  .chart-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }
  .seg {
    display: inline-flex;
    padding: 2px;
    gap: 2px;
    border-radius: 999px;
    background: var(--bg-2);
    border: 1px solid var(--line);
  }
  .seg button {
    border: 0;
    background: none;
    color: var(--ink-2);
    border-radius: 999px;
    padding: 4px 12px;
    font: 600 12px var(--body);
    cursor: pointer;
  }
  .seg button.on {
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-1);
  }
  .foot {
    margin: 10px 0 0;
  }
  @media (max-width: 720px) {
    .grid {
      grid-template-columns: 1fr;
      gap: 14px;
    }
  }
</style>
