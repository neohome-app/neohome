<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { ArrowLeft, BatteryCharging, BatteryFull, BatteryMedium, BatteryWarning, GripVertical, Lock, LockOpen, Radio, TrendingDown, TrendingUp, Unplug, ChevronRight, Pencil } from "@lucide/svelte";
  import { flip } from "svelte/animate";
  import Chart from "../components/Chart.svelte";
  import CoverControl from "../components/CoverControl.svelte";
  import GateControl from "../components/GateControl.svelte";
  import HeatControl from "../components/HeatControl.svelte";
  import LightControl from "../components/LightControl.svelte";
  import PlugCard from "../components/PlugCard.svelte";
  import BoilerLive from "../components/BoilerLive.svelte";
  import RoomPlanning from "../components/RoomPlanning.svelte";
  import RoomSensor from "../components/RoomSensor.svelte";
  import SensorCard from "../components/SensorCard.svelte";
  import CameraView from "../components/CameraView.svelte";
  import TuyaCamera from "../components/TuyaCamera.svelte";
  import Segmented from "../components/Segmented.svelte";
  import Sheet from "../components/Sheet.svelte";
  import Art3D from "../components/Art3D.svelte";
  import DeviceTile from "../components/DeviceTile.svelte";
  import { deviceArt, roomArt } from "../lib/art";
  import { get, patch, put } from "../lib/api";
  import { BATTERY_ALERT, batteries, chargeState, sensorLink, trendArrow } from "../lib/battery";
  import { temperatureOption } from "../lib/charts";
  import { ago, deg, thermal } from "../lib/format";
  import { litSummary, switchable } from "../lib/glance";
  import { ICONS, type IconName } from "../lib/icons";
  import { arranged, balancedColumns, levels } from "../lib/layout";
  import { sortable } from "../lib/sortable";
  import { app, isAdmin, loadDevices, loadHome, toast } from "../lib/state.svelte";
  import type { RoomView, SensorCandidate, SensorSettings } from "../lib/heating";
  import type { Device, Room } from "../lib/types";

  let { id }: { id: string } = $props();
  type Detail = { room: Room; devices: Device[]; history: { range: string; temperature: Array<[number, number]>; setpoint: Array<[number, number]>; valve: Array<[number, number]>; outside: Array<[number, number]>; burner: Array<[number, number]> } | null };
  let data = $state<Detail | null>(null);
  let range = $state<"6h" | "24h" | "7d" | "30d">("24h");
  let editing = $state(false);
  let form = $state({ name: "", floor: "", icon: "" });

  async function load() {
    try {
      data = await get<Detail>(`/api/rooms/${id}/detail?range=${range}`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  $effect(() => {
    void range;
    void load();
  });

  // Chauffage de la pièce : sonde, régulation par sonde (pas pour les invités : la requête est refusée).
  let heat = $state<RoomView | null>(null);
  let sensor = $state<{ settings: SensorSettings; candidates: SensorCandidate[] } | null>(null);
  async function loadHeat() {
    try {
      const [v, s] = await Promise.all([get<RoomView>(`/api/heating/rooms/${id}`), get<{ settings: SensorSettings; candidates: SensorCandidate[] }>(`/api/heating/rooms/${id}/sensor`)]);
      heat = v;
      sensor = s;
    } catch {
      /* pas de planning ou pas le droit : pas de carte sonde */
    }
  }
  $effect(() => {
    void app.tick;
    void loadHeat();
  });
  function onSensorSaved(v: RoomView) {
    heat = v;
    void loadHeat();
    void load();
  }

  // Les vannes de la pièce suivent les mises à jour en direct.
  const live = $derived(data ? data.devices.map((d) => app.devices.find((x) => x.id === d.id) ?? d) : []);
  const heaters = $derived(live.filter((d) => d.kind === "trv" || d.kind === "thermostat"));
  const cams = $derived(live.filter((d) => d.kind === "camera"));
  const refId = $derived(sensor?.settings.referenceSensor?.deviceId ?? null);
  // La sonde de la pièce a sa carte avec les radiateurs : pas une deuxième fois dans « Autres appareils ».
  const plugs = $derived(live.filter((d) => d.kind === "plug" || d.kind === "boiler-plug"));
  // Les lumières réglables ont leur carte (marche / arrêt, luminosité, teintes) ; les autres restent dans la liste.
  const lights = $derived(live.filter((d) => d.kind === "light" && d.controls?.light));
  // Les volets pilotables ont leur carte (monter, stop, descendre, ouverture partielle).
  const covers = $derived(live.filter((d) => d.kind === "cover" && d.controls?.cover));
  /** Porte de garage à impulsion : sa carte « Actionner la porte ». */
  const gates = $derived(live.filter((d) => d.kind === "gate" && d.controls?.pulse));
  /** Boutons sans fil de la pièce : avec une porte, ils s'affichent dans sa carte (sa télécommande). */
  const remotes = $derived(gates.length ? live.filter((d) => d.kind === "button") : []);
  /** Capteurs de présence ou d'ambiance : une carte (présence, température, humidité, luminosité). */
  const sensors = $derived(live.filter((d) => (d.kind === "motion" || d.kind === "sensor") && d.id !== refId));
  /** La chaudière lue par son port de service : sa carte en direct. */
  const boilers = $derived(live.filter((d) => d.kind === "boiler"));
  const others = $derived(live.filter((d) => d.kind !== "trv" && d.kind !== "thermostat" && d.kind !== "camera" && d.kind !== "plug" && d.kind !== "boiler-plug" && d.kind !== "boiler" && d.id !== refId && !lights.includes(d) && !covers.includes(d) && !gates.includes(d) && !remotes.includes(d) && !sensors.includes(d)));
  const refDevice = $derived(refId ? app.devices.find((d) => d.id === refId) : undefined);

  /* ---------- Les cartes de la pièce, et leur ordre ---------- */
  type Card = { d: Device; type: "light" | "plug" | "cover" | "gate" | "sensor" | "camera" | "boiler" | "other" };
  /** Cadenas ouvert : on range les cartes (elles ne commandent plus rien), au lieu de s'en servir. */
  let arranging = $state(false);
  let cardOrder = $state<string[] | null>(null);
  const cards = $derived.by(() => {
    // Sans rangement à la main : lampes, prises, volets, capteurs, caméras.
    const byType: Card[] = [
      ...boilers.map((d) => ({ d, type: "boiler" as const })),
      ...lights.map((d) => ({ d, type: "light" as const })),
      ...plugs.map((d) => ({ d, type: "plug" as const })),
      ...gates.map((d) => ({ d, type: "gate" as const })),
      ...covers.map((d) => ({ d, type: "cover" as const })),
      ...sensors.map((d) => ({ d, type: "sensor" as const })),
      ...cams.map((d) => ({ d, type: "camera" as const })),
      ...others.map((d) => ({ d, type: "other" as const })),
    ];
    const ranked = byType.some((c) => c.d.sort !== undefined) ? [...byType].sort((a, b) => (a.d.sort ?? 1e9) - (b.d.sort ?? 1e9)) : byType;
    return arranged(ranked, cardOrder, (c) => c.d.id);
  });
  /** Les tuiles compactes (tout sauf les caméras, qui gardent leur grande image). */
  const tiles = $derived(cards.filter((c) => c.type !== "camera"));
  const camCards = $derived(cards.filter((c) => c.type === "camera"));
  /** Largeur de la grille : sert à répartir les tuiles en lignes pleines (4 tuiles font 2 + 2, pas 3 + 1). */
  let cardsWidth = $state(0);
  const cardCols = $derived(balancedColumns(tiles.length, cardsWidth, 230, 12));
  /** L'appareil dont on a ouvert le réglage complet (toucher sa tuile). */
  let openId = $state<string | null>(null);
  const opened = $derived(openId ? (cards.find((c) => c.d.id === openId) ?? null) : null);
  let sheetOpen = $state(false);
  /** Le radiateur dont on a ouvert le réglage complet (cadran, modes, piles). */
  let openHeaterId = $state<string | null>(null);
  let heatWidth = $state(0);
  const heatCols = $derived(balancedColumns(heaters.length + (heat && sensor ? 1 : 0), heatWidth, 230, 12));
  let heaterOpen = $state(false);
  const openedHeater = $derived(openHeaterId ? (heaters.find((d) => d.id === openHeaterId) ?? null) : null);
  $effect(() => {
    if (!sheetOpen) openId = null;
  });
  function openCard(c: Card) {
    // Sans réglage à montrer ici (détecteur d'ouverture, répéteur…), la tuile ouvre la fiche de l'appareil.
    if (c.type === "other") return void (location.hash = `#/appareils/${c.d.id}`);
    openId = c.d.id;
    sheetOpen = true;
  }
  async function saveCards() {
    try {
      await put("/api/layout", { devices: cards.map((c) => c.d.id) });
      await Promise.all([loadDevices(), load(), loadHome()]);
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      cardOrder = null;
    }
  }
  /** Radiateur piloté en tout ou rien par la sonde : la température voulue et l'état ouvert / fermé. */
  function pilotOf(deviceId: string) {
    const cal = heat?.calibration;
    const v = cal?.valves.find((x) => x.deviceId === deviceId);
    // Pièce sans programme : − / + change sa consigne (sauf en Absent / Hors-gel, où c'est une dérogation).
    const manual = !heat?.programId && (heat?.target?.source === "manual" || heat?.target?.source === "override");
    return cal && cal.wanted !== null && v?.state ? { room: id, wanted: cal.wanted, state: v.state, manual } : null;
  }
  /** Lumières et prises de la pièce, vues en direct : ce qui est allumé donne sa couleur à l'en-tête. */
  const glance = $derived(live.map((d) => ({ icon: d.kind === "light" ? "light" : d.kind === "plug" ? "plug" : "other", on: d.readings?.on === true, offline: /dead/i.test(d.status ?? ""), steady: d.critical })));
  const lit = $derived(glance.some((g) => switchable(g) && g.on));
  const present = $derived(live.some((d) => d.readings?.motion === 8 || d.readings?.motion === true || d.readings?.occupancy === true));
  /** Les niveaux de la maison, pour ranger la pièce (réglés dans Réglages → Maison et pièces). */
  const floorNames = $derived(levels(app.home?.rooms ?? [], app.home?.floors).map((l) => l.name).filter(Boolean));

  function openEdit() {
    if (!data) return;
    form = { name: data.room.name, floor: data.room.floor ?? "", icon: data.room.icon ?? "" };
    editing = true;
  }
  async function save() {
    try {
      await patch(`/api/rooms/${id}`, { name: form.name, floor: form.floor || null, icon: form.icon || null });
      editing = false;
      toast(tr("Pièce enregistrée"), "ok");
      await Promise.all([load(), loadHome()]);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
</script>

<a class="back" href="#/"><ArrowLeft size={18} /> {tr("Maison")}</a>
{#if !data}
  <p class="muted">{tr("Chargement…")}</p>
{:else}
  {@const r = data.room}
  <header class="head" class:lit style:--c={r.temperature !== null ? thermal(r.temperature) : lit ? "var(--glow)" : "var(--accent)"}>
    <Art3D src={roomArt(r.name, r.icon)} size={64} label={r.name} />
    <div class="grow">
      <h1>{r.name}</h1>
      <p class="muted">
        {[r.floor, tr("{n} appareil{v}", { n: r.devices, v: r.devices > 1 ? "s" : "" }), r.temperatureAt ? tr("mesuré {temperatureAt}", { temperatureAt: ago(r.temperatureAt) }) : null].filter(Boolean).join(" · ")}
        {#if present}<span class="chip here"><i aria-hidden="true"></i> {tr("présence")}</span>{/if}
        {#if lit}<span class="chip glow">{litSummary(glance)}</span>{/if}
      </p>
    </div>
    {#if r.temperature !== null}<span class="temp num">{deg(r.temperature)}</span>{/if}
    <button class="btn small" onclick={openEdit}><Pencil /> {tr("Modifier")}</button>
  </header>

  <!-- Les appareils de la pièce : une seule grille, des cartes de même largeur, de gauche à droite. Puis chauffage, programmation, historique. -->
  {#if cards.length}
    <section class="act">
      <div class="section-head bar">
        <h2>{tr("Appareils")}</h2>
        {#if isAdmin() && cards.length > 1}
          <button class="btn small lock" class:primary={arranging} aria-pressed={arranging} onclick={() => (arranging = !arranging)} title={arranging ? tr("Verrouiller la page") : tr("Déverrouiller pour choisir l'ordre des cartes")}>
            {#if arranging}<LockOpen /> {tr("Terminé")}{:else}<Lock /> {tr("Réorganiser")}{/if}
          </button>
        {/if}
      </div>
      {#if arranging}<p class="how"><GripVertical size={16} /> {tr("Fais glisser les cartes pour choisir leur ordre : la première sera en haut à gauche.")}</p>{/if}
      {#if tiles.length}
        <div class="cards" class:arranging bind:clientWidth={cardsWidth} style:--cols={cardCols} use:sortable={{ enabled: arranging, item: ".cell", onmove: (ids) => (cardOrder = [...ids, ...camCards.map((c) => c.d.id)]), ondrop: () => void saveCards() }}>
          {#each tiles as c (c.d.id)}
            <div class="cell" data-sort={c.d.id} animate:flip={{ duration: 180 }}><DeviceTile device={c.d} {arranging} onopen={() => openCard(c)} /></div>
          {/each}
        </div>
      {/if}
      {#if camCards.length}
        <div class="cams">
          {#each camCards as c (c.d.id)}
            {@const d = c.d}
            {#if d.integration === "wifi"}<TuyaCamera id={d.id} name={d.name} compact />{:else}<CameraView id={d.id} name={d.name} />{/if}
          {/each}
        </div>
      {/if}
    </section>
  {/if}

  {#if heaters.length}
    <section>
      <h2 class="section-head">{tr("Chauffage")}</h2>
      <div class="cards heat-tiles" bind:clientWidth={heatWidth} style:--cols={heatCols}>
        {#if heat && sensor}
          <div class="cell"><RoomSensor room={id} view={heat} settings={sensor.settings} candidates={sensor.candidates} device={refDevice} onsaved={onSensorSaved} /></div>
        {/if}
        {#each heaters as d (d.id)}
          <div class="cell">
            <DeviceTile device={d} onopen={() => ((openHeaterId = d.id), (heaterOpen = true))}>
              {#snippet extra()}<HeatControl device={d} pilot={pilotOf(d.id)} onpilot={() => (app.tick++, void load())} compact />{/snippet}
            </DeviceTile>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if heaters.length}
    <RoomPlanning room={id} />
  {/if}

  {#if data.history}
    <section class="panel chart-panel">
      <div class="section-head">
        <h2>{tr("Historique")}</h2>
        <Segmented label={tr("Période")} value={range} onchange={(v) => (range = v)} options={[{ value: "6h", label: "6 h" }, { value: "24h", label: "24 h" }, { value: "7d", label: tr("Semaine") }, { value: "30d", label: tr("Mois") }]} />
      </div>
      {#if data.history.temperature.length}
        <Chart height={300} label={tr("Température de la pièce")} option={temperatureOption(data.history, { range })} />
        <p class="help">{tr("Trait coloré : température de la pièce. Pointillés : consigne. En gris : dehors. Fond orangé : chaudière en chauffe.")}</p>
      {:else}
        <p class="muted empty">{tr("Pas encore d'historique sur cette période.")}</p>
      {/if}
    </section>
  {/if}

  <Sheet bind:open={editing} title={tr("Modifier la pièce")}>
    <form class="form" onsubmit={(e) => (e.preventDefault(), save())}>
      <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={form.name} maxlength="60" required /></label>
      <label class="field">
        <span>{tr("Niveau")}</span>
        <select class="input" bind:value={form.floor}>
          <option value="">{tr("Sans niveau")}</option>
          {#each floorNames as n (n)}<option value={n}>{n}</option>{/each}
        </select>
      </label>
      <p class="help">{tr("Les niveaux se créent dans")} <a href="#/reglages?onglet=maison">{tr("Réglages → Maison et pièces")}</a>.</p>
      <div class="field">
        <span>{tr("Icône")}</span>
        <div class="icons">
          {#each Object.entries(ICONS) as [k, I] (k)}
            <button type="button" class="icn" aria-pressed={form.icon === k} onclick={() => (form.icon = k as IconName)} aria-label={k}><I size={20} /></button>
          {/each}
        </div>
      </div>
      <button class="btn primary" type="submit">{tr("Enregistrer")}</button>
    </form>
  </Sheet>

  <Sheet bind:open={heaterOpen} title={openedHeater?.name ?? ""}>
    {#if openedHeater}{@render heaterPanel(openedHeater)}{/if}
  </Sheet>

  <Sheet bind:open={sheetOpen} title={opened?.d.name ?? ""}>
    {#if opened}
      {@const d = opened.d}
      {@const off = /dead/i.test(d.status ?? "")}
      <div class="detail">
        {#if opened.type === "light"}
          {#if d.controls?.light?.kelvin || d.controls?.light?.brightness}<LightControl device={d} card disabled={off} />{:else}<LightControl device={d} compact disabled={off} />{/if}
        {:else if opened.type === "plug"}
          <PlugCard device={d} />
        {:else if opened.type === "boiler"}
          <BoilerLive device={d} />
        {:else if opened.type === "gate"}
          <GateControl device={d} {remotes} disabled={off} />
        {:else if opened.type === "cover"}
          <CoverControl device={d} disabled={off} />
        {:else}
          <SensorCard device={d} />
        {/if}
        <a class="btn small more" href="#/appareils/{d.id}" onclick={() => (sheetOpen = false)}>{tr("Fiche de l'appareil")} <ChevronRight size={16} /></a>
      </div>
    {/if}
  </Sheet>
{/if}


{#snippet heaterPanel(d: Device)}
  {@const batts = batteries(d)}
  {@const charge = chargeState(d)}
  {@const link = sensorLink(d)}
  {@const trend = trendArrow(d)}
  {@const A = deviceArt(d)}
  <div class="panel heater">
    <div class="hh with-ic">
      <Art3D src={A.src} state={A.state} size={44} />
      <span class="names"><a href="#/appareils/{d.id}"><b>{d.name}</b></a>{#if d.model && d.model !== d.name}<span class="faint">{d.model}</span>{/if}</span>
      {#if batts.length || charge === "charging" || charge === "full" || link !== null}
        <span class="batts">
          {#if charge === "charging"}<span class="pill charging"><BatteryCharging size={15} /> {tr("En charge")}</span>{:else if charge === "full"}<span class="batt"><BatteryCharging size={15} /> {tr("Chargée")}</span>{/if}
          {#each batts as b (b.label)}
            {@const B = b.value < BATTERY_ALERT ? BatteryWarning : b.value < 60 ? BatteryMedium : BatteryFull}
            <span class={b.value < BATTERY_ALERT ? "batt-alert" : "batt"}>
              <B size={15} /> {b.label} <b>{b.value} %</b>
              {#if b.label === "Batterie" && trend}
                {@const T = trend === "up" ? TrendingUp : TrendingDown}
                <span class="trend {trend}" title={tr("{v} % depuis {t}", { v: `${(d.batteryTrend?.delta ?? 0) > 0 ? "+" : ""}${d.batteryTrend?.delta}`, t: new Date(d.batteryTrend?.from ?? 0).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })}><T size={14} /></span>
              {/if}
            </span>
          {/each}
          {#if link === true}<span class="batt ok"><Radio size={15} /> {tr("Capteur connecté")}</span>{:else if link === false}<span class="batt-alert"><Unplug size={15} /> {tr("Capteur non connecté")}</span>{/if}
        </span>
      {/if}
    </div>
    <HeatControl device={d} pilot={pilotOf(d.id)} onpilot={() => (app.tick++, void load())} />
  </div>
{/snippet}

<style>
  .back {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    text-decoration: none;
    color: var(--ink-2);
    font-weight: 700;
    margin-bottom: 14px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 20px;
    flex-wrap: wrap;
  }
  .head {
    --glow: #f0a020;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: 6px;
    padding: 2px 9px;
    border-radius: 999px;
    font-size: 0.8rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .chip.here {
    background: var(--moss-soft);
    color: var(--moss);
  }
  .chip.here i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--moss);
    animation: breathe 2s ease-out infinite;
  }
  @keyframes breathe {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--moss) 60%, transparent);
    }
    100% {
      box-shadow: 0 0 0 8px transparent;
    }
  }
  .chip.glow {
    background: color-mix(in srgb, var(--glow) 22%, transparent);
    color: color-mix(in srgb, var(--glow) 70%, var(--ink));
  }
  .grow {
    flex: 1;
    min-width: 180px;
  }
  .temp {
    font-size: 3rem;
    font-weight: 700;
    color: var(--c);
  }
  section {
    margin-bottom: 24px;
  }
  .chart-panel {
    padding: 18px 18px 10px;
  }
  .empty {
    padding: 40px 0;
    text-align: center;
  }
  /* 4 à 5 cartes par ligne sur un écran large ; la sonde garde ses réglages dans une fenêtre à part */
  .act {
    display: grid;
    gap: 14px;
  }
  .act > .section-head {
    margin-bottom: 0;
  }
  /* Lampes, prises, volets, capteurs, caméras : une seule grille. Même largeur pour toutes les cartes, même
     hauteur sur une ligne, et elles se suivent de gauche à droite. */
  .cards {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: stretch;
  }
  /* Chaque ligne est pleine : les cartes de la dernière s'élargissent pour finir le rectangle (sans devenir
     démesurées quand il n'y en a qu'une ou deux sur un grand écran). */
  .cell {
    display: grid;
    flex: 1 1 calc((100% - (var(--cols, 3) - 1) * 12px) / var(--cols, 3));
    min-width: 0;
    max-width: 460px;
  }
  .cell > :global(*) {
    min-width: 0;
  }
  .section-head.bar {
    align-items: center;
  }
  .section-head.bar h2 {
    margin: 0;
  }
  .lock:not(.primary) {
    color: var(--ink-2);
    background: transparent;
    border-color: transparent;
  }
  .lock:not(.primary):hover {
    color: var(--ink);
    background: var(--panel);
    border-color: var(--line);
  }
  .how {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 8px 14px;
    border-radius: var(--r-m);
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    font-size: 0.9rem;
    font-weight: 600;
  }
  /* Rangement : les cartes se saisissent, elles ne commandent plus rien. */
  .cards.arranging .cell {
    cursor: grab;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    border-radius: var(--r-l);
    outline: 2px dashed var(--line-2);
    outline-offset: 2px;
  }
  .cards.arranging .cell :global(*) {
    pointer-events: none;
  }
  /* Les caméras gardent leur grande image, sous les tuiles. */
  .cams {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr));
    gap: 14px;
    margin-top: 14px;
  }
  .detail {
    display: grid;
    gap: 16px;
  }
  .detail .more {
    justify-self: start;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .hh.with-ic {
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 10px;
  }
  .hh.with-ic .batts {
    grid-column: 1 / -1;
  }
  .names {
    display: grid;
    gap: 1px;
    min-width: 0;
  }
  /* Toutes les cartes d'une ligne ont la même hauteur : l'en-tête en haut, le contenu prend le reste */
  .heater {
    container-type: inline-size;
    padding: 16px 18px;
    display: grid;
    grid-template-rows: auto 1fr;
    gap: 8px;
  }
  .hh {
    display: grid;
    gap: 2px;
  }
  .hh .faint {
    font-size: 0.82rem;
  }
  .batts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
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
  .batt.ok {
    color: var(--moss);
  }
  .trend {
    display: inline-flex;
  }
  .trend.up {
    color: var(--moss);
  }
  .trend.down {
    color: var(--ink-3);
  }
  .batts .batt-alert b {
    color: #fff;
  }
  .hh a {
    text-decoration: none;
  }
  .row {
    text-decoration: none;
  }
  .form {
    display: grid;
    gap: 14px;
  }
  .icons {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .icn {
    width: 42px;
    height: 42px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel);
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  .icn[aria-pressed="true"] {
    border-color: var(--ink);
    background: var(--bg-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .chip.here i {
      animation: none;
    }
  }
  @media (max-width: 640px) {
    .cell {
      max-width: none;
    }
    .temp {
      font-size: 2.2rem;
    }
  }
</style>
