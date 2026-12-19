<script lang="ts">
  import EnergyTabs from "../components/EnergyTabs.svelte";
  import { tr, locale } from "../lib/i18n";
  import { BellRing, Plug, PlugZap } from "@lucide/svelte";
  import Burner from "../components/Burner.svelte";
  import BurnerLawCard, { type Aquastat, type Law } from "../components/BurnerLawCard.svelte";
  import Chart from "../components/Chart.svelte";
  import FuelCard from "../components/FuelCard.svelte";
  import ReliefCard from "../components/ReliefCard.svelte";
  import Segmented from "../components/Segmented.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { get, put } from "../lib/api";
  import { themeColors } from "../lib/charts";
  import { ago, minutes, time } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";
  import type { BoilerSummary } from "../lib/types";

  type Seg = { phase: "off" | "standby" | "ignition" | "burn"; start: number; end: number };
  type Alert = { enabled: boolean; hours: number; onlyWhenDemand: boolean; noPower: boolean };
  type Report = Omit<BoilerSummary, "lastHour"> & {
    lastHour: BoilerSummary["lastHour"] & { segments: Seg[] };
    thresholds: { offMax: number; burnMin: number; ignitionMin: number; levels: { standby: number; burn: number; ignition: number }; calibrated: boolean };
    timeline: Seg[];
    daily: Array<{ day: string; cycles: number; burnHours: number }>;
    power: Array<[number, number]>;
    powerHour: Array<[number, number]>;
    powerHourStart: [number, number] | null;
    demand: boolean;
    lastBurnAt: number | null;
    alert: Alert;
    aquastat: Aquastat;
    law: Law | null;
  };
  let r = $state<Report | null>(null);
  let reload = $state(0);
  let error = $state<string | null>(null);
  let alert = $state<Alert | null>(null);
  let custom = $state(false);
  let saving = $state(false);

  $effect(() => {
    void app.tick;
    void reload;
    get<Report>("/api/boiler")
      .then((x) => {
        r = x;
        error = null;
        if (!alert) {
          alert = { ...x.alert };
          custom = ![1, 2, 3, 6].includes(x.alert.hours);
        }
      })
      .catch((e) => (error = (e as Error).message));
  });

  async function saveAlert(next: Alert) {
    alert = next;
    saving = true;
    try {
      await put("/api/boiler/alert", next);
      toast(next.enabled ? tr("Alerte réglée : brûleur arrêté plus de {v} h", { v: next.hours.toLocaleString(locale) }) : tr("Alerte brûleur désactivée"), "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      saving = false;
    }
  }

  const PHASE: Record<Seg["phase"], { label: string; color: string }> = {
    off: { label: tr("Sans courant"), color: "var(--line-2)" },
    standby: { label: tr("Brûleur inactif"), color: "var(--glacier)" },
    ignition: { label: tr("Allumage"), color: "#FFB020" },
    burn: { label: tr("Brûleur actif"), color: "var(--ember)" },
  };
  const HEALTH: Record<string, [string, string]> = {
    ok: ["ok", tr("Normal")],
    "short-cycling": ["warn", tr("Cycles courts")],
    "no-heat": ["bad", tr("Ne démarre plus")],
    "ignition-failures": ["bad", tr("Allumages ratés")],
    off: ["bad", tr("Sans courant")],
    unknown: ["", tr("Pas de mesure")],
  };
  const W = (v: number | null | undefined) => (typeof v === "number" ? Math.round(v) : "–");
  const now = $derived(Date.now() + app.tick * 0);

  /** La dernière heure : la puissance, les plages brûleur actif, un trait par allumage. */
  const hourOption = $derived.by(() => {
    if (!r) return {};
    const c = themeColors();
    const from = now - 3600e3;
    const pts = [...(r.powerHourStart ? [[from, r.powerHourStart[1]] as [number, number]] : []), ...r.powerHour];
    if (pts.length && r.watts !== null) pts.push([now, r.watts]);
    const burns = r.lastHour.segments.filter((s) => s.phase === "burn" || s.phase === "ignition");
    return {
      grid: { left: 8, right: 16, top: 26, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink }, valueFormatter: (v: unknown) => `${Math.round(Number(v))} W` },
      xAxis: { type: "time", min: from, max: now, splitNumber: innerWidth < 640 ? 4 : 10, axisLabel: { color: c.ink3, hideOverlap: true, formatter: (v: number) => time(v) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", axisLabel: { color: c.ink3, formatter: "{value} W" }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      series: [
        {
          name: tr("Puissance"),
          type: "line",
          step: "end",
          data: pts,
          showSymbol: false,
          lineStyle: { width: 2, color: c.ink2 },
          markArea: { silent: true, itemStyle: { color: "rgba(255,106,61,0.22)" }, data: burns.map((s) => [{ xAxis: Math.max(s.start, from) }, { xAxis: s.end }]) },
          markLine: {
            silent: true,
            symbol: "none",
            label: { show: false },
            lineStyle: { color: c.ember, width: 2, type: "solid" },
            data: r.lastHour.starts.map((s) => ({ xAxis: s })),
          },
        },
      ],
    };
  });

  /** Consommation au repos / en chauffe : deux barres, et le niveau actuel. */
  const consOption = $derived.by(() => {
    if (!r) return {};
    const c = themeColors();
    const idle = r.consumption.idleW ?? r.thresholds.levels.standby;
    const active = r.consumption.activeW ?? r.thresholds.levels.burn;
    return {
      grid: { left: 8, right: 70, top: 10, bottom: 8, containLabel: true },
      xAxis: { type: "category", data: [tr("Brûleur inactif"), tr("Brûleur actif")], axisLabel: { color: c.ink2, fontWeight: 700, interval: 0 }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", axisLabel: { color: c.ink3, formatter: "{value} W" }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      series: [
        {
          type: "bar",
          barMaxWidth: 70,
          data: [
            { value: Math.round(idle), itemStyle: { color: c.glacier, borderRadius: [8, 8, 0, 0] } },
            { value: Math.round(active), itemStyle: { color: c.ember, borderRadius: [8, 8, 0, 0] } },
          ],
          label: { show: true, position: "top", color: c.ink, fontWeight: 700, formatter: "{c} W" },
          markLine:
            r.watts === null
              ? undefined
              : { silent: true, symbol: "none", lineStyle: { color: c.ink, type: [5, 4], width: 1.5 }, label: { color: c.ink, formatter: tr("maintenant\n{watts} W", { watts: Math.round(r.watts) }), position: "end" }, data: [{ yAxis: Math.round(r.watts) }] },
        },
      ],
    };
  });

  const powerOption = $derived.by(() => {
    if (!r) return {};
    const c = themeColors();
    const t = r.thresholds;
    return {
      grid: { left: 8, right: 16, top: 20, bottom: 46, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink }, valueFormatter: (v: unknown) => `${Math.round(Number(v))} W` },
      xAxis: { type: "time", axisLabel: { color: c.ink3, formatter: (v: number) => time(v) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", axisLabel: { color: c.ink3, formatter: "{value} W" }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      dataZoom: [{ type: "inside" }, { type: "slider", height: 18, bottom: 6, borderColor: c.line, showDetail: false }],
      visualMap: { show: false, dimension: 1, pieces: [{ lt: t.offMax, color: c.ink3 }, { gte: t.offMax, lt: t.burnMin, color: c.glacier }, { gte: t.burnMin, lt: t.ignitionMin, color: c.ember }, { gte: t.ignitionMin, color: "#FFB020" }] },
      series: [
        {
          type: "line",
          step: "end",
          data: r.power,
          showSymbol: false,
          lineStyle: { width: 2 },
          markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: c.ink3, type: [4, 4] }, data: [{ name: tr("seuil brûleur actif"), yAxis: t.burnMin }] },
        },
      ],
    };
  });

  const dailyOption = $derived.by(() => {
    if (!r) return {};
    const c = themeColors();
    const labels = r.daily.map((d) => new Date(d.day + "T12:00").toLocaleDateString(locale, { weekday: "short", day: "numeric" }));
    return {
      grid: { left: 8, right: 8, top: 30, bottom: 8, containLabel: true },
      legend: { top: 0, left: 0, textStyle: { color: c.ink2 }, itemWidth: 12, itemHeight: 8 },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink } },
      xAxis: { type: "category", data: labels, axisLabel: { color: c.ink3 }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: [
        { type: "value", axisLabel: { color: c.ink3 }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
        { type: "value", axisLabel: { color: c.ink3, formatter: "{value} h" }, splitLine: { show: false } },
      ],
      series: [
        { name: tr("Allumages"), type: "bar", data: r.daily.map((d) => d.cycles), itemStyle: { color: c.glacier, borderRadius: [6, 6, 0, 0] }, barMaxWidth: 22 },
        { name: tr("Heures brûleur actif"), type: "line", yAxisIndex: 1, data: r.daily.map((d) => d.burnHours), itemStyle: { color: c.ember }, lineStyle: { width: 3 }, smooth: 0.3 },
      ],
    };
  });
</script>

<header class="head">
  <EnergyTabs />
</header>

{#if error}
  <p class="muted">{error}</p>
{:else if !r}
  <p class="muted">{tr("Lecture…")}</p>
{:else}
  {@const [hc, hl] = HEALTH[r.health] ?? ["", r.health]}
  {@const n = r.lastHour.starts.length}

  <!-- 1. Les trois réponses simples -->
  <section class="states">
    <div class="st" class:ok={r.powered} class:bad={!r.powered}>
      <span class="k">{tr("Courant sur la prise")}</span>
      <span class="v">{#if r.powered}<PlugZap size={26} /> {tr("Oui")}{:else}<Plug size={26} /> {tr("Non")}{/if}</span>
      <span class="s">{r.plugOn === false ? tr("La prise est coupée") : r.powered ? tr("La chaudière est alimentée") : tr("Aucune consommation")}</span>
    </div>
    <div class="st burner" class:on={r.burnerOn}>
      <span class="k">{tr("Brûleur")}</span>
      <span class="v"><Burner on={r.burnerOn} size={24} /> {r.burnerOn ? tr("ACTIF") : tr("INACTIF")}</span>
      <span class="s">{r.since ? tr("depuis {since}", { since: ago(r.since).replace(/^il y a /, "") }) : ""}</span>
    </div>
    <div class="st">
      <span class="k">{tr("Consommation")}</span>
      <span class="v num">{W(r.watts)} <small>W</small></span>
      <span class="s">{r.burnerOn ? tr("brûleur en marche") : r.powered ? tr("au repos") : ""}</span>
    </div>
  </section>

  <section class="verdict panel" class:alert={hc === "bad"}>
    <div class="line"><h2>{r.verdict}</h2><span class="pill {hc}">{hl}</span></div>
    <p class="muted">{r.detail}{r.demand ? tr(" La maison demande de la chaleur en ce moment.") : ""}</p>
  </section>

  <FuelCard />

  <!-- 2. La dernière heure -->
  <section class="panel pad">
    <div class="section-head">
      <h2>{tr("La dernière heure")}</h2>
      <span class="count"><b class="num">{n}</b> {tr("allumage")}{n > 1 ? "s" : ""} {tr("· {burnMinutes} de flamme", { burnMinutes: minutes(r.lastHour.burnMinutes) })}</span>
    </div>
    {#if r.powerHour.length || r.powerHourStart}
      <Chart height={220} label={tr("Puissance et allumages du brûleur sur la dernière heure")} option={hourOption} />
      <div class="legend">
        <span><i class="area"></i>{tr("Brûleur actif")}</span>
        <span><i class="tick"></i>{tr("Allumage")}</span>
        <span><i class="ln"></i>{tr("Puissance (W)")}</span>
      </div>
    {:else}
      <p class="muted">{tr("Pas de mesure sur la dernière heure.")}</p>
    {/if}
  </section>

  <div class="two">
    <!-- 3. Repos / chauffe -->
    <section class="panel pad">
      <h2 class="section-head">{tr("Repos ou chauffe ?")}</h2>
      <Chart height={220} label={tr("Consommation moyenne brûleur inactif et actif, et consommation actuelle")} option={consOption} />
      <p class="faint small">{tr("Moyennes mesurées sur 24 h. Au-dessus de {burnMin} W, NeoHome considère le brûleur actif.", { burnMin: r.thresholds.burnMin })}</p>
    </section>

    <!-- 4. L'alerte -->
    {#if alert}
      {@const a = alert}
      <section class="panel pad alert-form">
        <div class="section-head"><h2><BellRing size={18} /> {tr("M'alerter")}</h2><Toggle label={tr("Activer l'alerte brûleur")} checked={a.enabled} disabled={saving} onchange={(v) => saveAlert({ ...a, enabled: v })} /></div>
        <p>{tr("Si le brûleur n'a pas démarré depuis plus de")}</p>
        <Segmented
          label={tr("Durée")}
          value={custom ? "x" : String(a.hours)}
          options={[{ value: "1", label: "1 h" }, { value: "2", label: "2 h" }, { value: "3", label: "3 h" }, { value: "6", label: "6 h" }, { value: "x", label: tr("Autre") }]}
          onchange={(v) => (v === "x" ? (custom = true) : ((custom = false), saveAlert({ ...a, hours: Number(v), enabled: true })))}
        />
        {#if custom}
          <label class="field inline"><input class="input" type="number" min="0.25" max="72" step="0.25" value={a.hours} onchange={(e) => saveAlert({ ...a, hours: Math.max(0.25, Math.min(72, Number((e.currentTarget as HTMLInputElement).value) || 2)), enabled: true })} /> <span>{tr("heures")}</span></label>
        {/if}
        <label class="check"><input type="checkbox" checked={a.onlyWhenDemand} onchange={(e) => saveAlert({ ...a, onlyWhenDemand: (e.currentTarget as HTMLInputElement).checked })} /> {tr("Seulement quand une pièce demande de la chaleur")}</label>
        <label class="check"><input type="checkbox" checked={a.noPower} onchange={(e) => saveAlert({ ...a, noPower: (e.currentTarget as HTMLInputElement).checked })} /> {tr("M'alerter aussi si la chaudière n'a plus de courant")}</label>
        <p class="faint small">{tr("L'alerte arrive dans NeoHome (Alertes) et sur ton workflow Telegram s'il est réglé dans Réglages.")}</p>
      </section>
    {/if}
  </div>

  <!-- 4 bis. Loi du brûleur selon la température dehors -->
  <BurnerLawCard law={r.law} aquastat={r.aquastat} onchange={() => reload++} />

  <!-- 4 ter. Radiateur de décharge -->
  <ReliefCard />

  <!-- 5. Historique -->
  <h2 class="hist-title">{tr("Historique")}</h2>
  <section class="stats">
    <div class="stat"><span class="v2 num">{r.today.cycles}</span><span class="l">{tr("allumages aujourd'hui")}</span></div>
    <div class="stat"><span class="v2 num">{minutes(r.today.burnMinutes)}</span><span class="l">{tr("brûleur actif aujourd'hui")}</span></div>
    <div class="stat"><span class="v2 num">{r.today.avgCycleMinutes ? `${r.today.avgCycleMinutes.toLocaleString(locale)} min` : "–"}</span><span class="l">{tr("par allumage en moyenne")}</span></div>
    <div class="stat"><span class="v2 num">{r.lastStartAt ? ago(r.lastStartAt) : "–"}</span><span class="l">{tr("dernier allumage")}</span></div>
  </section>

  <section class="panel pad">
    <div class="section-head"><h2>{tr("Les dernières 24 heures")}</h2></div>
    <div class="strip" role="img" aria-label={tr("Frise des états du brûleur sur 24 heures")}>
      {#each r.timeline as s (s.start)}
        <span style:flex-grow={s.end - s.start} style:background={PHASE[s.phase].color} title="{PHASE[s.phase].label} · {time(s.start)} → {time(s.end)}"></span>
      {/each}
    </div>
    <div class="legend">
      {#each Object.entries(PHASE) as [k, p] (k)}<span><i style:background={p.color}></i>{p.label}</span>{/each}
      <span class="faint">{tr("{now} → maintenant", { now: time(now - 864e5) })}</span>
    </div>
    {#if r.power.length}
      <Chart height={240} label={tr("Puissance de la prise chaudière sur 24 heures")} option={powerOption} />
    {/if}
  </section>

  {#if r.daily.length > 1}
    <section class="panel pad">
      <h2 class="section-head">{tr("Jour par jour")}</h2>
      <Chart height={240} label={tr("Allumages et heures de brûleur actif par jour")} option={dailyOption} />
    </section>
  {/if}

  <details class="how">
    <summary>{tr("Comment NeoHome le sait")}</summary>
    <p class="muted">
      {tr("La prise mesure la puissance. NeoHome y a appris trois niveaux propres à ta chaudière : repos autour de")} <b>{r.thresholds.levels.standby} W</b>{tr(", brûleur actif autour de")}
      <b>{r.thresholds.levels.burn} W</b>{tr(", allumage jusqu'à")} <b>{r.thresholds.levels.ignition} W</b>.
      {r.thresholds.calibrated ? tr("Ces seuils sont recalculés chaque jour sur la dernière semaine.") : tr("Pas encore assez de mesures : valeurs par défaut.")}
    </p>
  </details>
{/if}

<style>
  .head {
    margin-bottom: 18px;
    display: grid;
    gap: 6px;
  }
  .states {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 12px;
  }
  .st {
    display: grid;
    gap: 6px;
    padding: 16px 18px;
    border-radius: var(--r-l);
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .k {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .v {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: clamp(1.4rem, 3.4vw, 2rem);
    font-weight: 800;
  }
  .v small {
    font-size: 0.55em;
    color: var(--ink-2);
  }
  .s {
    font-size: 0.86rem;
    color: var(--ink-2);
    min-height: 1.2em;
  }
  .st.ok .v {
    color: var(--moss);
  }
  .st.bad {
    border-color: var(--alert);
    background: var(--alert-soft);
  }
  .st.bad .v {
    color: var(--alert);
  }
  .st.burner.on {
    border-color: var(--ember);
    background: linear-gradient(160deg, var(--ember-soft), var(--panel));
  }
  .st.burner.on .v {
    color: var(--ember);
  }
  .verdict {
    padding: 16px 20px;
    margin-bottom: 16px;
    display: grid;
    gap: 4px;
  }
  .verdict.alert {
    border-color: var(--alert);
    background: linear-gradient(0deg, var(--alert-soft), var(--panel));
  }
  .verdict h2 {
    font-size: 1.15rem;
  }
  .line {
    display: flex;
    gap: 10px;
    align-items: center;
    flex-wrap: wrap;
  }
  .count {
    color: var(--ink-2);
  }
  .count b {
    font-size: 1.3rem;
    color: var(--ember);
  }
  .two {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 16px;
  }
  .alert-form {
    display: grid;
    gap: 12px;
    align-content: start;
  }
  .alert-form h2 {
    display: inline-flex;
    gap: 8px;
    align-items: center;
  }
  .check {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    cursor: pointer;
  }
  .check input {
    width: 18px;
    height: 18px;
    margin-top: 2px;
    accent-color: var(--ember);
  }
  .inline {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .inline .input {
    width: 110px;
  }
  .small {
    font-size: 0.85rem;
  }
  .hist-title {
    margin: 10px 0 12px;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 1px;
    background: var(--line);
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    overflow: hidden;
    margin-bottom: 16px;
  }
  .stat {
    background: var(--panel);
    padding: 14px 16px;
    display: grid;
    gap: 2px;
  }
  .v2 {
    font-size: 1.4rem;
    font-weight: 700;
  }
  .l {
    font-size: 0.85rem;
    color: var(--ink-2);
  }
  .pad {
    padding: 18px;
    margin-bottom: 16px;
  }
  .strip {
    display: flex;
    height: 28px;
    border-radius: 8px;
    overflow: hidden;
    background: var(--bg-2);
  }
  .strip span {
    min-width: 1px;
  }
  .legend {
    display: flex;
    gap: 16px;
    flex-wrap: wrap;
    font-size: 0.85rem;
    margin: 8px 0 14px;
    color: var(--ink-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .legend i {
    width: 12px;
    height: 12px;
    border-radius: 4px;
  }
  .legend i.area {
    background: rgba(255, 106, 61, 0.3);
  }
  .legend i.tick {
    width: 3px;
    background: var(--ember);
  }
  .legend i.ln {
    height: 2px;
    background: var(--ink-2);
  }
  .how {
    max-width: 75ch;
    margin-top: 8px;
  }
  .how summary {
    cursor: pointer;
    font-weight: 700;
    color: var(--ink-2);
    margin-bottom: 8px;
  }
  @media (max-width: 640px) {
    .states {
      grid-template-columns: 1fr 1fr;
    }
    .states .st:last-child {
      grid-column: 1 / -1;
    }
  }
</style>
