<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Fuel, Gauge, Settings2, Trash2, Truck } from "@lucide/svelte";
  import Chart from "./Chart.svelte";
  import Sheet from "./Sheet.svelte";
  import { del, get, post, put } from "../lib/api";
  import { themeColors } from "../lib/charts";
  import { dateTime } from "../lib/format";
  import { app, isGuest, toast } from "../lib/state.svelte";
  import type { FuelReport } from "../lib/types";

  /** `compact` : sans la liste des relevés ni les réglages (page Électricité). */
  let { compact = false }: { compact?: boolean } = $props();

  let f = $state<FuelReport | null>(null);
  let error = $state<string | null>(null);
  let sheet = $state<"reading" | "refill" | null>(null);
  let sheetOpen = $state(false);
  let form = $state({ liters: "", when: "", note: "" });
  let busy = $state(false);
  let settingsOpen = $state(false);
  let sform = $state({ capacity: "", reserve: "100", alertDays: "15", rate: "", usgal: "" });

  const load = () =>
    get<FuelReport>("/api/fuel")
      .then((x) => ((f = x), (error = null)))
      .catch((e) => (error = (e as Error).message));
  $effect(() => {
    void app.tick;
    void load();
  });

  const L = (v: number) => `${Math.round(v).toLocaleString(locale)} L`;
  const n1 = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 1 });
  const n2 = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 2 });
  const day = (t: number) => new Date(t).toLocaleDateString(locale, { day: "numeric", month: "short" });
  /** Valeur pour <input type="datetime-local"> à l'heure locale. */
  const localInput = (t: number) => {
    const d = new Date(t - new Date(t).getTimezoneOffset() * 60e3);
    return d.toISOString().slice(0, 16);
  };
  const num = (s: string) => Number(String(s).replace(",", ".").replace(/\s/g, ""));

  function openSheet(kind: "reading" | "refill") {
    sheet = kind;
    form = { liters: "", when: localInput(Date.now()), note: "" };
    sheetOpen = true;
  }

  async function save(e: Event) {
    e.preventDefault();
    const liters = num(form.liters);
    if (!Number.isFinite(liters) || liters < 0) return toast(tr("Indique un nombre de litres"), "error");
    const at = form.when ? new Date(form.when).getTime() : Date.now();
    busy = true;
    try {
      f = await post<FuelReport>("/api/fuel/readings", { liters, at, kind: sheet ?? "reading", ...(form.note.trim() ? { note: form.note.trim() } : {}) });
      toast(sheet === "refill" ? tr("Livraison notée ✓") : tr("Relevé noté ✓"), "ok");
      sheetOpen = false;
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      busy = false;
    }
  }

  async function remove(id: string) {
    if (!confirm(tr("Supprimer ce relevé ?"))) return;
    try {
      f = await del<FuelReport>(`/api/fuel/readings/${id}`);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  function openSettings() {
    if (!f) return;
    const s = f.settings;
    sform = { capacity: s.capacity ? String(s.capacity) : "", reserve: String(s.reserve), alertDays: String(s.alertDays), rate: s.rateOverride ? String(s.rateOverride).replace(".", ",") : "", usgal: "" };
    settingsOpen = true;
  }

  async function saveSettings(e: Event) {
    e.preventDefault();
    const capacity = sform.capacity.trim() ? num(sform.capacity) : null;
    const rate = sform.rate.trim() ? num(sform.rate) : null;
    busy = true;
    try {
      f = await put<FuelReport>("/api/fuel/settings", { capacity, reserve: num(sform.reserve) || 0, alertDays: Math.round(num(sform.alertDays)) || 15, rateOverride: rate });
      toast(tr("Réglages enregistrés"), "ok");
      settingsOpen = false;
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      busy = false;
    }
  }

  /** Gicleur : débit en gallons américains par heure → litres par heure. */
  const fromNozzle = $derived(sform.usgal.trim() && num(sform.usgal) > 0 ? Math.round(num(sform.usgal) * 3.785 * 100) / 100 : null);

  const chartOption = $derived.by(() => {
    if (!f || (!f.series.estimate.length && !f.series.projection.length)) return {};
    const c = themeColors();
    const dots = f.readings.filter((r) => r.at >= (f!.series.estimate[0]?.[0] ?? 0)).map((r) => ({ value: [r.at, r.liters], itemStyle: { color: r.kind === "refill" ? c.moss : c.ink } }));
    return {
      grid: { left: 8, right: 12, top: 24, bottom: 8, containLabel: true },
      legend: { top: 0, left: 0, itemWidth: 14, itemHeight: 4, textStyle: { color: c.ink2 }, data: [tr("Estimé"), tr("Prévu"), tr("Relevés")] },
      tooltip: { trigger: "axis", backgroundColor: c.panel, borderColor: c.line, textStyle: { color: c.ink }, valueFormatter: (v: unknown) => (typeof v === "number" ? L(v) : "–") },
      xAxis: { type: "time", axisLabel: { color: c.ink3, hideOverlap: true, formatter: (v: number) => day(v) }, axisLine: { lineStyle: { color: c.line } } },
      yAxis: { type: "value", min: 0, max: f.settings.capacity ?? undefined, axisLabel: { color: c.ink3, formatter: (v: number) => `${v} L` }, splitLine: { lineStyle: { color: c.line, type: [3, 4] } } },
      series: [
        {
          name: tr("Estimé"),
          type: "line",
          data: f.series.estimate,
          showSymbol: false,
          lineStyle: { width: 3, color: c.ember },
          itemStyle: { color: c.ember },
          areaStyle: { color: "rgba(255,107,44,0.08)" },
          markLine: { silent: true, symbol: "none", lineStyle: { color: c.ink3, type: [4, 4] }, label: { color: c.ink3, formatter: tr("réserve {reserve} L", { reserve: f.settings.reserve }), position: "insideEndTop" }, data: [{ yAxis: f.settings.reserve }] },
        },
        { name: tr("Prévu"), type: "line", data: f.series.projection, showSymbol: false, lineStyle: { width: 2, type: [6, 5], color: c.ember }, itemStyle: { color: c.ember } },
        { name: tr("Relevés"), type: "line", data: dots, showSymbol: true, symbolSize: 9, lineStyle: { opacity: 0 }, itemStyle: { color: c.ink }, tooltip: { valueFormatter: (v: unknown) => (typeof v === "number" ? L(v) : "–") } },
      ],
    };
  });

  const STATUS: Record<FuelReport["status"], string> = { empty: "", "no-rate": "", ok: "ok", soon: "warn", reserve: "bad" };
</script>

<section class="panel pad fuel" class:soon={f?.status === "soon"} class:low={f?.status === "reserve"}>
  <div class="section-head">
    <h2><Fuel size={20} /> {tr("Réserve de fioul")}</h2>
    {#if f?.level && !isGuest()}
      <button class="btn ghost small" onclick={openSettings} aria-label={tr("Réglages de la cuve")}><Settings2 /></button>
    {/if}
  </div>

  {#if error}
    <p class="muted">{error}</p>
  {:else if !f}
    <p class="muted">{tr("Lecture…")}</p>
  {:else}
    {#if f.level}
      {@const lv = f.level}
      <div class="top">
        <div class="big">
          <span class="v num">≈ {L(lv.liters)}</span>
          {#if lv.pct !== null}<span class="pct num">{lv.pct} %</span>{/if}
        </div>
        <div class="facts">
          {#if f.perDay.d7 !== null}<span class="pill heat">≈ {tr("{n} L/jour", { n: n1(f.perDay.d7) })}</span>{/if}
          {#if f.status === "soon"}<span class="pill warn">{tr("Pense à commander")}</span>{:else if f.status === "reserve"}<span class="pill bad">{tr("Réserve atteinte")}</span>{/if}
        </div>
      </div>
      {#if f.settings.capacity}
        <div class="gauge" aria-hidden="true">
          <span class={STATUS[f.status]} style:width={`${Math.min(100, lv.pct ?? 0)}%`}></span>
          <i style:left={`${Math.min(100, (f.settings.reserve / f.settings.capacity) * 100)}%`}></i>
        </div>
      {/if}
      <p class="summary">{f.summary}</p>
      <p class="faint small">
        {#if f.rate.value !== null}
          {tr("Débit du brûleur :")} <b>{n2(f.rate.value)} L/h</b>
          {#if f.rate.source === "override"}{tr("(réglé à la main)")}{:else if f.rate.learned}{tr("(appris entre le {from} et le {to} : {liters} L en {hours} h de brûleur)", { from: day(f.rate.learned.from), to: day(f.rate.learned.to), liters: n1(f.rate.learned.liters), hours: n1(f.rate.learned.hours) })}{/if}
          ·
        {/if}
        {tr("Dernier relevé : {liters} le {at}", { liters: L(lv.anchor.liters), at: dateTime(lv.anchor.at) })}{lv.burnHoursSince > 0 ? tr(", {burnHoursSince} h de brûleur depuis", { burnHoursSince: n1(lv.burnHoursSince) }) : ""}.
        {#if f.perDay.d3 !== null && f.perDay.d7 !== null && f.perDay.d3 !== f.perDay.d7}{tr("3 derniers jours : {n} L/jour.", { n: n1(f.perDay.d3) })}{/if}
      </p>
      {#if f.stale}<p class="warn-line">{tr("Pas de relevé depuis plus de 30 jours : un coup d'œil à la jauge garde l'estimation juste.")}</p>{/if}
      {#if f.series.estimate.length > 1 || f.series.projection.length > 1}
        <Chart height={compact ? 190 : 230} label={tr("Niveau de fioul estimé, relevés et prévision")} option={chartOption} />
        {#if f.weather.note}<p class="faint small">{f.weather.note}</p>{/if}
      {/if}
    {:else}
      <p class="muted">{tr("{summary} NeoHome calcule ensuite ce qui reste à partir du temps de marche du brûleur, mesuré par la prise de la chaudière.", { summary: f.summary })}</p>
    {/if}

    {#if !isGuest()}
      <div class="actions">
        <button class="btn primary" onclick={() => openSheet("reading")}><Gauge /> {tr("Relever la jauge")}</button>
        <button class="btn" onclick={() => openSheet("refill")}><Truck /> {tr("Livraison de fioul")}</button>
      </div>
    {/if}

    {#if compact}
      {#if f.readings.length}<a class="faint small" href="#/energie">{tr("Relevés et réglages : page Chaudière →")}</a>{/if}
    {:else if f.readings.length}
      <details class="list-wrap">
        <summary>{tr("Relevés ({length})", { length: f.readings.length })}</summary>
        <div class="list">
          {#each f.readings as r (r.id)}
            <div class="row">
              <span class="pill {r.kind === 'refill' ? 'ok' : ''}">{r.kind === "refill" ? tr("Livraison") : tr("Jauge")}</span>
              <div class="grow">
                <div class="title num">{L(r.liters)}</div>
                <div class="sub">{dateTime(r.at)}{r.note ? ` · ${r.note}` : ""}</div>
              </div>
              {#if !isGuest()}<button class="btn ghost small" onclick={() => remove(r.id)} aria-label={tr("Supprimer ce relevé")}><Trash2 /></button>{/if}
            </div>
          {/each}
        </div>
      </details>
    {/if}
  {/if}
</section>

<Sheet bind:open={sheetOpen} title={sheet === "refill" ? tr("Livraison de fioul") : tr("Relever la jauge")}>
  <form class="form" onsubmit={save}>
    <label class="field">
      <span>{sheet === "refill" ? tr("Litres dans la cuve après la livraison") : tr("Litres lus sur la jauge")}</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input class="input big-input" inputmode="decimal" required placeholder={tr("ex. 850")} bind:value={form.liters} autofocus />
    </label>
    <label class="field"><span>{tr("Date et heure")}</span><input class="input" type="datetime-local" bind:value={form.when} /></label>
    <label class="field"><span>{tr("Note (facultatif)")}</span><input class="input" maxlength="200" placeholder={sheet === "refill" ? tr("ex. 1 000 L livrés") : ""} bind:value={form.note} /></label>
    <p class="help">{sheet === "refill" ? tr("Indique le niveau de la cuve une fois le plein fait (pas la quantité livrée).") : tr("Relève la jauge de préférence quand le brûleur est arrêté depuis un moment. Deux relevés espacés de quelques jours suffisent pour que NeoHome apprenne le débit du brûleur.")}</p>
    <div class="actions"><button class="btn primary" disabled={busy}>{tr("Enregistrer")}</button></div>
  </form>
</Sheet>

<Sheet bind:open={settingsOpen} title={tr("Réglages de la cuve")}>
  <form class="form" onsubmit={saveSettings}>
    <label class="field"><span>{tr("Contenance de la cuve (L, facultatif)")}</span><input class="input" inputmode="decimal" placeholder={tr("ex. 2000")} bind:value={sform.capacity} /></label>
    <label class="field"><span>{tr("Réserve à garder (L)")}</span><input class="input" inputmode="decimal" bind:value={sform.reserve} /><small class="help">{tr("Le fond de la cuve contient des dépôts : mieux vaut ne pas descendre en dessous.")}</small></label>
    <label class="field"><span>{tr("M'alerter quand la réserve est à moins de (jours)")}</span><input class="input" inputmode="numeric" bind:value={sform.alertDays} /></label>
    <label class="field"><span>{tr("Débit du brûleur à la main (L/h, facultatif)")}</span><input class="input" inputmode="decimal" placeholder={f?.rate.learned ? tr("appris : {v}", { v: n2(f.rate.learned.value) }) : tr("ex. 3,5")} bind:value={sform.rate} /><small class="help">{tr("Vide : NeoHome utilise le débit appris avec tes relevés.")}</small></label>
    <div class="nozzle">
      <label class="field"><span>{tr("Ou d'après le gicleur (USgal/h)")}</span><input class="input" inputmode="decimal" placeholder={tr("ex. 0,85")} bind:value={sform.usgal} /></label>
      {#if fromNozzle !== null}
        <button type="button" class="btn small" onclick={() => (sform.rate = String(fromNozzle).replace(".", ","))}>{tr("Utiliser {fromNozzle} L/h", { fromNozzle: n2(fromNozzle) })}</button>
      {/if}
      <small class="help">{tr("Le débit gravé sur le gicleur est donné à 7 bar : si la pompe est réglée plus haut, le débit réel est un peu plus fort.")}</small>
    </div>
    <div class="actions"><button class="btn primary" disabled={busy}>{tr("Enregistrer")}</button></div>
  </form>
</Sheet>

<style>
  .pad {
    padding: 18px;
    margin-bottom: 16px;
  }
  .fuel {
    display: grid;
    gap: 10px;
  }
  .fuel.soon {
    border-color: var(--amber);
  }
  .fuel.low {
    border-color: var(--alert);
    background: linear-gradient(0deg, var(--alert-soft), var(--panel));
  }
  .fuel :global(h2) {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .section-head {
    margin: 0;
    align-items: center;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 10px;
    flex-wrap: wrap;
  }
  .big {
    display: flex;
    align-items: baseline;
    gap: 12px;
  }
  .v {
    font-size: clamp(2rem, 6vw, 2.6rem);
    font-weight: 800;
  }
  .pct {
    font-size: 1.2rem;
    font-weight: 700;
    color: var(--ink-2);
  }
  .facts {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .gauge {
    position: relative;
    height: 10px;
    border-radius: 999px;
    background: var(--bg-2);
    overflow: hidden;
  }
  .gauge span {
    display: block;
    height: 100%;
    background: var(--moss);
    border-radius: 999px;
  }
  .gauge span.warn {
    background: var(--amber);
  }
  .gauge span.bad {
    background: var(--alert);
  }
  .gauge i {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--ink-3);
  }
  .summary {
    font-weight: 700;
    font-size: 1.05rem;
  }
  .small {
    font-size: 0.86rem;
  }
  .warn-line {
    color: var(--amber);
    font-weight: 700;
    font-size: 0.9rem;
  }
  .actions {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }
  .list-wrap summary {
    cursor: pointer;
    font-weight: 700;
    color: var(--ink-2);
    margin-bottom: 8px;
  }
  .form {
    display: grid;
    gap: 14px;
  }
  .big-input {
    font-size: 1.4rem;
    font-weight: 700;
  }
  .nozzle {
    display: grid;
    gap: 8px;
    padding: 12px;
    border-radius: var(--r-m);
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .nozzle .btn {
    justify-self: start;
  }
  @media (max-width: 640px) {
    .actions .btn {
      flex: 1;
    }
  }
</style>
