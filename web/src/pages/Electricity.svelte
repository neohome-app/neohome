<script lang="ts">
  import EnergyTabs from "../components/EnergyTabs.svelte";
  import { tr, locale } from "../lib/i18n";
  import { ExternalLink, RefreshCw, Zap } from "@lucide/svelte";
  import Chart from "../components/Chart.svelte";
  import EvCard from "../components/EvCard.svelte";
  import FuelCard from "../components/FuelCard.svelte";
  import LiveMeter from "../components/LiveMeter.svelte";
  import SolarBatteryCard from "../components/SolarBatteryCard.svelte";
  import TariffSim from "../components/TariffSim.svelte";
  import { del, get, post, put } from "../lib/api";
  import { themeColors } from "../lib/charts";
  import { ago, time } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";

  type Summary = {
    configured: boolean;
    prm: string | null;
    since: string | null;
    status: { lastAttempt: number | null; lastOk: number | null; lastError: string | null; lastDay: string | null; backfilled: boolean };
    lastDay: { day: string; kWh: number } | null;
    monthKWh: number;
    sameMonthLastYearKWh: number;
    yearKWh: number;
    daily: Array<[number, number]>;
    maxPower: Array<[number, number]>;
    curve: Array<[number, number]>;
    index: { value: Record<string, { wh: number; d: string }>; time: number } | null;
  };
  let s = $state<Summary | null>(null);
  let error = $state<string | null>(null);
  let form = $state({ prm: "", token: "" });
  let busy = $state(false);
  let editing = $state(false);

  const load = () => get<Summary>("/api/linky").then((x) => ((s = x), (error = null))).catch((e) => (error = (e as Error).message));
  $effect(() => {
    void app.tick;
    void load();
  });

  async function save(e: Event) {
    e.preventDefault();
    busy = true;
    try {
      const r = await put<{ days: number }>("/api/linky/config", form);
      toast(tr("Compteur relié ✓ {v} · récupération de l'historique en cours", { v: r.days ? tr("({days} jours reçus pour le test)", { days: r.days }) : "" }), "ok", 7000);
      form = { prm: "", token: "" };
      editing = false;
      setTimeout(load, 8000);
      await load();
    } catch (err) {
      toast((err as Error).message, "error", 8000);
    } finally {
      busy = false;
    }
  }
  async function refresh() {
    busy = true;
    try {
      s = await post<Summary>("/api/linky/refresh");
      toast(tr("Relevé Enedis à jour"), "ok");
    } catch (err) {
      toast((err as Error).message, "error", 8000);
    } finally {
      busy = false;
    }
  }
  async function forget() {
    if (!confirm(tr("Délier ce compteur de NeoHome ? L'historique déjà récupéré est conservé."))) return;
    await del("/api/linky/config");
    await load();
  }

  const kwh = (v: number, d = 1) => `${v.toLocaleString(locale, { maximumFractionDigits: d })} kWh`;
  const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });

  const dailyOption = $derived.by(() => {
    if (!s?.daily.length) return {};
    const c = themeColors();
    return {
      grid: { left: 8, right: 8, top: 16, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink }, valueFormatter: (v: unknown) => kwh(Number(v)) },
      xAxis: { type: "time", axisLabel: { color: c.ink3, hideOverlap: true, formatter: (v: number) => new Date(v).toLocaleDateString(locale, { day: "numeric", month: "short" }) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", axisLabel: { color: c.ink3, formatter: "{value} kWh" }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      series: [{ name: tr("Consommation"), type: "bar", data: s.daily, barMaxWidth: 14, itemStyle: { color: "#F5B700", borderRadius: [4, 4, 0, 0] } }],
    };
  });

  const curveOption = $derived.by(() => {
    if (!s?.curve.length) return {};
    const c = themeColors();
    return {
      grid: { left: 8, right: 12, top: 16, bottom: 46, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink }, valueFormatter: (v: unknown) => `${Math.round(Number(v))} W` },
      xAxis: { type: "time", axisLabel: { color: c.ink3, hideOverlap: true, formatter: (v: number) => new Date(v).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", axisLabel: { color: c.ink3, formatter: (v: number) => `${v.toLocaleString(locale)} W` }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      dataZoom: [{ type: "inside" }, { type: "slider", height: 18, bottom: 6, borderColor: c.line, showDetail: false }],
      series: [{ name: tr("Puissance moyenne (30 min)"), type: "line", step: "end", data: s.curve, showSymbol: false, lineStyle: { width: 1.5, color: "#F5B700" }, areaStyle: { color: "#F5B700", opacity: 0.15 } }],
    };
  });
  const maxYesterday = $derived(s?.maxPower.at(-1)?.[1] ?? null);
  const trend = $derived(s && s.sameMonthLastYearKWh > 0 ? Math.round(((s.monthKWh - s.sameMonthLastYearKWh) / s.sameMonthLastYearKWh) * 100) : null);
</script>

<header class="head">
  <EnergyTabs />
  <p class="muted">{tr("La consommation de ton compteur Linky : en direct par le module TIC, et jour par jour chez Enedis.")}</p>
</header>

<LiveMeter />

{#if error}
  <p class="muted">{error}</p>
{:else if !s}
  <p class="muted">{tr("Lecture…")}</p>
{:else if !s.configured || editing}
  <section class="panel pad setup">
    <h2><Zap size={20} /> {tr("Relier ton compteur Linky")}</h2>
    <ol>
      <li>
        {tr("Ouvre")} <a href="https://conso.boris.sh" target="_blank" rel="noopener">conso.boris.sh <ExternalLink size={14} /></a> {tr("et clique sur le bouton d'autorisation. Connecte-toi à ton espace Enedis et accepte le partage de tes données.")}
      </li>
      <li>{tr("À la fin, le site te donne un")} <b>{tr("jeton")}</b> {tr(": copie-le en entier.")}</li>
      <li>{tr("Ton numéro de compteur (")}<b>PRM</b> {tr("ou PDL, 14 chiffres) est sur ta facture d'électricité, ou sur l'écran du Linky (touche +).")}</li>
    </ol>
    <form onsubmit={save}>
      <label class="field"><span>{tr("Numéro de compteur (PRM, 14 chiffres)")}</span><input class="input" inputmode="numeric" autocomplete="off" bind:value={form.prm} placeholder="12345678901234" required /></label>
      <label class="field"><span>{tr("Jeton Conso API")}</span><textarea class="input" rows="3" autocomplete="off" spellcheck="false" bind:value={form.token} placeholder="xxx.yyy.zzz" required></textarea></label>
      <div class="btns">
        <button class="btn primary" type="submit" disabled={busy}>{busy ? tr("Vérification…") : tr("Relier le compteur")}</button>
        {#if s.configured}<button class="btn ghost" type="button" onclick={() => (editing = false)}>{tr("Annuler")}</button>{/if}
      </div>
    </form>
    <p class="faint small">{tr("NeoHome vérifie le jeton auprès d'Enedis avant de l'enregistrer. Il reste sur ton Pi et ne s'affiche plus ensuite. Tu peux le révoquer à tout moment depuis ton espace Enedis (« partage de mes données »).")}</p>
  </section>
{:else}
  <section class="stats">
    <div class="stat main">
      <span class="l">{s.lastDay ? dayLabel(s.lastDay.day) : tr("Veille")}</span>
      <span class="v num">{s.lastDay ? kwh(s.lastDay.kWh) : "–"}</span>
      {#if maxYesterday !== null}<span class="s">{tr("pic à")} {(maxYesterday / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })} kVA</span>{/if}
    </div>
    <div class="stat">
      <span class="l">{tr("Ce mois-ci")}</span>
      <span class="v num">{kwh(s.monthKWh, 0)}</span>
      {#if trend !== null}<span class="s" class:up={trend > 0} class:down={trend < 0}>{trend > 0 ? "+" : ""}{tr("{trend} % sur un an", { trend })}</span>{/if}
    </div>
    <div class="stat">
      <span class="l">{tr("Depuis janvier")}</span>
      <span class="v num">{kwh(s.yearKWh, 0)}</span>
    </div>
    {#if s.index}
      {@const idx = Object.entries(s.index.value).filter(([k]) => k !== "Total")}
      {@const supplier = idx.filter(([k]) => !/saison/i.test(k))}
      {@const grid = idx.filter(([k]) => /saison/i.test(k))}
      <div class="stat">
        <span class="l">{tr("Index compteur")}</span>
        {#each supplier as [k, v] (k)}<span class="v num">{Math.round(v.wh / 1000).toLocaleString(locale)} <small>kWh {supplier.length > 1 ? k.toLowerCase() : ""}</small></span>{/each}
        {#if supplier.length === 1 && /base/i.test(supplier[0]![0])}<span class="s">{tr("contrat Base (prix unique)")}</span>{/if}
      </div>
      {#if grid.length}
        <details class="stat grid-idx">
          <summary><span class="l">{tr("Répartition Enedis")}</span><span class="s">{tr("heures pleines / creuses, été / hiver")}</span></summary>
          {#each grid as [k, v] (k)}<div class="gi"><span>{k.replace("Hiver / Saison Haute", tr("hiver")).replace("Saison Basse", tr("été"))}</span><b class="num">{Math.round(v.wh / 1000).toLocaleString(locale)} kWh</b></div>{/each}
        </details>
      {/if}
    {/if}
  </section>

  <section class="panel pad">
    <div class="section-head"><h2>{tr("Jour par jour")}</h2><span class="faint">{tr("2 derniers mois")}</span></div>
    {#if s.daily.length}<Chart height={240} label={tr("Consommation électrique par jour")} option={dailyOption} />{:else}<p class="muted">{tr("L'historique arrive : Enedis met parfois quelques minutes à répondre la première fois.")}</p>{/if}
  </section>

  <section class="panel pad">
    <div class="section-head"><h2>{tr("Courbe de charge")}</h2><span class="faint">{tr("puissance moyenne par demi-heure, 7 derniers jours")}</span></div>
    {#if s.curve.length}<Chart height={260} label={tr("Puissance électrique par demi-heure")} option={curveOption} />{:else}<p class="muted">{tr("Pas encore de courbe. Si elle reste vide, active l'enregistrement de la courbe de charge sur ton espace Enedis.")}</p>{/if}
  </section>

  <TariffSim />

  <footer class="foot">
    <p class="faint">
      {tr("Compteur {prm}", { prm: s.prm })}{s.since ? tr(" · historique depuis le {v}", { v: new Date(`${s.since}T12:00:00`).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) }) : ""} {tr("· données de la veille, publiées par Enedis vers 8 h ·")}
      {#if s.status.lastError}<span class="err">{tr("dernière relève en échec : {lastError}", { lastError: s.status.lastError })}</span>{:else if s.status.lastOk}{tr("relevé {lastOk}", { lastOk: ago(s.status.lastOk) })}{/if}
    </p>
    <div class="btns">
      <button class="btn small" disabled={busy} onclick={refresh}><RefreshCw size={16} /> {tr("Relire")}</button>
      <button class="btn small ghost" onclick={() => (editing = true)}>{tr("Changer de jeton")}</button>
      <button class="btn small ghost" onclick={forget}>{tr("Délier")}</button>
    </div>
  </footer>
{/if}

<FuelCard compact />
<EvCard />
<SolarBatteryCard />

<style>
  .head {
    margin-bottom: 18px;
    display: grid;
    gap: 6px;
  }
  .pad {
    padding: 18px;
    margin-bottom: 16px;
  }
  .setup {
    max-width: 680px;
    display: grid;
    gap: 14px;
  }
  .setup h2 {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .setup ol {
    display: grid;
    gap: 8px;
    padding-left: 20px;
    line-height: 1.5;
  }
  .setup a {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    color: var(--ember);
    font-weight: 700;
  }
  form {
    display: grid;
    gap: 12px;
  }
  textarea.input {
    font-family: ui-monospace, monospace;
    font-size: 0.85rem;
    resize: vertical;
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .small {
    font-size: 0.85rem;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 12px;
    margin-bottom: 16px;
  }
  .stat {
    display: grid;
    gap: 4px;
    align-content: start;
    padding: 16px 18px;
    border-radius: var(--r-l);
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .stat.main {
    border-color: #f5b700;
    background: linear-gradient(160deg, rgb(245 183 0 / 14%), var(--panel));
  }
  .l {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .v {
    font-size: 1.7rem;
    font-weight: 800;
  }
  .v small {
    font-size: 0.55em;
    color: var(--ink-2);
  }
  .s {
    font-size: 0.86rem;
    color: var(--ink-2);
  }
  .s.up {
    color: var(--alert);
  }
  .s.down {
    color: var(--moss);
  }
  .grid-idx summary {
    display: grid;
    gap: 4px;
    cursor: pointer;
    list-style: none;
  }
  .gi {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.86rem;
    padding-top: 6px;
  }
  .foot {
    display: grid;
    gap: 10px;
  }
  .err {
    color: var(--alert);
    font-weight: 700;
  }
</style>
