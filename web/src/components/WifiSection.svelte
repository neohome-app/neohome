<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { roomLabel } from "../lib/layout";
  import { CirclePlus, QrCode, Search, Trash, Wifi } from "@lucide/svelte";
  import { untrack } from "svelte";
  import { del, get, post } from "../lib/api";
  import { ago } from "../lib/format";
  import { coverSummary } from "../lib/cover";
  import { kindIcon } from "../lib/icons";
  import { lightSummary } from "../lib/light";
  import { app, loadAll, toast } from "../lib/state.svelte";
  import HomeKitPanel from "./HomeKitPanel.svelte";

  type WDev = {
    id: string;
    type: "shelly" | "esphome" | "wiz" | "tuya" | "homekit";
    name: string;
    host: string;
    port: number;
    model: string | null;
    gen: number | null;
    kind: string;
    hasPassword: boolean;
    sleepy: boolean;
    online: boolean | null;
    lastSeen: number | null;
    error: string | null;
    readings: Record<string, number | boolean | string>;
    canSwitch: boolean;
    owner: { id: string; name: string } | null;
  };
  type Found = { id: string; type: "shelly" | "esphome" | "wiz"; name: string; host: string; port: number; model: string | null; gen: number | null; via: string; known: boolean };
  type WState = {
    enabled: boolean;
    mdns: boolean;
    scanning: boolean;
    lastScan: { at: number; found: number; error: string | null } | null;
    discovered: Found[];
    devices: WDev[];
  };

  /** Compte Smart Life relié : ses appareils, et où ils sont sur le réseau. La clé de chacun reste sur le serveur. */
  type TDev = { id: string; name: string; product: string; host: string | null; version: string | null; sub: boolean; added: boolean };
  type TState = { enabled: boolean; connected: boolean; username: string | null; error: string | null; devices: TDev[]; refreshedAt: number | null };

  let st = $state<WState | null>(null);
  let tuya = $state<TState | null>(null);
  let accessId = $state("");
  let accessSecret = $state("");
  /** Étape ouverte du guide Tuya (1 à 4). */
  let tuyaStep = $state(1);
  let busy = $state(false);
  let host = $state("");
  let password = $state("");
  let needPassword = $state(false);
  let confirmRm = $state<string | null>(null);
  let adopting = $state<{ id: string; name: string; room: string } | null>(null);

  async function load() {
    try {
      st = await get<WState>("/api/wifi");
    } catch {
      /* gardé tel quel */
    }
  }
  $effect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  });
  $effect(() => {
    const w = app.wifi as WState | null;
    if (w) untrack(() => (st = w));
  });

  const fresh = $derived((st?.discovered ?? []).filter((d) => !d.known));

  let autoAt = 0;
  async function loadTuya() {
    try {
      tuya = await get<TState>("/api/wifi/tuya");
      // Tant que cette page est ouverte, le compte est relu de lui-même une fois par minute : un appareil
      // tout juste installé dans l'appli Smart Life apparaît sans avoir à appuyer sur un bouton.
      const age = Date.now() - Number(tuya.refreshedAt ?? 0);
      if (tuya.connected && !busy && tuya.refreshedAt !== null && age > 60_000 && Date.now() - autoAt > 60_000) {
        autoAt = Date.now();
        tuya = await post<TState>("/api/wifi/tuya/refresh");
      }
    } catch {
      /* gardé tel quel */
    }
  }
  // Juste après avoir relié le projet, on regarde toutes les 2 s si la liste des appareils est arrivée.
  const waiting = $derived(Boolean(tuya?.connected && tuya.refreshedAt === null && !tuya.error));
  $effect(() => {
    void loadTuya();
    const t = setInterval(() => void loadTuya(), waiting ? 2_000 : 30_000);
    return () => clearInterval(t);
  });

  async function tuyaCall(path: string, body?: unknown, done?: string) {
    busy = true;
    try {
      tuya = await post<TState>(path, body);
      if (done) toast(done, "ok");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
  async function tuyaAdd(d: TDev) {
    busy = true;
    try {
      const w = await post<WDev>("/api/wifi/tuya/add", { id: d.id });
      toast(tr("{name} répond 👍 Choisis sa pièce pour l'ajouter à la maison.", { name: d.name }), "ok", 6000);
      await Promise.all([load(), loadTuya()]);
      if (!w.owner) startAdopt({ ...w, name: d.name });
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }

  async function scan() {
    busy = true;
    try {
      st = await post<WState>("/api/wifi/scan");
      const n = st.discovered.filter((d) => !d.known).length;
      toast(n ? tr("{n} appareil{v} trouvé{v2}", { n, v: n > 1 ? "s" : "", v2: n > 1 ? "s" : "" }) : tr("Aucun nouvel appareil trouvé"), n ? "ok" : "info");
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  async function add(target: string, pwd = "") {
    busy = true;
    try {
      const d = await post<WDev>("/api/wifi/add", { host: target, password: pwd || undefined });
      toast(tr("{name} trouvé 👍 Choisis sa pièce pour l'ajouter à la maison.", { name: d.name }), "ok", 6000);
      host = "";
      password = "";
      needPassword = false;
      await load();
      if (!d.owner) startAdopt(d);
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 401) {
        host = target;
        needPassword = true;
      }
      toast(err.message, "error", 7000);
    } finally {
      busy = false;
    }
  }

  async function remove(d: WDev) {
    if (confirmRm !== d.id) {
      confirmRm = d.id;
      setTimeout(() => confirmRm === d.id && (confirmRm = null), 6000);
      return;
    }
    confirmRm = null;
    busy = true;
    try {
      await del(`/api/wifi/devices/${d.id}`);
      toast(tr("{v} n'est plus suivi", { v: d.owner?.name ?? d.name }), "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  function startAdopt(d: WDev) {
    adopting = { id: d.id, name: d.owner?.name ?? (d.name === d.id ? (d.model ?? tr("Appareil Wi-Fi")) : d.name), room: app.home?.rooms[0]?.id ?? "" };
  }
  async function doAdopt() {
    if (!adopting) return;
    const a = adopting;
    busy = true;
    try {
      await post(`/api/wifi/devices/${a.id}/adopt`, { name: a.name, room: a.room });
      toast(tr("{name} ajouté à la maison 🎉", { name: a.name }), "ok");
      adopting = null;
      await Promise.all([load(), loadAll()]);
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  const fmt = (v: number, d = 1) => v.toLocaleString(locale, { maximumFractionDigits: d });
  /** Les deux ou trois valeurs qui parlent, en clair. */
  function summary(r: WDev["readings"]): string {
    if (typeof r.brightness === "number" || typeof r.lightMode === "string") return lightSummary(r).toLowerCase();
    if (typeof r.position === "number") return coverSummary(r);
    const out: string[] = [];
    if (typeof r.on === "boolean") out.push(r.on ? tr("allumé") : tr("éteint"));
    if (typeof r.powerW === "number") out.push(`${fmt(r.powerW, 0)} W`);
    if (typeof r.temperature === "number") out.push(`${fmt(r.temperature)} °C`);
    if (typeof r.humidity === "number") out.push(`${fmt(r.humidity, 0)} %`);
    if (typeof r.battery === "number") out.push(tr("pile {battery} %", { battery: fmt(r.battery, 0) }));
    if (typeof r.open === "boolean") out.push(r.open ? tr("ouvert") : tr("fermé"));
    return out.join(" · ");
  }
  const status = (d: WDev): [string, string] =>
    d.online === true ? ["ok", tr("en ligne")] : d.sleepy ? ["", tr("sur pile, en veille")] : d.online === false ? ["bad", tr("ne répond plus")] : ["", "…"];
  const what = (d: { type: string; gen: number | null; model: string | null }) => [d.type === "shelly" ? `Shelly${d.gen ? tr(" Gen{gen}", { gen: d.gen }) : ""}` : d.type === "wiz" ? "WiZ" : d.type === "tuya" ? null : d.type === "homekit" ? "HomeKit" : "ESPHome", d.model].filter(Boolean).join(" · ");
  const wsUrl = typeof location !== "undefined" && location.protocol === "http:" ? `ws://${location.host}/wifi/shelly` : "ws://<adresse de NeoHome>:<port>/wifi/shelly";
</script>

<section class="wifi">
  <div class="section-head">
    <h2>{tr("Wi-Fi local")} <small>{tr("Shelly, ESPHome, WiZ, Smart Life, HomeKit")}</small></h2>
    {#if st?.enabled}<span class="pill ok">{tr("actif")}</span>{/if}
  </div>

  {#if !st}
    <p class="muted">{tr("Lecture…")}</p>
  {:else if !st.enabled}
    <div class="panel pad card"><p>{tr("Le Wi-Fi local est coupé sur le serveur (")}<code>WIFI_ENABLED</code>).</p></div>
  {:else}
    <div class="panel pad card">
      <h3><CirclePlus size={20} /> {tr("Ajouter un appareil Wi-Fi")}</h3>
      <p class="muted">{tr("Prises, modules et capteurs Shelly ou ESPHome, ampoules et prises WiZ, branchés sur le Wi-Fi de la maison. Tout reste local : rien ne passe par Internet.")}</p>
      {#if st.mdns}
        <button class="btn primary" disabled={busy || st.scanning} onclick={scan}><Search size={18} /> {st.scanning ? tr("Recherche en cours…") : tr("Chercher sur le réseau")}</button>
      {/if}
      <form class="ipform" onsubmit={(e) => (e.preventDefault(), add(host, password))}>
        <label class="field grow"><span>{tr("Ou par son adresse IP")}</span><input class="input" bind:value={host} placeholder="192.168.1.42" inputmode="url" autocomplete="off" /></label>
        {#if needPassword}
          <label class="field"><span>{tr("Mot de passe de l'appareil")}</span><input class="input" type="password" bind:value={password} autocomplete="off" /></label>
        {/if}
        <button class="btn" type="submit" disabled={busy || !host.trim() || (needPassword && !password)}>{tr("Ajouter")}</button>
      </form>
      {#if !needPassword}<button class="linkish" type="button" onclick={() => (needPassword = true)}>{tr("L'appareil a un mot de passe ?")}</button>{/if}
      {#if st.lastScan && !st.lastScan.error && st.lastScan.found === 0}
        <p class="help warn">{tr("Rien trouvé. Si NeoHome tourne dans Docker sans le réseau de l'hôte, la recherche automatique ne voit pas le réseau : ajoute l'appareil par son adresse IP (visible sur la box, ou dans l'appli Shelly ou WiZ).")}</p>
      {/if}
    </div>

    {#if tuya?.enabled}
      <div class="panel pad card">
        <h3><QrCode size={20} /> {tr("Smart Life, Tuya, LSC")}</h3>
        {#if !tuya.connected}
          <p class="muted">{tr("Prises, ampoules et caméras installées avec l'appli Smart Life. À faire une seule fois, environ 10 minutes : NeoHome récupère la clé de chaque appareil, puis les pilote en direct, sans passer par Internet.")}</p>
          <ol class="steps">
            <li class:on={tuyaStep === 1} class:done={tuyaStep > 1}>
              <button class="step-head" type="button" onclick={() => (tuyaStep = 1)}><span class="num">1</span>{tr("Crée ton compte Tuya (gratuit)")}</button>
              {#if tuyaStep === 1}
                <div class="step-body">
                  <p>{tr("Tuya est le fabricant derrière Smart Life. Sa plateforme pour les développeurs est gratuite : il suffit d'un e-mail et d'un mot de passe.")}</p>
                  <div class="bar">
                    <a class="btn" href="https://auth.tuya.com/register" target="_blank" rel="noopener">{tr("Ouvrir le site de Tuya ↗")}</a>
                    <button class="btn primary" type="button" onclick={() => (tuyaStep = 2)}>{tr("C'est fait")}</button>
                  </div>
                </div>
              {/if}
            </li>
            <li class:on={tuyaStep === 2} class:done={tuyaStep > 2}>
              <button class="step-head" type="button" onclick={() => (tuyaStep = 2)}><span class="num">2</span>{tr("Crée un projet")}</button>
              {#if tuyaStep === 2}
                <div class="step-body">
                  <p>{tr("Sur le site de Tuya : menu")} <b>Cloud</b>{tr(", puis")} <b>Development</b>{tr(", puis le bouton")} <b>Create Cloud Project</b>{tr(". Remplis :")}</p>
                  <ul>
                    <li>{tr("Nom :")} <b>{tr("celui que tu veux")}</b> {tr("(par exemple le nom de ta maison)")}</li>
                    <li>{tr("Industry et Development Method :")} <b>Smart Home</b></li>
                    <li>Data Center : <b>Central Europe Data Center</b> {tr("(important)")}</li>
                  </ul>
                  <p>{tr("Valide, puis garde les services proposés sur l'écran suivant (dont")} <b>IoT Core</b>{tr(") et valide encore.")}</p>
                  <div class="bar">
                    <a class="btn" href="https://platform.tuya.com/cloud" target="_blank" rel="noopener">{tr("Ouvrir les projets ↗")}</a>
                    <button class="btn primary" type="button" onclick={() => (tuyaStep = 3)}>{tr("C'est fait")}</button>
                  </div>
                </div>
              {/if}
            </li>
            <li class:on={tuyaStep === 3} class:done={tuyaStep > 3}>
              <button class="step-head" type="button" onclick={() => (tuyaStep = 3)}><span class="num">3</span>{tr("Relie ton appli Smart Life au projet")}</button>
              {#if tuyaStep === 3}
                <div class="step-body">
                  <p>{tr("Dans le projet : onglet")} <b>Devices</b>{tr(", puis")} <b>Link App Account</b>{tr(", puis")} <b>Add App Account</b>{tr(". Un QR code s'affiche.")}</p>
                  <p>{tr("Sur ton téléphone, dans Smart Life : onglet")} <b>{tr("Moi")}</b>{tr(", l'icône de scan en haut à droite, et scanne ce QR code. Choisis")} <b>Automatic Link</b>.</p>
                  <div class="bar"><button class="btn primary" type="button" onclick={() => (tuyaStep = 4)}>{tr("C'est fait")}</button></div>
                </div>
              {/if}
            </li>
            <li class:on={tuyaStep === 4}>
              <button class="step-head" type="button" onclick={() => (tuyaStep = 4)}><span class="num">4</span>{tr("Donne le projet à NeoHome")}</button>
              {#if tuyaStep === 4}
                <div class="step-body">
                  <p>{tr("Dans le projet, onglet")} <b>Overview</b>{tr(" : recopie")} <b>Access ID</b> {tr("et")} <b>Access Secret</b> {tr("(appelés aussi Client ID et Client Secret).")}</p>
                  <form class="stack" onsubmit={(e) => (e.preventDefault(), tuyaCall("/api/wifi/tuya/project", { accessId, accessSecret }, tr("Projet Tuya relié")))}>
                    <label class="field"><span>Access ID</span><input class="input" bind:value={accessId} autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
                    <label class="field"><span>Access Secret</span><input class="input" type="password" bind:value={accessSecret} autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
                    <button class="btn primary" type="submit" disabled={busy || !accessId.trim() || !accessSecret.trim()}>{busy ? tr("Connexion…") : tr("Relier et chercher mes appareils")}</button>
                  </form>
                  <p class="help">{tr("Le secret reste dans ta box NeoHome : il ne sert qu'à lire la liste de tes appareils et leurs clés.")}</p>
                </div>
              {/if}
            </li>
          </ol>
        {:else}
          <p class="muted">{tr("{name} relié.", { name: tuya.username ?? tr("Projet Tuya") })}</p>
          {#if tuya.devices.length}
            <div class="list">
              {#each tuya.devices as d (d.id)}
                <div class="row node">
                  <Wifi size={20} />
                  <div class="grow">
                    <div class="title">{d.name}</div>
                    <div class="sub">{d.product}{d.sub ? tr(" · derrière une passerelle") : d.host ? ` · ${d.host}` : tr(" · pas vu sur le réseau")}</div>
                  </div>
                  {#if d.added}
                    <span class="pill ok">{tr("suivi")}</span>
                  {:else if d.host && !d.sub}
                    <button class="btn primary small" disabled={busy} onclick={() => tuyaAdd(d)}>{tr("Ajouter")}</button>
                  {/if}
                </div>
              {/each}
            </div>
          {:else if tuya.refreshedAt}
            <p class="muted">{tr("Aucun appareil dans ce compte.")}</p>
          {/if}
          <div class="bar">
            <button class="linkish" type="button" disabled={busy} onclick={() => tuyaCall("/api/wifi/tuya/logout", undefined, tr("Projet délié"))}>{tr("Délier le projet")}</button>
            <button class="btn small" disabled={busy} onclick={() => tuyaCall("/api/wifi/tuya/refresh", undefined, tr("Liste des appareils relue"))}>{tr("Chercher mes nouveaux appareils")}</button>
          </div>
        {/if}
        {#if tuya.error}<p class="help warn">{tuya.error}</p>{/if}
      </div>
    {/if}

    <HomeKitPanel onadded={async (w) => { await load(); if (!w.owner) startAdopt(w as WDev); }} onchanged={load} />

    {#if fresh.length}
      <h3 class="sub-h">{tr("Trouvés sur le réseau")}</h3>
      <div class="list">
        {#each fresh as f (f.id)}
          <div class="row node">
            <Wifi size={20} />
            <div class="grow">
              <div class="title">{f.name}</div>
              <div class="sub">{what(f)} · {f.host}{f.via === "websocket" ? tr(" · s'est signalé tout seul") : ""}</div>
            </div>
            <button class="btn primary small" disabled={busy} onclick={() => add(f.port === 80 || f.type === "wiz" ? f.host : `${f.host}:${f.port}`)}>{tr("Ajouter")}</button>
          </div>
        {/each}
      </div>
    {/if}

    {#if st.devices.length}
      <h3 class="sub-h">{tr("Appareils suivis")}</h3>
      <div class="list">
        {#each st.devices as d (d.id)}
          {@const K = kindIcon(d.kind)}
          {@const [scls, slabel] = status(d)}
          <div class="row node">
            <K size={20} />
            <div class="grow">
              <div class="title">{d.owner?.name ?? d.name}</div>
              <div class="sub">
                {what(d)} · {d.host}{d.port !== 80 && d.type !== "wiz" && d.type !== "tuya" && d.type !== "homekit" ? `:${d.port}` : ""}
                {#if summary(d.readings)} · {summary(d.readings)}{/if}
                {#if d.lastSeen} · {ago(d.lastSeen)}{/if}
                {#if d.online === false && d.error} · {d.error}{/if}
              </div>
            </div>
            <span class="pill {scls}">{slabel}</span>
            <span class="tools">
              {#if d.owner}
                <a class="btn ghost small" href="#/appareils/{d.owner.id}">{tr("Voir")}</a>
              {:else}
                <button class="btn primary small" onclick={() => startAdopt(d)}>{tr("Ajouter à la maison")}</button>
              {/if}
              <button class="btn danger small" class:confirm={confirmRm === d.id} disabled={busy} onclick={() => remove(d)}><Trash /> {confirmRm === d.id ? tr("Confirmer") : tr("Retirer")}</button>
            </span>
          </div>
          {#if adopting?.id === d.id}
            <form class="row adopt" onsubmit={(e) => (e.preventDefault(), doAdopt())}>
              <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={adopting.name} maxlength="80" /></label>
              <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={adopting.room}>{#each app.home?.rooms ?? [] as r (r.id)}<option value={r.id}>{roomLabel(r)}</option>{/each}</select></label>
              <div class="bar"><button type="button" class="btn" onclick={() => (adopting = null)}>{tr("Plus tard")}</button><button class="btn primary" type="submit" disabled={busy || !adopting.name || !adopting.room}>{tr("Ajouter")}</button></div>
            </form>
          {/if}
        {/each}
      </div>
    {/if}

    <details class="tips">
      <summary>{tr("Conseils")}</summary>
      <ul>
        <li><b>Shelly</b> {tr(": NeoHome relève chaque appareil toutes les 30 secondes et l'allume ou l'éteint directement. Donne-lui une adresse IP fixe sur la box, c'est plus sûr.")}</li>
        <li><b>{tr("Shelly sur pile (H&T)")}</b> {tr(": il dort presque tout le temps. Dans sa page web, ouvre Réglages → « Outbound WebSocket », active-le et indique")} <code>{wsUrl}</code>{tr(". Il enverra ses mesures à chaque réveil.")}</li>
        <li><b>ESPHome</b> {tr(": ajoute")} <code>web_server:</code> {tr("(version 2 ou 3) dans la configuration de l'appareil et reflashe-le. NeoHome suit ses valeurs en direct.")}</li>
        <li><b>WiZ</b> {tr(": installe l'ampoule ou la prise avec l'appli WiZ, et laisse « Autoriser la communication locale » activé dans ses réglages. NeoHome règle ensuite la luminosité, le blanc et la couleur sans passer par Internet.")}</li>
        <li><b>{tr("Smart Life, Tuya, LSC")}</b> {tr(": installe l'appareil avec l'appli Smart Life, puis relie le compte ici. Un nouvel appareil installé dans l'appli apparaît ici tout seul en une minute.")}</li>
        <li><b>HomeKit</b> {tr("(passerelle de volets Bubendorff iDiamant, ponts « compatibles Apple Home ») : installe d'abord l'accessoire avec l'appli de son fabricant, sans l'ajouter dans l'appli Maison d'Apple. NeoHome s'y relie avec le code à 8 chiffres de l'étiquette, puis lui parle en direct.")}</li>
        <li>{tr("Retirer un appareil ici arrête son suivi ; pour l'effacer de la maison, passe par sa fiche.")}</li>
      </ul>
    </details>
  {/if}
</section>

<style>
  .wifi {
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
  .card > .btn {
    justify-self: start;
  }
  .ipform {
    display: flex;
    gap: 8px;
    align-items: flex-end;
    flex-wrap: wrap;
  }
  .ipform .grow {
    flex: 1 1 200px;
  }
  .linkish {
    justify-self: start;
    background: none;
    border: 0;
    padding: 0;
    color: var(--ink-2);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
    font-size: 0.9rem;
  }
  .help.warn {
    color: var(--amber);
  }
  .sub-h {
    font-size: 0.95rem;
    color: var(--ink-2);
    margin-top: 4px;
  }
  code {
    font-size: 0.9em;
    word-break: break-all;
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
  .bar .linkish {
    margin-right: auto;
  }
  .tips {
    color: var(--ink-2);
    font-size: 0.92rem;
  }
  .tips summary {
    cursor: pointer;
    font-weight: 600;
  }
  .tips ul {
    margin: 8px 0 0;
    padding-left: 20px;
    display: grid;
    gap: 6px;
  }
  @media (max-width: 640px) {
    .node {
      flex-wrap: wrap;
    }
  }
  .steps {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .steps > li {
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    background: var(--panel-2);
  }
  .steps > li.on {
    border-color: var(--accent, var(--line-2));
  }
  .step-head {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 12px 14px;
    background: none;
    border: 0;
    color: var(--ink);
    font: inherit;
    font-weight: 700;
    text-align: left;
    cursor: pointer;
  }
  .num {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    flex: none;
    border-radius: 50%;
    background: var(--bg-2);
    color: var(--ink-2);
    font-size: 0.85rem;
  }
  .on .num {
    background: var(--accent, var(--ink));
    color: #fff;
  }
  .done .num {
    background: var(--ok-soft, var(--bg-2));
    color: var(--ok, var(--ink));
  }
  .done .num::after {
    content: "";
  }
  .step-body {
    padding: 0 14px 14px 50px;
    color: var(--ink-2);
  }
  .step-body p {
    margin: 0 0 8px;
  }
  .step-body ul {
    margin: 0 0 8px;
    padding-left: 18px;
  }
  .step-body b {
    color: var(--ink);
  }
  .stack {
    display: grid;
    gap: 10px;
    margin: 8px 0;
  }
  @media (max-width: 520px) {
    .step-body {
      padding-left: 14px;
    }
  }
</style>
