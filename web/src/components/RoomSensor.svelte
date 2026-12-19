<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { AppWindow, BatteryFull, BatteryMedium, BatteryWarning, Minus, Plus, Settings2, Thermometer } from "@lucide/svelte";
  import Info from "./Info.svelte";
  import Segmented from "./Segmented.svelte";
  import Sheet from "./Sheet.svelte";
  import Toggle from "./Toggle.svelte";
  import { put } from "../lib/api";
  import { BATTERY_ALERT } from "../lib/battery";
  import { ago, deg, num, thermal } from "../lib/format";
  import { HYST, hm, type Regulation, type RoomView, type SensorCandidate, type SensorSettings } from "../lib/heating";
  import { toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  /**
   * Carte « sonde de la pièce », rangée avec les radiateurs : le thermomètre de la pièce et ce
   * qu'il fait (piloter les radiateurs en tout ou rien, détecter une fenêtre ouverte).
   */
  let {
    room,
    view,
    settings,
    candidates,
    device,
    onsaved,
  }: {
    room: string;
    view: RoomView;
    settings: SensorSettings;
    candidates: SensorCandidate[];
    /** L'appareil de la sonde (pour l'humidité, la pile, l'heure de mesure). */
    device: Device | undefined;
    onsaved: (v: RoomView) => void;
  } = $props();

  let busy = $state(false);
  /** Écart en cours de réglage (envoyé après une courte pause). */
  let width = $state<number | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function save(patch: Partial<SensorSettings>, ok: string) {
    busy = true;
    try {
      const { referenceSensor, regulation, hysteresis, windowDetection } = { ...settings, ...patch };
      onsaved(await put<RoomView>(`/api/heating/rooms/${room}/sensor`, { referenceSensor, regulation, hysteresis, windowDetection }));
      toast(ok, "ok");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }

  const keyOf = (c: { deviceId: string; key: string }) => `${c.deviceId}|${c.key}`;
  const here = $derived(candidates.filter((c) => c.here));
  const elsewhere = $derived(candidates.filter((c) => !c.here));
  const optionLabel = (c: SensorCandidate) => `${c.name}${c.label && c.label !== "Température" ? ` · ${c.label}` : ""} · ${num(c.value)} °C${c.here ? "" : ` (${c.roomName})`}`;

  function pick(value: string) {
    if (!value) return save({ referenceSensor: null, regulation: "none", windowDetection: false }, tr("Sonde retirée : les têtes se fient à leur propre mesure"));
    const [deviceId, key] = value.split("|") as [string, string];
    const fresh = !settings.referenceSensor;
    return save({ referenceSensor: { deviceId, key }, regulation: fresh ? "hysteresis" : settings.regulation, windowDetection: fresh ? true : settings.windowDetection }, fresh ? tr("Sonde ajoutée : elle pilote les radiateurs") : tr("Sonde changée"));
  }

  const pilot = (v: boolean) => save({ regulation: v ? "hysteresis" : "none" }, v ? tr("La sonde pilote les radiateurs") : tr("Les têtes se règlent seules"));
  const setRegulation = (r: Regulation) => r !== settings.regulation && save({ regulation: r }, r === "hysteresis" ? tr("Tout ou rien : la sonde ouvre et ferme les radiateurs") : tr("Correction douce : la consigne des têtes est ajustée"));
  const windowToggle = (v: boolean) => save({ windowDetection: v }, v ? tr("Détection de fenêtre ouverte activée") : tr("Détection de fenêtre ouverte arrêtée"));

  const shownWidth = $derived(width ?? settings.hysteresis);
  function bumpWidth(delta: number) {
    const next = Math.round(Math.min(HYST.max, Math.max(HYST.min, shownWidth + delta)) * 10) / 10;
    if (next === shownWidth) return;
    width = next;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const w = width;
      if (w === null) return;
      await save({ hysteresis: w }, band ? tr("Écart toléré : {low} – {high} °C", { low: sp(band.low), high: sp(band.high) }) : tr("Écart toléré : {w} °C", { w: sp(w) }));
      width = null;
    }, 900);
  }

  const cal = $derived(view.calibration ?? null);
  const ref = $derived(settings.referenceSensor);
  /** Dernière valeur reçue de la sonde (ce qu'elle affiche), et sa moyenne sur 30 min (ce qui pilote). */
  const last = $derived(ref && device && typeof device.readings[ref.key] === "number" ? (device.readings[ref.key] as number) : (cal?.room?.last ?? null));
  const lastAt = $derived(ref && device?.readingsAt[ref.key] ? device.readingsAt[ref.key]! : (cal?.room?.at ?? null));
  const humidity = $derived(device && typeof device.readings.humidity === "number" ? (device.readings.humidity as number) : null);
  const battery = $derived(device && typeof device.readings.battery === "number" ? (device.readings.battery as number) : null);
  const B = $derived(battery === null ? BatteryFull : battery < BATTERY_ALERT ? BatteryWarning : battery < 60 ? BatteryMedium : BatteryFull);
  const title = $derived(cal?.sensor?.name ?? device?.name ?? tr("Sonde"));
  const piloting = $derived(settings.regulation !== "none");
  const hyst = $derived(settings.regulation === "hysteresis");
  /** Bornes affichées : celles de la consigne voulue, recalculées pendant qu'on règle l'écart. */
  const band = $derived(cal?.wanted != null ? { low: Math.round((cal.wanted - shownWidth / 2) * 10) / 10, high: Math.round((cal.wanted + shownWidth / 2) * 10) / 10 } : null);
  const piloted = $derived(cal ? cal.valves.filter((v) => v.corrected) : []);
  const external = $derived(cal ? cal.valves.filter((v) => v.skipped === "external") : []);
  /** Repère de la pièce sur la jauge : consigne ± 2 °C (au moins l'écart et un peu de marge). */
  const gauge = $derived.by(() => {
    if (!hyst || !band || cal?.wanted == null) return null;
    const span = Math.max(2, shownWidth / 2 + 1);
    const lo = cal.wanted - span;
    const pct = (v: number) => Math.min(100, Math.max(0, ((v - lo) / (2 * span)) * 100));
    return { from: pct(band.low), to: pct(band.high), dot: cal.room ? pct(cal.room.value) : null };
  });
  /** 20 → « 20 », 21.5 → « 21,5 ». */
  const sp = (v: number | null | undefined) => (typeof v === "number" ? v.toLocaleString(locale, { maximumFractionDigits: 1 }) : "–");
  // La carte ne montre que la mesure ; le pilotage et le choix de la sonde sont dans « Réglages de la sonde ».
  let settingsOpen = $state(false);

  // Thermomètre : 5 °C en bas de la colonne, 30 °C en haut
  const yOf = (t: number) => 124 - ((Math.max(5, Math.min(30, t)) - 5) / 25) * 108;
  const column = $derived.by(() => {
    const y = last === null ? 124 : yOf(last);
    return { y, h: 146 - y };
  });
  const DROP = "M20 2 C20 2 4 22 4 33 a16 16 0 0 0 32 0 C36 22 20 2 20 2 Z";
  const comfort = (h: number) => (h < 30 ? tr("très sec") : h < 40 ? tr("un peu sec") : h <= 60 ? tr("confortable") : h <= 70 ? tr("un peu humide") : tr("humide"));
</script>

{#if !ref}
  <div class="panel card add">
    <div class="hh">
      <span class="ic"><Thermometer size={20} /></span>
      <b>{tr("Ajouter une sonde")}</b>
      <Info text={tr("Les têtes mesurent la chaleur collée au radiateur. Un thermomètre posé dans la pièce mesure mieux : NeoHome ouvre et ferme les radiateurs pour tenir ta température.")} />
    </div>
    <select class="input sel" value="" disabled={busy || !candidates.length} onchange={(e) => pick((e.currentTarget as HTMLSelectElement).value)} aria-label={tr("Sonde de la pièce")}>
      <option value="">{candidates.length ? tr("Choisir un thermomètre…") : tr("Aucun thermomètre trouvé")}</option>
      {#if here.length}
        <optgroup label={tr("Dans cette pièce")}>
          {#each here as c (keyOf(c))}<option value={keyOf(c)}>{optionLabel(c)}</option>{/each}
        </optgroup>
      {/if}
      {#if elsewhere.length}
        <optgroup label={tr("Ailleurs")}>
          {#each elsewhere as c (keyOf(c))}<option value={keyOf(c)}>{optionLabel(c)}</option>{/each}
        </optgroup>
      {/if}
    </select>
  </div>
{:else if cal}
  <div class="panel card">
    <div class="hh">
      <div class="name">
        <span class="ic" style:--c={thermal(last)}><Thermometer size={20} /></span>
        <div class="grow">
          {#if device}<a href="#/appareils/{device.id}"><b>{title}</b></a>{:else}<b>{title}</b>{/if}
          <span class="faint">{tr("Sonde de la pièce")}{cal.sensor?.label && cal.sensor.label !== "Température" ? ` · ${cal.sensor.label}` : ""}</span>
        </div>
        <button class="btn ghost small gear" onclick={() => (settingsOpen = true)} aria-label={tr("Réglages de la sonde")} title={tr("Réglages de la sonde")}><Settings2 size={18} /></button>
      </div>
      {#if battery !== null}
        <span class="batts"><span class={battery < BATTERY_ALERT ? "batt-alert" : "batt"}><B size={15} /> {tr("Pile")} <b>{battery} %</b></span></span>
      {/if}
    </div>

    <!-- Thermomètre dessiné : la colonne monte avec la température (5 → 30 °C) et prend sa couleur -->
    <div class="body">
      <div class="temp-row">
        <svg class="thermo" viewBox="0 0 60 170" width="62" height="176" aria-hidden="true">
          <defs>
            <linearGradient id="glass-{room}" x1="0" x2="1">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9" />
              <stop offset="100%" stop-color="#dfe4ea" stop-opacity="0.9" />
            </linearGradient>
          </defs>
          <rect x="18" y="6" width="24" height="128" rx="12" fill="url(#glass-{room})" stroke="#c3cad3" stroke-width="2" />
          <circle cx="30" cy="144" r="21" fill="url(#glass-{room})" stroke="#c3cad3" stroke-width="2" />
          <rect x="24.5" y={column.y} width="11" height={column.h} rx="5.5" fill={thermal(last)} />
          <circle cx="30" cy="144" r="14.5" fill={thermal(last)} />
          <circle cx="25" cy="139" r="4" fill="#fff" opacity="0.45" />
          {#each [10, 15, 20, 25] as t (t)}
            <line x1="44" x2={t % 10 === 0 ? 52 : 49} y1={yOf(t)} y2={yOf(t)} stroke="#8a94a2" stroke-width="1.5" />
          {/each}
        </svg>
        <div class="temp">
          <span class="big num" style:color={thermal(last)}>{deg(last)}</span>
          <span class="muted small-meta">{tr("mesuré {lastAt}", { lastAt: ago(lastAt) })}</span>
        </div>
      </div>

      {#if humidity !== null}
        <!-- Goutte qui se remplit selon l'humidité -->
        <div class="hum">
          <svg viewBox="0 0 40 52" width="34" height="44" aria-hidden="true">
            <defs>
              <clipPath id="drop-{room}"><path d={DROP} /></clipPath>
            </defs>
            <path d={DROP} fill="var(--bg-2)" />
            <rect x="0" y={52 - (52 * Math.max(0, Math.min(100, humidity))) / 100} width="40" height="52" fill="#3b9ae1" clip-path="url(#drop-{room})" />
            <path d={DROP} fill="none" stroke="#3b9ae1" stroke-width="2" />
            <ellipse cx="14" cy="30" rx="3" ry="5" fill="#fff" opacity="0.5" />
          </svg>
          <div class="hum-txt">
            <b class="num">{num(humidity, 0)} %</b>
            <span class="faint">{tr("Humidité · {humidity}", { humidity: comfort(humidity) })}</span>
          </div>
        </div>
      {/if}
    </div>

    {#if cal.window?.phase === "open"}
      <p class="line warn"><AppWindow size={16} /> {tr("Fenêtre ouverte : radiateurs en pause")}</p>
    {:else if piloting && cal.fallback}
      <p class="line warn">{tr("Pilotage en pause")}</p>
    {/if}
  </div>

  <Sheet bind:open={settingsOpen} title={tr("Réglages de la sonde")}>
    <div class="sheet">
      {#if cal.room && last !== null && Math.abs(cal.room.value - last) >= 0.1}<p class="faint small">{tr("Moyenne sur 30 min : {value} °C", { value: num(cal.room.value) })}</p>{/if}
    {#if gauge && band}
        <div class="gauge-wrap" aria-hidden="true">
          <div class="gauge">
            <span class="zone" style:left="{gauge.from}%" style:width="{gauge.to - gauge.from}%"></span>
            {#if gauge.dot !== null}<span class="dot" style:left="{gauge.dot}%" style:--c={thermal(cal.room?.value)}></span>{/if}
          </div>
          <div class="ticks">
            <span style:left="{gauge.from}%">{sp(band.low)}</span>
            <span style:left="{gauge.to}%">{sp(band.high)}</span>
          </div>
        </div>
      {/if}

      <div class="opt">
        <div class="grow">
          <span>{tr("Piloter les radiateurs avec cette sonde")}</span>
          <small class="faint">{piloting ? (hyst ? tr("NeoHome ouvre le radiateur quand la pièce est trop froide et le ferme quand elle est assez chaude.") : tr("NeoHome ajuste la consigne des têtes d'après l'écart avec la pièce.")) : tr("Les têtes se règlent seules, sur leur propre mesure.")}</small>
        </div>
        <Toggle label={tr("Piloter les radiateurs avec cette sonde")} checked={piloting} disabled={busy} onchange={pilot} />
      </div>

      {#if hyst}
        <div class="opt">
          <div class="grow">
            <span>{tr("Écart toléré")}</span>
            <small class="faint">{band ? tr("Pour {wanted} °C voulus", { wanted: sp(cal.wanted) }) : tr("± {shownWidth} °C autour de la consigne", { shownWidth: sp(shownWidth / 2) })}</small>
          </div>
          <div class="width" aria-label={tr("Écart toléré")}>
            <button class="btn small round" onclick={() => bumpWidth(-HYST.step)} disabled={busy || shownWidth <= HYST.min} aria-label={tr("Réduire l'écart")}><Minus /></button>
            <output class="num">{band ? `${sp(band.low)} – ${sp(band.high)} °C` : `± ${sp(shownWidth / 2)} °C`}</output>
            <button class="btn small round" onclick={() => bumpWidth(HYST.step)} disabled={busy || shownWidth >= HYST.max} aria-label={tr("Agrandir l'écart")}><Plus /></button>
          </div>
        </div>
      {/if}

      {#if piloting}
        <div class="status">
          {#if cal.fallback}
            <p class="line warn">{tr("En pause : {fallback}. Les têtes reçoivent la consigne normale.", { fallback: cal.fallback })}</p>
          {:else if !view.target}
            <p class="line muted">{tr("Pas de consigne pour la pièce : choisis un programme ou règle une température avec − / + dans le planning pour que la sonde pilote.")}</p>
          {:else if cal.wanted === null}
            <p class="line muted">{tr("Pas de chauffe en ce moment (hors-gel) : rien à piloter.")}</p>
          {:else if cal.window?.phase === "open"}
            <p class="line muted">{tr("Fenêtre ouverte : radiateurs en hors-gel pour l'instant.")}</p>
          {:else if hyst}
            {#each piloted as v (v.deviceId)}
              <p class="line">
                <span class="state {v.state ?? ''}">{v.state === "open" ? tr("ouvert") : v.state === "closed" ? tr("fermé") : "…"}</span>
                <b>{v.name}</b>
                {#if band && v.state === "open"}<span class="muted">{tr("chauffe jusqu'à {high} °C", { high: sp(band.high) })}</span>
                {:else if band && v.state === "closed"}<span class="muted">{tr("rouvre à {low} °C", { low: sp(band.low) })}</span>{/if}
                {#if v.lastSwitchAt}<span class="faint">{tr("· depuis {lastSwitchAt}", { lastSwitchAt: hm(v.lastSwitchAt) })}</span>{/if}
              </p>
            {/each}
          {:else}
            {#each piloted as v (v.deviceId)}
              <p class="line">
                <b>{v.name}</b>
                <span class="muted">{tr("tête")} {v.temperature !== null ? `${num(v.temperature)} °C` : "–"} {tr("→ consigne")} {sp(v.sent ?? v.next)} {tr("°C pour {wanted} °C voulus", { wanted: sp(cal.wanted) })}</span>
              </p>
            {/each}
          {/if}
          {#each external as v (v.deviceId)}
            <p class="line faint">{tr("{name} : mesure elle-même la pièce, pas pilotée.", { name: v.name })}</p>
          {/each}
        </div>
        <details class="adv">
          <summary>{tr("Réglage avancé")}</summary>
          <Segmented
            label={tr("Façon de piloter")}
            value={settings.regulation === "offset" ? "offset" : "hysteresis"}
            onchange={(r) => setRegulation(r)}
            options={[
              { value: "hysteresis", label: tr("Tout ou rien") },
              { value: "offset", label: tr("Correction douce") },
            ]}
          />
          <small class="faint">{tr("Tout ou rien : radiateur ouvert ou fermé selon la sonde (conseillé). Correction douce : la tête garde la main, NeoHome décale sa consigne au plus toutes les 20 min.")}</small>
        </details>
      {/if}

      <div class="opt">
        <div class="grow">
          <span>{tr("Détecter une fenêtre ouverte")}</span>
          <small class="faint">{tr("Si la pièce perd 1 °C en 10 min, les radiateurs passent en hors-gel 15 min, puis reprennent seuls.")}</small>
        </div>
        <Toggle label={tr("Détecter une fenêtre ouverte")} checked={settings.windowDetection} disabled={busy} onchange={windowToggle} />
      </div>
      {#if cal.window?.phase === "open"}
        <p class="line warn"><AppWindow size={16} /> {tr("Fenêtre ouverte ?")} {#if cal.window.from !== undefined && cal.window.to !== undefined}{num(cal.window.from)} → {num(cal.window.to)} °C. {/if}{tr("Pause jusqu'à")} {hm(cal.window.until ?? cal.window.since)}.</p>
      {:else if cal.window?.phase === "settling"}
        <p class="line muted"><AppWindow size={16} /> {tr("Chauffage repris après la fenêtre ouverte.")}</p>
      {/if}

      <label class="picker">
        <span class="faint">{tr("Sonde")}</span>
        <select class="input sel" value={keyOf(ref)} disabled={busy} onchange={(e) => pick((e.currentTarget as HTMLSelectElement).value)} aria-label={tr("Changer de sonde")}>
          <option value="">{tr("Retirer la sonde")}</option>
          {#if here.length}
            <optgroup label={tr("Dans cette pièce")}>
              {#each here as c (keyOf(c))}<option value={keyOf(c)}>{optionLabel(c)}</option>{/each}
            </optgroup>
          {/if}
          {#if elsewhere.length}
            <optgroup label={tr("Ailleurs")}>
              {#each elsewhere as c (keyOf(c))}<option value={keyOf(c)}>{optionLabel(c)}</option>{/each}
            </optgroup>
          {/if}
        </select>
      </label>
    </div>
  </Sheet>
{/if}

<style>
  .gear {
    flex: none;
    padding: 6px;
  }
  .sheet {
    display: grid;
    gap: 14px;
    container-type: inline-size;
  }
  .small-meta {
    font-size: 0.82rem;
  }
  .card {
    container-type: inline-size;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    height: 100%;
    box-sizing: border-box;
  }
  .add {
    height: auto;
  }
  /* La mesure occupe la place libre, centrée verticalement, pour tenir la hauteur des cartes radiateur */
  .body {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    gap: 22px;
    padding: 6px 0;
  }
  .temp-row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .thermo {
    flex: none;
    filter: drop-shadow(0 4px 10px rgb(0 0 0 / 22%));
  }
  .thermo rect,
  .thermo circle {
    transition: all 0.6s ease;
  }
  .temp {
    display: grid;
    gap: 4px;
  }
  .temp .big {
    font-size: 2.6rem;
  }
  .hum {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    max-width: 240px;
    padding: 10px 14px;
    border-radius: 14px;
    background: var(--panel-2);
  }
  .hum svg {
    flex: none;
  }
  .hum-txt {
    display: grid;
    gap: 1px;
  }
  .hum-txt b {
    font: 700 1.5rem var(--display);
    color: var(--ink);
    line-height: 1.1;
  }
  .hh {
    display: grid;
    gap: 6px;
  }
  .add {
    align-self: start;
  }
  .add .hh {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .name {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .name a {
    text-decoration: none;
  }
  .grow {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
  }
  .faint {
    font-size: 0.82rem;
  }
  .small {
    font-size: 0.9rem;
    margin: 0;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    flex: none;
    border-radius: 12px;
    background: color-mix(in srgb, var(--c, var(--ink-3)) 16%, var(--panel));
    color: var(--c, var(--ink-2));
  }
  .batts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .batt {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: 999px;
    background: var(--bg-2);
    color: var(--ink-2);
    font-size: 0.82rem;
  }
  .batt b {
    color: var(--ink);
  }
  .batts .batt-alert b {
    color: #fff;
  }
  .big {
    font-family: var(--display);
    font-size: 3rem;
    font-weight: 700;
    letter-spacing: -1px;
    line-height: 1;
  }
  .meta {
    display: grid;
    gap: 2px;
    font-size: 0.88rem;
  }
  .gauge-wrap {
    padding: 0 8px;
  }
  .ticks {
    position: relative;
    height: 1.1em;
    margin-top: 4px;
    font-size: 0.76rem;
    font-weight: 700;
    color: var(--ink-3);
  }
  .ticks span {
    position: absolute;
    transform: translateX(-50%);
  }
  .gauge {
    position: relative;
    height: 10px;
    border-radius: 999px;
    background: var(--bg-2);
  }
  .zone {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--moss) 45%, transparent);
  }
  .dot {
    position: absolute;
    top: 50%;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    transform: translate(-50%, -50%);
    background: var(--panel);
    border: 4px solid var(--c);
    box-shadow: var(--shadow-1);
  }
  .opt {
    display: flex;
    gap: 12px;
    align-items: center;
  }
  .opt span {
    font-weight: 600;
  }
  .width {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }
  .round {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 50%;
    justify-content: center;
  }
  .width output {
    min-width: 7.5em;
    text-align: center;
    font-weight: 700;
    white-space: nowrap;
  }
  .status {
    display: grid;
    gap: 6px;
    padding: 10px 12px;
    border-radius: var(--r-m);
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .line {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: baseline;
    flex-wrap: wrap;
    font-size: 0.92rem;
  }
  .line :global(svg) {
    align-self: center;
  }
  .warn {
    color: var(--amber);
  }
  .state {
    padding: 1px 9px;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 800;
    background: var(--bg-2);
    color: var(--ink-2);
  }
  .state.open {
    background: var(--ember-soft);
    color: var(--ember);
  }
  .state.closed {
    background: var(--glacier-soft);
    color: var(--glacier);
  }
  .adv {
    font-size: 0.9rem;
  }
  .adv summary {
    cursor: pointer;
    color: var(--ink-2);
    font-weight: 600;
    margin-bottom: 8px;
  }
  .adv small {
    display: block;
    margin-top: 6px;
  }
  .picker {
    display: flex;
    align-items: center;
    gap: 10px;
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .sel {
    padding: 7px 10px;
    font-size: 0.9rem;
  }
  @container (max-width: 380px) {
    .opt:has(.width) {
      flex-wrap: wrap;
    }
    .width {
      width: 100%;
      justify-content: space-between;
    }
    .big {
      font-size: 2.4rem;
    }
  }
</style>
