<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import ZigbeeNetworkPicker from "./ZigbeeNetworkPicker.svelte";
  import { defaultNet, netName, type ZigbeeNet } from "../lib/zigbee";
  import { roomLabel } from "../lib/layout";
  import { BatteryMedium, CirclePlus, Radio, Trash } from "@lucide/svelte";
  import { untrack } from "svelte";
  import { del, get, post } from "../lib/api";
  import { ago } from "../lib/format";
  import { kindIcon } from "../lib/icons";
  import { app, loadAll, toast } from "../lib/state.svelte";

  type ZDev = {
    ieee: string;
    name: string;
    type: string;
    model: string | null;
    vendor: string | null;
    description: string | null;
    supported: boolean;
    interviewing: boolean;
    interviewCompleted: boolean;
    powerSource: string | null;
    battery: number | null;
    linkquality: number | null;
    lastSeen: number | null;
    available: boolean | null;
    kind: string;
    readings: string[];
    owner: { id: string; name: string } | null;
    isNew: boolean;
    network?: string | null;
  };
  type ZState = {
    configured: boolean;
    connected: boolean;
    bridgeOnline: boolean;
    version: string | null;
    permitJoin: { active: boolean; endsAt: number | null };
    events: Array<{ t: number; level: string; msg: string }>;
    devices: ZDev[];
    networks?: ZigbeeNet[];
  };

  let st = $state<ZState | null>(null);
  let busy = $state(false);
  let now = $state(Date.now());
  let confirmRm = $state<string | null>(null);
  let adopting = $state<{ ieee: string; name: string; room: string } | null>(null);

  async function load() {
    try {
      st = await get<ZState>("/api/zigbee");
    } catch {
      /* gardé tel quel */
    }
  }
  $effect(() => {
    void load();
    let n = 0;
    const t = setInterval(() => {
      now = Date.now();
      n++;
      // Pendant l'appairage on relit souvent, sinon de temps en temps (LQI, piles).
      if ((pairing && n % 2 === 0) || n % 30 === 0) void load();
    }, 1000);
    return () => clearInterval(t);
  });
  $effect(() => {
    const z = app.zigbee as ZState | null;
    if (z) untrack(() => (st = z));
  });

  const left = $derived(st?.permitJoin.endsAt ? Math.max(0, Math.round((st.permitJoin.endsAt - now) / 1000)) : 0);
  const pairing = $derived(Boolean(st?.permitJoin.active) && left > 0);
  const live = $derived(Boolean(st?.connected && st?.bridgeOnline));

  async function act(fn: () => Promise<unknown>, ok?: string) {
    busy = true;
    try {
      await fn();
      if (ok) toast(ok, "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }
  // Plusieurs clés Zigbee : on choisit celle qui s'ouvre, pour décider où l'appareil ira.
  const nets = $derived(st?.networks ?? []);
  let choice = $state<string | null>(null);
  $effect(() => {
    if (choice === null && nets.length > 1) choice = defaultNet(nets);
  });
  const openOn = $derived(nets.filter((n) => n.permitJoin.active));
  const openNet = () => act(() => post("/api/zigbee/permit-join", { seconds: 120, ...(nets.length > 1 && choice ? { network: choice } : {}) }));
  const closeNet = () => act(() => post("/api/zigbee/stop"), tr("Réseau Zigbee refermé"));

  async function remove(d: ZDev) {
    if (confirmRm !== d.ieee) {
      confirmRm = d.ieee;
      setTimeout(() => confirmRm === d.ieee && (confirmRm = null), 6000);
      return;
    }
    confirmRm = null;
    await act(() => del(`/api/zigbee/devices/${d.ieee}`), tr("Retrait de {v} demandé", { v: d.owner?.name ?? d.name }));
  }

  function startAdopt(d: ZDev) {
    const looksLikeAddress = /^0x[0-9a-f]+$/i.test(d.name);
    adopting = { ieee: d.ieee, name: looksLikeAddress ? (d.kind === "meter" ? tr("Compteur Linky") : (d.description ?? d.model ?? tr("Appareil Zigbee"))) : d.name, room: app.home?.rooms[0]?.id ?? "" };
  }
  async function doAdopt() {
    if (!adopting) return;
    const a = adopting;
    await act(async () => {
      await post(`/api/zigbee/devices/${a.ieee}/adopt`, { name: a.name, room: a.room });
      adopting = null;
      await loadAll();
    }, tr("{name} ajouté à la maison 🎉", { name: a.name }));
  }

  const onBattery = (d: ZDev) => /battery/i.test(d.powerSource ?? "");
  const signal = (lqi: number | null): [string, string] => (lqi === null ? ["", tr("signal ?")] : lqi >= 100 ? ["ok", tr("bon signal")] : lqi >= 50 ? ["warn", tr("signal moyen")] : ["bad", tr("signal faible")]);
</script>

<section class="zigbee">
  <div class="section-head">
    <h2>Zigbee <small>{st?.version ? `Zigbee2MQTT ${st.version}` : ""}</small></h2>
    {#if st?.configured}<span class="pill {live ? 'ok' : 'bad'}">{live ? tr("connecté") : tr("ne répond pas")}</span>{/if}
  </div>

  {#if !st}
    <p class="muted">{tr("Lecture…")}</p>
  {:else if !st.configured}
    <div class="panel pad card">
      <p>{tr("Zigbee n'est pas encore branché. Il faut :")}</p>
      <ol class="steps">
        <li>{tr("la clé Zigbee (SONOFF MG24) sur une rallonge USB, loin du Pi ;")}</li>
        <li>{tr("Zigbee2MQTT installé sur le Pi (dossier")} <code>infra/zigbee2mqtt</code>) ;</li>
        <li>{tr("l'adresse de son serveur MQTT dans NeoHome (")}<code>ZIGBEE_MQTT_URL</code>{tr("), puis un redémarrage.")}</li>
      </ol>
    </div>
  {:else if !live}
    <div class="panel pad card">
      <p>{st.connected ? tr("Zigbee2MQTT est arrêté.") : tr("NeoHome n'arrive pas à joindre le serveur MQTT de Zigbee2MQTT.")}</p>
      <p class="muted">{tr("Vérifie que la clé Zigbee est bien branchée, puis redémarre Zigbee2MQTT. Les appareils déjà appairés reviennent tout seuls.")}</p>
    </div>
  {:else if pairing}
    <div class="live panel">
      <span class="ring"><Radio size={38} /></span>
      <h2>{tr("Recherche d'appareils Zigbee")}</h2>
      {#if nets.length > 1 && openOn.length}<p class="where">{openOn.length === nets.length ? tr("Tous les réseaux sont ouverts.") : tr("Réseau ouvert : {name}", { name: openOn.map((n) => netName(n)).join(", ") })}</p>{/if}
      <p class="muted">{tr("Mets l'appareil en mode appairage : le plus souvent, un appui long (5 secondes) sur son bouton, jusqu'à ce que sa lumière clignote.")}</p>
      <p class="count num">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
      <button class="btn" disabled={busy} onclick={closeNet}>{tr("Arrêter")}</button>
      {#if st.events.length}
        <ol class="events">{#each [...st.events].reverse().slice(0, 8) as e, i (i)}<li class={e.level}><time>{new Date(e.t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>{e.msg}</li>{/each}</ol>
      {/if}
    </div>
  {:else}
    <div class="panel pad card">
      <h3><CirclePlus size={20} /> {tr("Ajouter un appareil Zigbee")}</h3>
      <ol class="steps">
        <li>{tr("Approche l'appareil de la clé Zigbee (ou d'une prise Zigbee, qui sert de relais).")}</li>
        <li>{tr("Ouvre le réseau : il reste ouvert 2 minutes.")}</li>
        <li>{tr("Mets l'appareil en mode appairage. Il apparaît tout seul dans la liste ci-dessous.")}</li>
      </ol>
      <p class="help">{tr("ZLinky (compteur Linky) : branche-le sur la prise TIC du compteur, sous le cache. Sa lumière clignote quand il cherche un réseau ; sinon, appui long sur son bouton.")}</p>
      <ZigbeeNetworkPicker networks={nets} bind:value={() => choice ?? "", (v) => (choice = v)} disabled={busy} />
      <button class="btn primary" disabled={busy} onclick={openNet}>{tr("Ajouter un appareil Zigbee")}</button>
    </div>
  {/if}

  {#if st?.configured && st.devices.length}
    <div class="list devs">
      {#each st.devices as d (`${d.network ?? ""}:${d.ieee}`)}
        {@const K = kindIcon(d.kind)}
        {@const [scls, slabel] = signal(d.linkquality)}
        <div class="row node">
          <K size={20} />
          <div class="grow">
            <div class="title">{d.owner?.name ?? d.name}{#if d.isNew}<span class="pill ok new">{tr("nouveau")}</span>{/if}</div>
            <div class="sub">
              {[d.vendor, d.model].filter(Boolean).join(" ") || tr("Modèle inconnu")}{#if nets.length > 1} · {tr("réseau {name}", { name: netName(d.network ?? null) })}{:else if d.network} · {tr("réseau {name}", { name: netName(d.network) })}{/if}
              · {onBattery(d) ? tr("sur pile") : tr("secteur")}
              {#if d.interviewing} {tr("· lecture de l'appareil en cours…")}{:else if !d.supported} {tr("· modèle non reconnu par Zigbee2MQTT")}{/if}
              {#if d.available === false} {tr("· ne répond plus")}{/if}
              {#if d.lastSeen} · {ago(d.lastSeen)}{/if}
            </div>
          </div>
          {#if d.battery !== null}<span class="batt" title={tr("Pile")}><BatteryMedium size={16} /> {d.battery} %</span>{/if}
          <span class="pill {scls}" title={tr("Qualité du signal (LQI, 0 à 255)")}>{slabel}{d.linkquality !== null ? ` · ${d.linkquality}` : ""}</span>
          <span class="tools">
            {#if d.owner}
              <a class="btn ghost small" href="#/appareils/{d.owner.id}">{tr("Voir")}</a>
            {:else if d.supported && !d.interviewing}
              <button class="btn primary small" onclick={() => startAdopt(d)}>{tr("Ajouter à la maison")}</button>
            {/if}
            <button class="btn danger small" class:confirm={confirmRm === d.ieee} disabled={busy} onclick={() => remove(d)}><Trash /> {confirmRm === d.ieee ? tr("Confirmer") : tr("Retirer")}</button>
          </span>
        </div>
        {#if adopting?.ieee === d.ieee}
          <form class="row adopt" onsubmit={(e) => (e.preventDefault(), doAdopt())}>
            <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={adopting.name} maxlength="80" /></label>
            <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={adopting.room}>{#each app.home?.rooms ?? [] as r (r.id)}<option value={r.id}>{roomLabel(r)}</option>{/each}</select></label>
            <div class="bar"><button type="button" class="btn" onclick={() => (adopting = null)}>{tr("Annuler")}</button><button class="btn primary" type="submit" disabled={busy || !adopting.name || !adopting.room}>{tr("Ajouter")}</button></div>
          </form>
        {/if}
      {/each}
    </div>
    <p class="help">{tr("Le signal (LQI) va de 0 à 255 : au-dessus de 100, tout va bien. S'il est faible, rapproche l'appareil ou ajoute une prise Zigbee entre les deux : elle relaie le signal. Retirer un appareil le sort du réseau Zigbee ; pour l'effacer de la maison, passe par sa fiche.")}</p>
  {:else if live}
    <p class="muted">{tr("Aucun appareil Zigbee pour l'instant.")}</p>
  {/if}
</section>

<style>
  .where {
    font-weight: 600;
    margin: 4px 0 0;
  }
  .zigbee {
    margin-top: 28px;
    display: grid;
    gap: 12px;
  }
  .section-head h2 small {
    margin-left: 6px;
  }
  .pad {
    padding: 18px;
  }
  .card {
    display: grid;
    gap: 12px;
  }
  .card h3 {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .steps {
    margin: 0;
    padding-left: 20px;
    color: var(--ink-2);
    display: grid;
    gap: 4px;
  }
  code {
    font-size: 0.9em;
  }
  .live {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: 12px;
    padding: 28px 18px;
  }
  .ring {
    position: relative;
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    border-radius: 50%;
    background: var(--moss);
    color: #fff;
  }
  .ring::after {
    content: "";
    position: absolute;
    inset: -8px;
    border-radius: 50%;
    border: 3px solid var(--moss);
    animation: pulse 1.6s ease-out infinite;
  }
  @keyframes pulse {
    from {
      transform: scale(0.9);
      opacity: 0.7;
    }
    to {
      transform: scale(1.3);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .ring::after {
      animation: none;
    }
  }
  .count {
    font-size: 1.6rem;
    font-weight: 700;
  }
  .events {
    list-style: none;
    margin: 0;
    padding: 0;
    width: min(560px, 100%);
    text-align: left;
    display: grid;
  }
  .events li {
    display: flex;
    gap: 10px;
    padding: 6px 0;
    border-top: 1px solid var(--line);
    font-size: 0.92rem;
  }
  .events time {
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .events .ok {
    color: var(--moss);
    font-weight: 700;
  }
  .events .warn {
    color: var(--amber);
  }
  .events .error {
    color: var(--alert);
  }
  .new {
    margin-left: 8px;
    vertical-align: middle;
  }
  .batt {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    color: var(--ink-2);
    font-size: 0.9rem;
    white-space: nowrap;
  }
  .tools {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .adopt {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    align-items: end;
    background: var(--panel-2);
  }
  .bar {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  @media (max-width: 640px) {
    .node {
      flex-wrap: wrap;
    }
  }
</style>
