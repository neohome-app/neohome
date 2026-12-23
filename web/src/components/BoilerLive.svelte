<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Check, CircleAlert, Clock, Droplets, Fan, Flame, Heater, Leaf, LoaderCircle, Minus, Plus, Sun, Thermometer, Wind } from "@lucide/svelte";
  import { get, post } from "../lib/api";
  import { ago, minutes, thermal } from "../lib/format";
  import { app, isGuest, toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";
  import Burner from "./Burner.svelte";

  /**
   * La chaudière en direct, par son port de service (Viessmann Optolink) : ce qu'elle fait, où va la chaleur,
   * ses températures et ses compteurs, et ses consignes, qu'on règle d'ici. Chaque réglage est relu dans la
   * chaudière par le serveur avant d'être dit fait.
   */
  let { device }: { device: Device } = $props();

  type Bounds = { key: string; min: number; max: number };
  type Link = { connected: boolean; model: string | null; lastOk: number | null; lastError: string | null; clockDriftMin: number | null; faults: Array<{ code: string; at: number | null }>; settings?: Bounds[] };

  const r = $derived((device.readings ?? {}) as Record<string, unknown>);
  const at = $derived((device.readingsAt ?? {}) as Record<string, number>);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const f1 = (v: number) => v.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const f0 = (v: number) => Math.round(v).toLocaleString(locale);

  const offline = $derived(/dead/i.test(String(r.nodeStatus ?? device.status ?? "")));
  const burning = $derived(r.burnerOn === true && !offline);
  const power = $derived(n(r.burnerPower));
  const activity = $derived(offline ? "offline" : String(r.activity ?? "idle"));
  const toWater = $derived(r.valve === "hotWater");
  const pumping = $derived(r.pumpOn === true && !offline);
  const pump = $derived(n(r.pumpSpeed));

  const SAY: Record<string, { title: string; sub: string }> = {
    heating: { title: tr("Chauffe la maison"), sub: tr("Le brûleur tourne pour les radiateurs.") },
    hotWater: { title: tr("Chauffe l'eau chaude"), sub: tr("Le brûleur tourne pour le ballon.") },
    circulating: { title: tr("Fait circuler l'eau"), sub: tr("Brûleur éteint, la pompe tourne encore.") },
    idle: { title: tr("En veille"), sub: tr("Rien à chauffer pour l'instant.") },
    offline: { title: tr("Ne répond plus"), sub: tr("La liaison avec la chaudière est coupée.") },
  };
  const say = $derived(SAY[activity] ?? SAY.idle!);

  const water = $derived(n(r.hotWaterTemp));
  const waterTarget = $derived(n(r.hotWaterTarget));
  const boiler = $derived(n(r.boilerTemp));
  const flow = $derived(n(r.flowTarget));
  const outside = $derived(n(r.outsideTemp));
  const flue = $derived(n(r.flueTemp));
  /** L'eau chaude par rapport à sa consigne : de 20 °C (froide) à la consigne (prête). */
  const waterFill = $derived(water === null || waterTarget === null || waterTarget <= 20 ? null : Math.max(0, Math.min(1, (water - 20) / (waterTarget - 20))));

  const starts = $derived(n(r.burnerStarts));
  const hours = $derived(n(r.burnerHours));
  const perStart = $derived(starts && hours ? (hours * 60) / starts : null);
  // La sonde de la chaudière est sur un mur de la maison : la météo à côté, pour voir si elle s'en écarte.
  const meteo = $derived(app.home?.outside?.temperature ?? null);
  const PROGRAM: Record<number, string> = { 0: tr("Veille (hors gel)"), 1: tr("Eau chaude seulement"), 2: tr("Chauffage et eau") };
  const program = $derived(n(r.boilerMode));

  // Ce que le régulateur dit en plus : horloge, défauts gardés en mémoire.
  let link = $state<Link | null>(null);
  // Depuis 24 h : les compteurs d'il y a un jour, pour dire ce qu'elle a fait depuis.
  let day = $state<{ starts: number; hours: number; spanH: number } | null>(null);
  let lastLoad = 0;
  $effect(() => {
    void app.tick;
    if (Date.now() - lastLoad < 60_000) return;
    lastLoad = Date.now();
    const id = device.id;
    get<Link>("/api/viessmann")
      .then((x) => (link = x))
      .catch(() => {});
    const series = (key: string) => get<{ points: Array<[number, number]> }>(`/api/devices/${id}/history?key=${key}&range=24h`).then((x) => x.points);
    Promise.all([series("burnerStarts"), series("burnerHours")])
      .then(([s, h]) => {
        const first = s[0];
        const last = s.at(-1);
        const h0 = h[0];
        const h1 = h.at(-1);
        // Moins d'une heure de recul : pas encore de quoi parler d'une journée.
        day = first && last && h0 && h1 && last[0] - first[0] >= 3_600_000 ? { starts: last[1] - first[1], hours: h1[1] - h0[1], spanH: (last[0] - first[0]) / 3_600_000 } : null;
      })
      .catch(() => {});
  });

  /* ---------- Régler les consignes ---------- */
  // Un serveur qui ne sait que lire ne donne pas de bornes : les réglages restent alors de simples valeurs.
  const canSet = $derived(!offline && !isGuest() && Boolean(link?.connected && link.settings?.length));
  const bounds = (key: string) => link?.settings?.find((s) => s.key === key) ?? null;
  /** Ce qu'on vient de demander, tant que la chaudière ne l'a pas confirmé. */
  let want = $state<Record<string, number>>({});
  let saving = $state<Record<string, boolean>>({});
  let done = $state<Record<string, boolean>>({});
  const timers: Record<string, ReturnType<typeof setTimeout>> = {};
  const shown = (key: string) => want[key] ?? n(r[key]);
  const KNOBS = [
    { key: "hotWaterTarget", label: tr("Eau chaude"), said: tr("Eau chaude réglée sur") },
    { key: "roomTarget", label: tr("Température ambiante"), said: tr("Consigne d'ambiance réglée sur") },
    { key: "roomTargetReduced", label: tr("Ambiante réduite"), said: tr("Consigne réduite réglée sur") },
  ];
  // La valeur confirmée est arrivée par le direct : la demande n'a plus lieu d'être gardée.
  $effect(() => {
    for (const k of Object.keys(want)) if (!saving[k] && !timers[k] && n(r[k]) === want[k]) delete want[k];
  });
  /** − / + : plusieurs appuis de suite ne font qu'un seul envoi, une seconde après le dernier. */
  function step(key: string, delta: number) {
    const b = bounds(key);
    const from = shown(key);
    if (!b || from === null || saving[key]) return;
    want[key] = Math.max(b.min, Math.min(b.max, from + delta));
    done[key] = false;
    clearTimeout(timers[key]);
    timers[key] = setTimeout(() => {
      delete timers[key];
      void commit(key, want[key]!, KNOBS.find((k) => k.key === key)?.said ?? tr("Réglé sur"), " °C");
    }, 1000);
  }
  async function commit(key: string, value: number, said: string, unit = "") {
    if (n(r[key]) === value) return void delete want[key];
    saving[key] = true;
    try {
      await post("/api/viessmann/set", { key, value });
      done[key] = true;
      toast(tr("{said} {v} : la chaudière a confirmé.", { said, v: unit ? `${value}${unit}` : PROGRAM[value] }), "ok", 5000);
      setTimeout(() => (done[key] = false), 4000);
    } catch (e) {
      delete want[key];
      toast((e as Error).message, "error", 8000);
    } finally {
      saving[key] = false;
    }
  }
  /** Le programme : « Arrêt » coupe chauffage et eau chaude, on le fait confirmer. */
  let askStop = $state(false);
  function chooseProgram(v: number) {
    if (v === program || saving.boilerMode) return;
    if (v === 0) return void (askStop = true);
    askStop = false;
    want.boilerMode = v;
    void commit("boilerMode", v, tr("Programme :"));
  }
  function confirmStop() {
    askStop = false;
    want.boilerMode = 0;
    void commit("boilerMode", 0, tr("Programme :"));
  }

  const drift = $derived(link?.clockDriftMin ?? null);
  const fault = $derived(link?.faults[0] ?? null);
  const faultDate = (t: number | null) => (t ? new Date(t).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) : tr("date inconnue"));
  const lastAt = $derived(Math.max(0, ...Object.values(at)));
</script>

<div class="boiler" class:offline>
  <div class="hero" class:burning class:water={burning && toWater}>
    <div class="dial">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle class="track" cx="60" cy="60" r="50" pathLength="100" />
        <circle class="value" cx="60" cy="60" r="50" pathLength="100" style:stroke-dasharray="{burning && power !== null ? Math.max(1.5, Math.min(100, power)) * 0.75 : 0} 100" />
      </svg>
      <div class="core"><Burner on={burning} size={34} /></div>
    </div>
    <div class="say">
      <b>{say.title}</b>
      {#if burning && power !== null}
        <span class="big num">{f0(power)}<small> %</small></span>
        <span class="sub">{tr("de la puissance du brûleur")}</span>
      {:else}
        <span class="sub">{say.sub}</span>
      {/if}
    </div>
  </div>

  <!-- Le chemin de la chaleur : brûleur, pompe, puis radiateurs ou ballon. -->
  <div class="path" class:flowing={pumping} class:burning aria-label={tr("Où va la chaleur")}>
    <span class="node" class:on={burning}><Flame size={17} /><em>{tr("Brûleur")}</em></span>
    <i class="pipe" class:on={burning}></i>
    <span class="node" class:on={pumping}><span class="spin" class:go={pumping}><Fan size={17} /></span><em>{tr("Pompe")}{pumping && pump !== null ? ` ${f0(pump)} %` : ""}</em></span>
    <i class="pipe" class:on={pumping}></i>
    <span class="ends">
      <span class="node end" class:on={pumping && !toWater}><Heater size={17} /><em>{tr("Radiateurs")}</em></span>
      <span class="node end water" class:on={pumping && toWater}><Droplets size={17} /><em>{tr("Eau chaude")}</em></span>
    </span>
  </div>

  {#if water !== null}
    <div class="tile wide" style:--t="var(--glacier)">
      <Droplets size={18} />
      <span class="v num">{f1(water)}<small> °C</small></span>
      <span class="l">{tr("Eau chaude")}{waterTarget !== null ? tr(" · réglée sur {waterTarget} °C", { waterTarget: f0(waterTarget) }) : ""}</span>
      {#if waterFill !== null}<span class="bar" aria-hidden="true"><i style:width="{waterFill * 100}%"></i></span>{/if}
    </div>
  {/if}
  <div class="tiles">
    {#if boiler !== null}
      <div class="tile" style:--t="var(--ember)">
        <Thermometer size={18} />
        <span class="v num">{f1(boiler)}<small> °C</small></span>
        <!-- La température visée est celle du circuit de chauffage : elle ne dit rien quand la chaudière chauffe le ballon. -->
        <span class="l">{tr("Chaudière")}{flow !== null && burning && !toWater ? tr(" · vise {flow} °C", { flow: f0(flow) }) : ""}</span>
      </div>
    {/if}
    {#if outside !== null}
      <div class="tile" style:--t={thermal(outside)}>
        <Sun size={18} />
        <span class="v num">{f1(outside)}<small> °C</small></span>
        <span class="l">{tr("Dehors, à sa sonde")}{meteo !== null ? tr(" · météo {meteo} °C", { meteo: f1(meteo) }) : ""}</span>
      </div>
    {/if}
    {#if flue !== null}
      <div class="tile" style:--t="var(--ink-3)">
        <Wind size={18} />
        <span class="v num">{f0(flue)}<small> °C</small></span>
        <span class="l">{tr("Fumées")}</span>
      </div>
    {/if}
  </div>

  {#if canSet}
    <div class="knobs" aria-label={tr("Réglages de la chaudière")}>
      {#each KNOBS as k (k.key)}
        {@const v = shown(k.key)}
        {@const b = bounds(k.key)}
        {#if v !== null && b}
          <div class="knob" class:pending={want[k.key] !== undefined}>
            <span class="kl">{k.label}</span>
            <span class="kv">
              <button type="button" class="pm" disabled={saving[k.key] || v <= b.min} onclick={() => step(k.key, -1)} aria-label={tr("{label} : baisser d'un degré", { label: k.label })}><Minus size={16} /></button>
              <b class="num" aria-live="polite">{f0(v)}<small> °C</small></b>
              <button type="button" class="pm" disabled={saving[k.key] || v >= b.max} onclick={() => step(k.key, 1)} aria-label={tr("{label} : monter d'un degré", { label: k.label })}><Plus size={16} /></button>
            </span>
            <span class="ks" aria-hidden="true">{#if saving[k.key]}<span class="spin go"><LoaderCircle size={14} /></span>{:else if done[k.key]}<Check size={14} />{/if}</span>
          </div>
        {/if}
      {/each}
      {#if program !== null && bounds("boilerMode")}
        {@const current = want.boilerMode ?? program}
        <div class="prog">
          <span class="kl">{tr("Programme")}{r.ecoMode === true ? tr(" · régime économique en cours") : ""}{r.partyMode === true ? tr(" · régime confort en cours") : ""}</span>
          <div class="seg" role="group" aria-label={tr("Programme de la chaudière")}>
            {#each [0, 1, 2] as v (v)}
              <button type="button" aria-pressed={current === v} disabled={saving.boilerMode} onclick={() => chooseProgram(v)}>{v === 0 ? tr("Veille") : PROGRAM[v]}</button>
            {/each}
          </div>
          {#if askStop}
            <div class="ask" role="alertdialog" aria-label={tr("Confirmer la mise en veille")}>
              <span>{tr("Mettre la chaudière en veille ? Plus de chauffage")} <b>{tr("ni")}</b> {tr("d'eau chaude : elle ne garde que sa protection contre le gel.")}</span>
              <span class="row"><button type="button" class="btn small" onclick={() => (askStop = false)}>{tr("Annuler")}</button><button type="button" class="btn small danger" onclick={confirmStop}>{tr("Mettre en veille")}</button></span>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  <dl class="facts">
    {#if !canSet && n(r.roomTarget) !== null}
      <div><dt>{tr("Consigne d'ambiance")}</dt><dd class="num">{f0(n(r.roomTarget)!)} °C{n(r.roomTargetReduced) !== null ? tr(" · {n} °C en réduit", { n: f0(n(r.roomTargetReduced)!) }) : ""}</dd></div>
    {/if}
    {#if n(r.curveSlope) !== null}
      <div><dt>{tr("Courbe de chauffe")}</dt><dd class="num">{tr("pente {n}", { n: f1(n(r.curveSlope)!) })}{n(r.curveLevel) !== null ? tr(" · niveau {curveLevel}{n} K", { curveLevel: n(r.curveLevel)! > 0 ? "+" : "", n: f0(n(r.curveLevel)!) }) : ""}</dd></div>
    {/if}
    {#if program !== null && !canSet}
      <div><dt>{tr("Programme")}</dt><dd>{PROGRAM[program] ?? `n° ${program}`}{r.ecoMode === true ? tr(" · régime économique") : ""}{r.partyMode === true ? tr(" · régime confort") : ""}</dd></div>
    {/if}
    {#if day}
      <div><dt>{tr("Depuis")} {day.spanH >= 23 ? tr("hier") : `${f0(day.spanH)} h`}</dt><dd class="num">{tr("{starts} démarrage", { starts: f0(day.starts) })}{day.starts > 1 ? "s" : ""} {tr("· {hours} de flamme", { hours: minutes(day.hours * 60) })}</dd></div>
    {/if}
    {#if starts !== null && hours !== null}
      <div><dt>{tr("Depuis sa mise en service")}</dt><dd class="num">{tr("{starts} démarrages · {hours} h de flamme", { starts: f0(starts), hours: f0(hours) })}{perStart !== null ? tr(" · {perStart} min par démarrage", { perStart: f0(perStart) }) : ""}</dd></div>
    {/if}
  </dl>

  {#if (drift !== null && Math.abs(drift) >= 5) || fault || (offline && link?.lastError)}
    <ul class="notes">
      {#if offline && link?.lastError}<li class="bad"><CircleAlert size={16} /><span>{link.lastError}</span></li>{/if}
      {#if drift !== null && Math.abs(drift) >= 5}
        <li><Clock size={16} /><span>{drift < 0 ? tr("L'horloge de la chaudière retarde de {abs} : ses programmes horaires sont décalés d'autant.", { abs: minutes(Math.abs(drift)) }) : tr("L'horloge de la chaudière avance de {abs} : ses programmes horaires sont décalés d'autant.", { abs: minutes(Math.abs(drift)) })}</span></li>
      {/if}
      {#if fault}<li><CircleAlert size={16} /><span>{tr("Dernier défaut gardé en mémoire :")} <b>{fault.code}</b>{tr(", le {at}.", { at: faultDate(fault.at) })}</span></li>{/if}
    </ul>
  {/if}

  <p class="foot"><Leaf size={14} /> {canSet ? tr("Chaque réglage est relu dans la chaudière avant d'être dit fait") : tr("Lecture seule")}{lastAt ? tr(" · relevé {lastAt}", { lastAt: ago(lastAt) }) : ""}</p>
</div>

<style>
  .boiler {
    display: flex;
    flex-direction: column;
    gap: 14px;
    height: 100%;
    container-type: inline-size;
  }
  .boiler.offline .tile,
  .boiler.offline .path,
  .boiler.offline .facts {
    opacity: 0.55;
  }

  /* ---- Ce qu'elle fait ---- */
  .hero {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 14px 16px;
    border-radius: 18px;
    background: var(--panel-2);
    border: 1px solid var(--line-2);
    transition: background 0.4s, border-color 0.4s;
  }
  .hero.burning {
    background: radial-gradient(120% 140% at 0% 50%, color-mix(in srgb, var(--ember) 22%, transparent), transparent 62%), var(--panel-2);
    border-color: color-mix(in srgb, var(--ember) 45%, var(--line-2));
  }
  .dial {
    position: relative;
    width: 104px;
    height: 104px;
    flex: none;
  }
  .dial svg {
    width: 100%;
    height: 100%;
    transform: rotate(135deg);
  }
  .dial circle {
    fill: none;
    stroke-width: 9;
    stroke-linecap: round;
  }
  .dial .track {
    stroke: var(--line-2);
    stroke-dasharray: 75 100;
  }
  .dial .value {
    stroke: var(--ember);
    transition: stroke-dasharray 0.8s ease;
  }
  .core {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
  }
  .say {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .say b {
    font-family: var(--display);
    font-size: 1.12rem;
    color: var(--ink);
  }
  .say .big {
    font-family: var(--display);
    font-size: 2.1rem;
    font-weight: 700;
    line-height: 1.05;
    color: var(--ember);
  }
  .say .big small {
    font-size: 0.5em;
    font-weight: 600;
  }
  .say .sub {
    font-size: 0.82rem;
    color: var(--ink-3);
  }

  /* ---- Le chemin de la chaleur ---- */
  .path {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .node {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 8px 10px;
    border-radius: 12px;
    border: 1px solid var(--line);
    color: var(--ink-3);
    background: var(--panel-2);
    flex: none;
    transition: color 0.3s, background 0.3s, border-color 0.3s;
  }
  .node em {
    font-style: normal;
    font-size: 0.72rem;
    white-space: nowrap;
  }
  .node.on {
    color: var(--ember);
    background: var(--ember-soft);
    border-color: color-mix(in srgb, var(--ember) 40%, transparent);
  }
  .node.water.on {
    color: var(--glacier);
    background: var(--glacier-soft);
    border-color: color-mix(in srgb, var(--glacier) 40%, transparent);
  }
  .ends {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: none;
  }
  .node.end {
    flex-direction: row;
    gap: 6px;
    padding: 6px 10px;
  }
  .pipe {
    flex: 1;
    min-width: 12px;
    height: 4px;
    border-radius: 2px;
    background: var(--line-2);
  }
  .pipe.on {
    background: repeating-linear-gradient(90deg, var(--ember) 0 8px, color-mix(in srgb, var(--ember) 30%, transparent) 8px 16px);
    background-size: 16px 100%;
    animation: run 0.9s linear infinite;
  }
  .spin {
    display: grid;
  }
  .spin.go {
    animation: turn 1.8s linear infinite;
  }
  @keyframes run {
    to {
      background-position: 16px 0;
    }
  }
  @keyframes turn {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pipe.on,
    .spin.go {
      animation: none;
    }
  }

  /* ---- Températures ---- */
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(92px, 1fr));
    gap: 10px;
  }
  .tile {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px;
    border-radius: 14px;
    background: color-mix(in srgb, var(--t) 12%, var(--panel-2));
    border: 1px solid color-mix(in srgb, var(--t) 30%, transparent);
    color: var(--t);
    min-width: 0;
  }
  .tile .v {
    font-family: var(--display);
    font-size: 1.35rem;
    font-weight: 700;
    color: var(--ink);
  }
  .tile.wide .v {
    font-size: 1.7rem;
  }
  .tile .v small {
    font-size: 0.6em;
    font-weight: 600;
    color: var(--ink-3);
  }
  .tile .l {
    font-size: 0.76rem;
    color: var(--ink-2);
  }
  .bar {
    margin-top: 8px;
    height: 6px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--t) 18%, var(--line));
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--t);
    transition: width 0.8s ease;
  }
  @container (max-width: 330px) {
    .dial {
      width: 84px;
      height: 84px;
    }
  }

  /* ---- Régler les consignes ---- */
  .knobs {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .knob {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px 8px 14px;
    border-radius: 14px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    transition: border-color 0.3s;
  }
  .knob.pending {
    border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  }
  .kl {
    flex: 1;
    min-width: 0;
    font-size: 0.9rem;
    color: var(--ink-2);
  }
  .kv {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .kv b {
    min-width: 62px;
    text-align: center;
    font-family: var(--display);
    font-size: 1.15rem;
    color: var(--ink);
  }
  .kv b small {
    font-size: 0.65em;
    color: var(--ink-3);
  }
  .pm {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 1px solid var(--line-2);
    background: var(--panel);
    color: var(--ink);
    cursor: pointer;
  }
  .pm:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--accent);
  }
  .pm:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .ks {
    width: 16px;
    display: grid;
    place-items: center;
    color: var(--moss);
  }
  .prog {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 14px 12px;
    border-radius: 14px;
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .seg {
    display: flex;
    gap: 4px;
    padding: 4px;
    border-radius: 12px;
    background: var(--bg-2);
  }
  .seg button {
    flex: 1 1 0;
    min-width: 0;
    padding: 8px 6px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 0.82rem;
    cursor: pointer;
  }
  .seg button[aria-pressed="true"] {
    background: var(--panel);
    color: var(--ink);
    font-weight: 600;
    box-shadow: var(--shadow-1);
  }
  .seg button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .ask {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--alert-soft);
    font-size: 0.84rem;
    color: var(--ink);
  }
  .ask .row {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }

  /* ---- Réglages et compteurs ---- */
  .facts {
    margin: 0;
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--line);
  }
  .facts div {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 2px 14px;
    padding: 8px 2px;
    border-bottom: 1px solid var(--line);
    font-size: 0.86rem;
  }
  .facts dt {
    color: var(--ink-3);
    flex: none;
  }
  .facts dd {
    margin: 0 0 0 auto;
    color: var(--ink);
    text-align: right;
  }
  .notes {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 0.82rem;
    color: var(--ink-2);
  }
  .notes li {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--amber-soft);
  }
  .notes li :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--amber);
  }
  .notes li.bad {
    background: var(--alert-soft);
  }
  .notes li.bad :global(svg) {
    color: var(--alert);
  }
  .foot {
    margin: auto 0 0;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.76rem;
    color: var(--ink-3);
  }
</style>
