<script lang="ts">
  import Art3D from "../components/Art3D.svelte";
  import { deviceArt } from "../lib/art";
  import { tr, locale } from "../lib/i18n";
  import { roomLabel } from "../lib/layout";
  import { ArrowLeft, BatteryCharging, ChevronRight, Pencil, Unplug, Power, Trash } from "@lucide/svelte";
  import Chart from "../components/Chart.svelte";
  import HeatControl from "../components/HeatControl.svelte";
  import CoverControl from "../components/CoverControl.svelte";
  import CoverMoves from "../components/CoverMoves.svelte";
  import ShutterIcon from "../components/ShutterIcon.svelte";
  import GateControl from "../components/GateControl.svelte";
  import LightControl from "../components/LightControl.svelte";
  import Segmented from "../components/Segmented.svelte";
  import Sheet from "../components/Sheet.svelte";
  import Toggle from "../components/Toggle.svelte";
  import TuyaCamera from "../components/TuyaCamera.svelte";
  import BoilerLive from "../components/BoilerLive.svelte";
  import { ApiError, del, get, patch, post } from "../lib/api";
  import { batteryOption, seriesOption, temperatureOption } from "../lib/charts";
  import { startsLate } from "../lib/range";
  import { chargeState, chargingBands, sensorLink } from "../lib/battery";
  import { ago, dateTime, deg } from "../lib/format";
  import { sourceLabel } from "../lib/automation";
  import { kindIcon } from "../lib/icons";
  import { go } from "../lib/router.svelte";
  import { app, isAdmin, loadAll, toast } from "../lib/state.svelte";
  import type { Device, Entity } from "../lib/types";

  let { id }: { id: string } = $props();
  const d = $derived(app.devices.find((x) => x.id === id) ?? null);
  const room = $derived(app.home?.rooms.find((r) => r.id === d?.room));
  const isHeat = $derived(d?.kind === "trv" || d?.kind === "thermostat");
  const charted = $derived((d?.entities ?? []).filter((e) => e.enabled && (e.type === "number" || e.type === "boolean") && e.category !== "config" && e.key !== "charging"));
  const charge = $derived(d ? chargeState(d) : null);
  let key = $state<string | null>(null);
  let range = $state<"24h" | "7d" | "30d">("24h");
  let hist = $state<Array<[number, number]>>([]);
  let setpoints = $state<Array<[number, number]>>([]);
  let charging = $state<Array<[number, number]>>([]);
  let editing = $state(false);
  /** Taille du dessin d'un volet : « » mesurée, une forme choisie, ou « like:<id> » comme un autre volet. */
  let form = $state({ name: "", room: "", kind: "", critical: false, size: "" });
  let confirmDelete = $state(false);
  let confirmPower = $state(false);
  let busy = $state(false);
  let showAll = $state(false);

  $effect(() => {
    if (!key && charted.length) key = charted.find((e) => e.key === "temperature")?.key ?? charted.find((e) => e.key === "powerW")?.key ?? charted[0]!.key;
  });
  $effect(() => {
    if (!d || !key) return;
    const k = key;
    void app.tick;
    get<{ points: Array<[number, number]> }>(`/api/devices/${d.id}/history?key=${k}&range=${range}`).then((r) => (hist = r.points)).catch(() => (hist = []));
    if (k === "temperature") get<{ points: Array<[number, number]> }>(`/api/devices/${d.id}/history?key=setpoint&range=${range}`).then((r) => (setpoints = r.points)).catch(() => (setpoints = []));
    if (k === "battery" && typeof d.readings.charging === "number") get<{ points: Array<[number, number]> }>(`/api/devices/${d.id}/history?key=charging&range=${range}`).then((r) => (charging = r.points)).catch(() => (charging = []));
  });

  const fmtVal = (e: Entity) => {
    if (e.value === null || e.value === undefined) return "–";
    if (e.states && (typeof e.value === "number" || typeof e.value === "string")) return e.states[String(e.value)] ?? String(e.value);
    if (typeof e.value === "boolean") return e.value ? tr("oui") : tr("non");
    if (typeof e.value === "number") return `${e.value.toLocaleString(locale, { maximumFractionDigits: 2 })}${e.unit ? ` ${e.unit}` : ""}`;
    return String(e.value);
  };
  const otherCovers = $derived(app.devices.filter((x) => x.kind === "cover" && x.id !== d?.id));
  const SHAPE_LABEL = { door: tr("Porte-fenêtre"), window: tr("Fenêtre"), small: tr("Petite fenêtre (WC, lucarne)") } as const;
  const CAT: Record<string, string> = { primary: tr("Essentiel"), control: tr("Commandes"), sensor: tr("Mesures"), diagnostic: tr("Diagnostic"), config: tr("Paramètres de l'appareil") };
  const cats = $derived.by(() => {
    const m = new Map<string, Entity[]>();
    for (const e of d?.entities ?? []) if (showAll || e.category !== "config") m.set(e.category, [...(m.get(e.category) ?? []), e]);
    return [...m.entries()];
  });

  async function toggleEntity(e: Entity, enabled: boolean) {
    try {
      await patch(`/api/devices/${d!.id}/entities/${encodeURIComponent(e.key)}`, { enabled });
      e.enabled = enabled;
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  async function power(value: boolean) {
    busy = true;
    try {
      await post(`/api/devices/${d!.id}/command`, { action: "power", value, confirm: confirmPower });
      toast(value ? tr("Allumée") : tr("Coupée"), "ok");
      confirmPower = false;
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        confirmPower = true;
        toast(err.message, "info", 6000);
      } else toast((err as Error).message, "error");
    } finally {
      busy = false;
    }
  }

  function openEdit() {
    form = { name: d!.name, room: d!.room, kind: d!.kind, critical: d!.critical, size: d!.opening ?? (d!.coverLike ? `like:${d!.coverLike}` : "") };
    editing = true;
  }
  async function save() {
    try {
      const { size, ...rest } = form;
      const like = size.startsWith("like:") ? size.slice(5) : null;
      const opening = size === "door" || size === "window" || size === "small" ? size : null;
      await patch(`/api/devices/${d!.id}`, form.kind === "cover" ? { ...rest, opening, coverLike: like } : rest);
      editing = false;
      toast(tr("Appareil enregistré"), "ok");
      await loadAll();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }
  async function remove() {
    if (!confirmDelete) return (confirmDelete = true);
    try {
      await del(`/api/devices/${d!.id}`);
      toast(tr("Appareil retiré de NeoHome"), "ok");
      await loadAll();
      go("/appareils");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }
  const KINDS: Record<string, string> = { trv: tr("Vanne thermostatique"), thermostat: tr("Thermostat"), "boiler-plug": tr("Prise chaudière"), plug: tr("Prise"), switch: tr("Interrupteur"), light: tr("Éclairage"), cover: tr("Volet roulant"), gate: tr("Porte de garage"), button: tr("Bouton sans fil"), sensor: tr("Capteur"), contact: tr("Ouverture"), motion: tr("Mouvement"), leak: tr("Fuite d'eau"), smoke: tr("Fumée"), repeater: tr("Répéteur"), controller: tr("Contrôleur"), camera: tr("Caméra"), meter: tr("Compteur électrique"), "ev-charger": tr("Borne de recharge"), "home-battery": tr("Batterie solaire"), boiler: tr("Chaudière"), other: tr("Autre") };
</script>

<a class="back" href={room ? `#/pieces/${room.id}` : "#/appareils"}><ArrowLeft size={18} /> {room?.name ?? tr("Appareils")}</a>
{#if !d}
  <p class="muted">{tr("Appareil introuvable.")}</p>
{:else}
  {@const A = deviceArt(d)}
  {@const dead = /dead/i.test(d.status ?? "")}
  <!-- Zigbee, Wi-Fi… n'annoncent pas d'état : un message reçu depuis moins de 2 h vaut « en ligne » (le délai de l'alerte « sonde muette »). -->
  {@const fresh = d.lastSeen !== null && (void app.tick, Date.now() - d.lastSeen < 2 * 3600e3)}
  <header class="head">
    {#if d.kind === "cover"}<ShutterIcon device={d} size={60} />{:else}<Art3D src={A.src} state={A.state} size={60} />{/if}
    <div class="grow">
      <h1>{d.name}</h1>
      <p class="muted">{KINDS[d.kind] ?? d.kind}{d.model && d.model !== d.name ? ` · ${d.model}` : ""}</p>
    </div>
    {#if charge === "charging"}<span class="pill charging"><BatteryCharging size={15} /> {tr("En charge")}{typeof d.readings.battery === "number" ? ` · ${d.readings.battery} %` : ""}</span>{:else if charge === "full"}<span class="pill ok"><BatteryCharging size={15} /> {tr("Chargée")}</span>{/if}
    {#if sensorLink(d) === false}<span class="batt-alert"><Unplug size={14} /> {tr("Capteur non connecté")}</span>{/if}
    <span class="pill {dead ? 'bad' : d.status || fresh ? 'ok' : ''}">{dead ? tr("Ne répond pas") : d.status || fresh ? tr("En ligne") : d.lastSeen ? tr("Vu {ago}", { ago: ago(d.lastSeen) }) : tr("État inconnu")}</span>
    <button class="btn small" onclick={openEdit}><Pencil /> {tr("Modifier")}</button>
  </header>

  <div class="layout">
    <div class="main">
      {#if isHeat}
        <section class="panel pad" style="container-type: inline-size"><HeatControl device={d} /></section>
      {:else if d.kind === "camera" && d.integration === "wifi"}
        <section class="panel pad"><TuyaCamera id={d.id} name={d.name} /></section>
      {:else if d.kind === "boiler"}
        <section class="panel pad"><BoilerLive device={d} /></section>
      {:else if d.controls.light}
        <section class="panel pad"><LightControl device={d} disabled={dead} /></section>
      {:else if d.controls.cover}
        <section class="panel pad"><CoverControl device={d} disabled={dead} /></section>
        <CoverMoves id={d.id} />
      {:else if d.controls.pulse}
        <section class="panel pad"><GateControl device={d} disabled={dead} /></section>
      {:else if d.controls.power}
        <section class="panel pad power">
          <Power size={28} />
          <div class="grow">
            <h2>{d.readings.on === true ? tr("Allumée") : d.readings.on === false ? tr("Coupée") : tr("État inconnu")}</h2>
            {#if typeof d.readings.powerW === "number"}<p class="muted">{tr("{powerW} W en ce moment", { powerW: Math.round(d.readings.powerW) })}</p>{/if}
          </div>
          {#if confirmPower}
            <button class="btn danger confirm" disabled={busy} onclick={() => power(false)}>{tr("Confirmer la coupure")}</button>
            <button class="btn" onclick={() => (confirmPower = false)}>{tr("Annuler")}</button>
          {:else}
            <Toggle label={tr("Marche / arrêt")} checked={d.readings.on === true} disabled={busy || dead} onchange={(v) => power(v)} />
          {/if}
        </section>
      {/if}

      {#if charted.length}
        <section class="panel pad">
          <div class="section-head wrap">
            <div class="keys">
              {#each charted as e (e.key)}<button class="chip" aria-pressed={key === e.key} onclick={() => (key = e.key)}>{e.label}</button>{/each}
            </div>
            <Segmented label={tr("Période")} value={range} onchange={(v) => (range = v)} options={[{ value: "24h", label: "24 h" }, { value: "7d", label: tr("Semaine") }, { value: "30d", label: tr("Mois") }]} />
          </div>
          {#if hist.length}
            {@const e = charted.find((x) => x.key === key)}
            {@const late = startsLate(hist, range)}
            {#if key === "battery" && typeof d.readings.charging === "number"}
              <Chart height={240} label={tr("Historique de la batterie et des charges")} option={batteryOption(hist, chargingBands(charging, Date.now()), { range, name: e?.label ?? tr("Batterie") })} />
            {:else if key === "temperature"}
              <Chart height={260} label={tr("Historique de la température")} option={temperatureOption({ temperature: hist, setpoint: setpoints }, { range })} />
            {:else}
              <Chart height={240} label={tr("Historique")} option={seriesOption(hist, { unit: e?.unit, step: e?.type === "boolean", range, name: e?.label ?? "", color: key === "powerW" ? "#FF6B2C" : undefined })} />
            {/if}
            {#if late}<p class="muted since">{tr("Sur cette période, les relevés commencent {late} : la courbe s'allongera avec le temps.", { late: dateTime(late) })}</p>{/if}
          {:else}
            <p class="muted empty">{tr("Pas encore d'historique pour cette valeur.")}</p>
          {/if}
        </section>
      {/if}
    </div>

    <aside>
      <section>
        <div class="section-head"><h2>{tr("Ce que NeoHome affiche")}</h2><button class="btn ghost small" onclick={() => (showAll = !showAll)}>{showAll ? tr("Masquer les paramètres") : tr("Tout voir")}</button></div>
        <p class="help intro">{tr("Décoche ce qui ne t'intéresse pas : la valeur disparaît des écrans et des graphiques, l'appareil continue de l'envoyer.")}</p>
        {#each cats as [cat, ents] (cat)}
          <h3 class="cat">{CAT[cat] ?? cat}</h3>
          <div class="list">
            {#each ents as e (e.key)}
              <div class="row ent" class:off={!e.enabled}>
                <div class="grow"><div class="title">{e.label}</div><div class="sub">{fmtVal(e)}{e.time ? ` · ${ago(e.time)}` : ""}</div></div>
                <Toggle label={tr("Afficher {label}", { label: e.label })} checked={e.enabled} onchange={(v) => toggleEntity(e, v)} />
              </div>
            {/each}
          </div>
        {/each}
      </section>

      <section>
        <h2 class="section-head">{tr("Infos")}</h2>
        <div class="list">
          <div class="row"><div class="grow">{tr("Dernier message")}</div><b>{ago(d.lastSeen)}</b></div>
          {#if typeof d.readings.battery === "number"}<div class="row"><div class="grow">{tr("Pile")}</div><b>{d.readings.battery} %</b></div>{/if}
          {#if d.profile}<div class="row"><div class="grow">{tr("Modèle reconnu")}</div><b>{d.profile.label}</b></div>{/if}
        </div>
        {#if d.profile?.notes.length}<ul class="notes">{#each d.profile.notes as n (n)}<li>{n}</li>{/each}</ul>{/if}
        {#if isAdmin()}
          <a class="adv" href={`#/appareils/${d.id}/avance`}>
            <span class="grow"><b>{tr("Avancé")}</b><span class="faint">{tr("Tous les paramètres connus de cet appareil")}</span></span>
            <ChevronRight size={18} />
          </a>
        {/if}
      </section>
    </aside>
  </div>

  <Sheet bind:open={editing} title={tr("Modifier l'appareil")}>
    <form class="form" onsubmit={(e) => (e.preventDefault(), save())}>
      <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={form.name} maxlength="80" required /></label>
      <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={form.room}>{#each app.home?.rooms ?? [] as r (r.id)}<option value={r.id}>{roomLabel(r)}</option>{/each}</select></label>
      <label class="field"><span>{tr("Type")}</span><select class="input" bind:value={form.kind}>{#each Object.entries(KINDS) as [k, l] (k)}<option value={k}>{l}</option>{/each}</select></label>
      {#if form.kind === "cover"}
        <label class="field">
          <span>{tr("Taille du dessin")}</span>
          <select class="input" bind:value={form.size}>
            <option value="">{tr("Automatique : d'après son temps de course")}</option>
            <option value="door">{SHAPE_LABEL.door}</option>
            <option value="window">{SHAPE_LABEL.window}</option>
            <option value="small">{SHAPE_LABEL.small}</option>
            {#each otherCovers as o (o.id)}
              <option value="like:{o.id}">{tr("Comme {name}", { name: sourceLabel({ name: o.name, room: app.home?.rooms.find((r) => r.id === o.room)?.name ?? o.room }) })}</option>
            {/each}
          </select>
          <p class="help">{tr("Les moteurs tournent tous à la même vitesse : plus un volet met de temps, plus sa fenêtre est haute. « Comme… » sert quand un moteur est lent ou saccadé.")}</p>
        </label>
      {/if}
      {#if d.controls?.power}
        <div class="field">
          <div class="crit"><span>{tr("Demander une confirmation avant de couper")}</span><Toggle label={tr("Demander une confirmation avant de couper")} checked={form.critical} onchange={(v) => (form.critical = v)} /></div>
          <p class="help">{tr("Pour un appareil qui ne doit pas s'éteindre par erreur (chaudière, PC…) : OFF demande alors de confirmer.")}</p>
        </div>
      {/if}
      <div class="edit-actions">
        <button class="btn danger" class:confirm={confirmDelete} type="button" onclick={remove}><Trash /> {confirmDelete ? tr("Confirmer le retrait") : tr("Retirer de NeoHome")}</button>
        <button class="btn primary" type="submit">{tr("Enregistrer")}</button>
      </div>
      <p class="help">{tr("L'appareil reste appairé : pour le sortir complètement, passe par Réseau.")}</p>
    </form>
  </Sheet>
{/if}

<style>
  .adv {
    margin-top: 12px;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 14px;
    border: 1px solid var(--line, rgba(255, 255, 255, 0.12));
    text-decoration: none;
    color: inherit;
  }
  .adv .grow {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .adv .faint {
    font-size: 13px;
  }
  .crit {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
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
    gap: 14px;
    margin-bottom: 20px;
    flex-wrap: wrap;
  }
  /* Téléphone : le nom garde sa ligne, l'état et « Modifier » passent dessous. */
  @media (max-width: 560px) {
    .head .grow {
      flex-basis: calc(100% - 70px);
    }
    .head h1 {
      font-size: 1.5rem;
    }
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(300px, 1fr);
    gap: 20px;
    align-items: start;
  }
  .main {
    display: grid;
    gap: 16px;
  }
  .pad {
    padding: 18px;
  }
  .power {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
  }
  .wrap {
    flex-wrap: wrap;
  }
  .keys {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip {
    border: 1px solid var(--line-2);
    background: var(--panel);
    border-radius: 999px;
    padding: 5px 12px;
    font-weight: 700;
    font-size: 0.86rem;
    cursor: pointer;
  }
  .chip[aria-pressed="true"] {
    background: var(--ink);
    color: var(--bg);
    border-color: var(--ink);
  }
  .empty {
    padding: 36px 0;
    text-align: center;
  }
  .since {
    margin: 6px 0 0;
    font-size: 0.82rem;
  }
  aside section {
    margin-bottom: 22px;
  }
  .intro {
    margin: -4px 0 10px;
  }
  .cat {
    font-size: 0.9rem;
    color: var(--ink-2);
    margin: 14px 0 8px;
  }
  .ent.off .title {
    color: var(--ink-3);
  }
  .notes {
    margin: 10px 0 0;
    padding-left: 18px;
    color: var(--ink-2);
    font-size: 0.9rem;
    display: grid;
    gap: 4px;
  }
  .form {
    display: grid;
    gap: 14px;
  }
  .edit-actions {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  @media (max-width: 980px) {
    .layout {
      grid-template-columns: 1fr;
    }
  }
</style>
