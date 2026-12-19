<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Car, Pause, Play, PlugZap, Sun } from "@lucide/svelte";
  import Chart from "./Chart.svelte";
  import { get, post } from "../lib/api";
  import { themeColors } from "../lib/charts";
  import { ago, dateTime, minutes } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";

  type Charger = {
    id: string;
    connected: boolean;
    lastSeen: number | null;
    info: { vendor: string; model: string; firmware?: string } | null;
    status: string | null;
    statusText: string | null;
    errorCode: string | null;
    plugged: boolean;
    powerW: number | null;
    energyKWh: number | null;
    currents: { L1?: number; L2?: number; L3?: number };
    limitA: number | null;
  };
  type Session = { id: number; startAt: number; stopAt: number | null; kWh: number; idTag: string | null; stopReason: string | null };
  type Ev = {
    setup: { port: number; path: string; url: string; tokenRequired: boolean };
    charger: Charger | null;
    session: Session | null;
    sessions: Session[];
    monthKWh: number;
    power: Array<[number, number]>;
    advice: { settings: { mode: string }; advice: { amps: number | null; action: string; reason: string } };
  };

  let ev = $state<Ev | null>(null);
  let busy = $state(false);
  let amps = $state(16);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const load = () =>
    get<Ev>("/api/ev")
      .then((x) => {
        ev = x;
        if (x.charger?.limitA) amps = x.charger.limitA;
      })
      .catch(() => {});
  // Rechargée au fil des nouvelles valeurs, au plus toutes les 5 s.
  $effect(() => {
    void app.tick;
    if (!ev) void load();
    else if (!timer) timer = setTimeout(() => ((timer = null), void load()), 5000);
  });

  async function act(url: string, body: unknown, ok: string) {
    busy = true;
    try {
      await post(url, body);
      toast(ok, "ok");
      await load();
    } catch (err) {
      toast((err as Error).message, "error", 8000);
    } finally {
      busy = false;
    }
  }

  const kwh = (v: number) => `${v.toLocaleString(locale, { maximumFractionDigits: 1 })} kWh`;
  const kw = (w: number | null) => (w === null ? "–" : `${(w / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })} kW`);
  const c = $derived(ev?.charger ?? null);
  const charging = $derived(c?.status === "Charging");
  const tone = $derived(!c?.connected ? "" : c.errorCode || c.status === "Faulted" ? "bad" : charging ? "ok" : c.plugged ? "warn" : "");

  const powerOption = $derived.by(() => {
    if (!ev?.power.length) return {};
    const t = themeColors();
    return {
      grid: { left: 8, right: 8, top: 12, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: t.panel, borderColor: t.line, textStyle: { color: t.ink }, valueFormatter: (v: unknown) => kw(Number(v)) },
      xAxis: { type: "time", axisLabel: { color: t.ink3, hideOverlap: true, formatter: (v: number) => new Date(v).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) }, axisLine: { lineStyle: { color: t.line } } },
      yAxis: { type: "value", axisLabel: { color: t.ink3, formatter: (v: number) => `${v / 1000} kW` }, splitLine: { lineStyle: { color: t.line, type: [3, 4] } } },
      series: [{ name: tr("Puissance"), type: "line", step: "end", data: ev.power, showSymbol: false, lineStyle: { width: 1.5, color: "#2f8f63" }, areaStyle: { color: "#2f8f63", opacity: 0.15 } }],
    };
  });
</script>

<section class="panel pad ev">
  <div class="section-head">
    <h2><Car size={20} /> {tr("Borne de recharge")}</h2>
    {#if c}<span class="pill {tone}">{c.connected ? (c.statusText ?? tr("Connectée")) : tr("Hors ligne")}</span>{/if}
  </div>

  {#if !ev}
    <p class="muted">{tr("Lecture…")}</p>
  {:else if !c || (!c.connected && !c.lastSeen)}
    <div class="wait">
      <p><b>{tr("En attente de la borne.")}</b> {tr("Dans l'appli")} <b>{tr("Hager Charge")}</b>{tr(", mets l'adresse")} <code>{ev.setup.url}</code>.</p>
      <p class="faint small">
        {tr("Remplace")} <i>{tr("<IP du Pi>")}</i> {tr("par l'adresse du Pi sur le réseau de la maison (par exemple 192.168.1.20). La borne et le Pi doivent être sur le même réseau.")}
        {#if ev.setup.tokenRequired}{tr("Un jeton est demandé : ajoute-le dans l'adresse (")}<code>…/ocpp/&lt;jeton&gt;/borne</code>{tr(") ou comme mot de passe.")}{/if}
      </p>
    </div>
  {:else}
    {#if !c.connected}
      <p class="muted">{tr("La borne ne parle plus à NeoHome depuis {lastSeen}. Vérifie qu'elle est allumée et branchée au réseau.", { lastSeen: ago(c.lastSeen) })}</p>
    {/if}
    {#if c.errorCode}<p class="err">{tr("Défaut signalé par la borne : {errorCode}", { errorCode: c.errorCode })}</p>{/if}
    <div class="stats">
      <div class="stat" class:on={charging}>
        <span class="l">{tr("Puissance")}</span>
        <span class="v num">{kw(charging ? c.powerW : 0)}</span>
        {#if charging && c.currents.L1 !== undefined}<span class="s">{[c.currents.L1, c.currents.L2, c.currents.L3].filter((x) => x !== undefined).map((x) => `${Math.round(x!)} A`).join(" · ")}</span>{/if}
      </div>
      <div class="stat">
        <span class="l">{tr("Cette recharge")}</span>
        <span class="v num">{ev.session ? kwh(ev.session.kWh) : "–"}</span>
        {#if ev.session}<span class="s">{tr("depuis {v}", { v: minutes((Date.now() - ev.session.startAt) / 60e3) })}</span>{/if}
      </div>
      <div class="stat">
        <span class="l">{tr("Ce mois-ci")}</span>
        <span class="v num">{kwh(ev.monthKWh)}</span>
      </div>
    </div>

    <div class="btns">
      {#if ev.session}
        <button class="btn" disabled={busy || !c.connected} onclick={() => act("/api/ev/stop", {}, tr("Recharge arrêtée"))}><Pause size={18} /> {tr("Arrêter")}</button>
      {:else}
        <button class="btn primary" disabled={busy || !c.connected || !c.plugged} onclick={() => act("/api/ev/start", {}, tr("Recharge lancée"))} title={c.plugged ? "" : tr("Branche d'abord la voiture")}><Play size={18} /> {tr("Démarrer")}</button>
      {/if}
      <label class="limit">
        <span>{tr("Limiter à")}</span>
        <select class="input" bind:value={amps} disabled={busy || !c.connected}>
          {#each [6, 8, 10, 12, 13, 16] as a (a)}<option value={a}>{a} A ({((a * 3 * 230) / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })} kW)</option>{/each}
        </select>
      </label>
      <button class="btn" disabled={busy || !c.connected} onclick={() => act("/api/ev/limit", { amps }, tr("Limite réglée à {amps} A", { amps }))}><PlugZap size={18} /> {tr("Appliquer")}</button>
    </div>
    {#if c.limitA !== null}<p class="faint small">{tr("Limite actuelle :")} {c.limitA === 0 ? tr("en pause") : tr("{limitA} A par phase", { limitA: c.limitA })}.</p>{/if}

    {#if ev.power.length > 1}<Chart height={160} label={tr("Puissance de la borne sur 24 heures")} option={powerOption} />{/if}

    <p class="advice small"><Sun size={16} /> <span><b>{tr("Conseil solaire :")}</b> {ev.advice.advice.reason} <span class="faint">{tr("(conseil seulement, NeoHome ne pilote pas encore la borne tout seul)")}</span></span></p>

    {#if ev.sessions.length}
      <details>
        <summary class="small">{tr("Dernières recharges")}</summary>
        <div class="list sessions">
          {#each ev.sessions as s (s.id)}
            <div class="row"><div class="grow">{dateTime(s.startAt)}</div><span class="faint small">{s.stopAt ? minutes((s.stopAt - s.startAt) / 60e3) : ""}</span><b class="num">{kwh(s.kWh)}</b></div>
          {/each}
        </div>
      </details>
    {/if}
    {#if c.info}<p class="faint small">{c.info.vendor} {c.info.model}{c.info.firmware ? tr(" · logiciel {firmware}", { firmware: c.info.firmware }) : ""} {tr("· identifiant « {id} »", { id: c.id })}</p>{/if}
  {/if}
</section>

<style>
  .pad {
    padding: 18px;
    margin-bottom: 16px;
  }
  .ev {
    display: grid;
    gap: 14px;
  }
  .ev :global(h2) {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .section-head {
    margin: 0;
  }
  .wait {
    display: grid;
    gap: 8px;
    line-height: 1.5;
  }
  code {
    font-family: ui-monospace, monospace;
    font-size: 0.9em;
    background: var(--bg-2);
    padding: 1px 6px;
    border-radius: 6px;
    word-break: break-all;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px;
  }
  .stat {
    display: grid;
    gap: 4px;
    align-content: start;
    padding: 12px 14px;
    border-radius: var(--r-m);
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .stat.on {
    border-color: var(--moss);
    background: linear-gradient(160deg, var(--moss-soft), var(--panel-2));
  }
  .l {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .v {
    font-size: 1.5rem;
    font-weight: 800;
  }
  .s {
    font-size: 0.86rem;
    color: var(--ink-2);
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .limit {
    display: flex;
    gap: 8px;
    align-items: center;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--ink-2);
  }
  .limit select {
    width: auto;
    padding: 8px 10px;
  }
  .advice {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    color: var(--ink-2);
  }
  .advice :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--amber);
  }
  .small {
    font-size: 0.86rem;
  }
  details summary {
    cursor: pointer;
    font-weight: 700;
    color: var(--ink-2);
  }
  .sessions {
    margin-top: 8px;
  }
  .err {
    color: var(--alert);
    font-weight: 700;
  }
</style>
