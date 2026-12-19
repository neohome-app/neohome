<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { roomLabel } from "../lib/layout";
  import { CircleMinus, CirclePlus, Radio, RefreshCw, Trash } from "@lucide/svelte";
  import { untrack } from "svelte";
  import Toggle from "../components/Toggle.svelte";
  import WifiSection from "../components/WifiSection.svelte";
  import ViessmannSection from "../components/ViessmannSection.svelte";
  import ZigbeeSection from "../components/ZigbeeSection.svelte";
  import MatterSection from "../components/MatterSection.svelte";
  import { get, patch, post } from "../lib/api";
  import { ago } from "../lib/format";
  import { kindIcon } from "../lib/icons";
  import { app, loadAll, toast } from "../lib/state.svelte";

  type Node = { id: number; name: string | null; manufacturer: string | null; product: string | null; status: string | null; interviewStage: string | null; security: string | null; battery: boolean; failed: boolean; controller: boolean; kind?: string; suggestedName?: string };
  type Admin = {
    enabled: boolean;
    connected: boolean;
    mode?: string;
    driver?: string | null;
    session: { phase: "idle" | "inclusion" | "exclusion"; endsAt: number | null; hasPin: boolean; waitingPin?: boolean; granted: boolean; dskValidated: boolean; added: number[]; removed: number[]; events: Array<{ t: number; level: string; msg: string }> } | null;
    nodes: { at: number; nodes: Node[] } | null;
    owners: Record<string, { id: string; name: string }>;
  };
  type Preview = { node: Node; kind: string; entities: Array<{ key: string; label: string; category: string; enabled: boolean; unit?: string; value?: unknown; states?: Record<string, string> }> };

  let st = $state<Admin | null>(null);
  let pin = $state("");
  let livePin = $state("");
  let busy = $state(false);
  let ping = $state<Record<number, string>>({});
  let confirmRm = $state<number | null>(null);
  let preview = $state<Preview | null>(null);
  let adopt = $state({ name: "", room: "", replaces: "", enabled: new Set<string>() });
  let now = $state(Date.now());

  async function load() {
    try {
      st = await get<Admin>("/api/zwave/admin");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  $effect(() => {
    void load();
    const t = setInterval(() => {
      now = Date.now();
      if (st?.session && st.session.phase !== "idle") void load();
    }, 1500);
    return () => clearInterval(t);
  });
  $effect(() => {
    const z = app.zwave as Admin | null;
    if (z) untrack(() => (st = { ...(st ?? {}), ...z, owners: st?.owners ?? {} } as Admin));
  });

  const direct = $derived(st?.mode === "direct");
  const noKey = $derived(st?.mode === "none");
  const s = $derived(st?.session);
  const newcomers = $derived((s?.added ?? []).filter((n) => !st?.owners[n]));

  async function act(path: string, body: unknown = {}, ok?: string) {
    busy = true;
    try {
      await post(path, body);
      if (ok) toast(ok, "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }
  async function doPing(id: number) {
    ping[id] = "…";
    try {
      const r = await post<{ alive: boolean; ms: number }>(`/api/zwave/nodes/${id}/ping`);
      ping[id] = r.alive ? tr("répond ({v} s)", { v: (r.ms / 1000).toFixed(1) }) : tr("pas de réponse");
    } catch (e) {
      ping[id] = (e as Error).message;
    }
  }
  async function remove(id: number) {
    if (confirmRm !== id) {
      confirmRm = id;
      setTimeout(() => confirmRm === id && (confirmRm = null), 6000);
      return;
    }
    confirmRm = null;
    await act(`/api/zwave/nodes/${id}/remove-failed`, { confirm: true }, tr("Nœud {id} retiré du réseau", { id }));
  }
  async function openPreview(id: number) {
    try {
      preview = await get<Preview>(`/api/zwave/nodes/${id}/preview`);
      adopt = { name: preview.node.suggestedName ?? tr("Appareil {id}", { id }), room: app.home?.rooms[0]?.id ?? "", replaces: "", enabled: new Set(preview.entities.filter((e) => e.enabled).map((e) => e.key)) };
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  async function doAdopt() {
    if (!preview) return;
    try {
      await post(`/api/zwave/nodes/${preview.node.id}/adopt`, { name: adopt.name, room: adopt.room, enabled: [...adopt.enabled], replaces: adopt.replaces || undefined });
      toast(tr("{name} ajouté à la maison 🎉", { name: adopt.name }), "ok");
      preview = null;
      await Promise.all([load(), loadAll()]);
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    }
  }
  async function attach(node: number, deviceId: string) {
    try {
      await patch(`/api/devices/${deviceId}`, { externalId: String(node) });
      toast(tr("Nœud {node} rattaché", { node }), "ok");
      await Promise.all([load(), loadAll()]);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  const STATUS: Record<string, [string, string]> = { Alive: ["ok", tr("En ligne")], Awake: ["ok", tr("Réveillé")], Asleep: ["", tr("Endormi")], Dead: ["bad", tr("Ne répond pas")], Unknown: ["", tr("Inconnu")] };
  const CAT: Record<string, string> = { primary: tr("Essentiel"), control: tr("Commandes"), sensor: tr("Mesures"), diagnostic: tr("Diagnostic"), config: tr("Paramètres") };
</script>

<header class="head">
  <h1>{tr("Réseau")} <small class="faint">{tr("avancé")}</small></h1>
  <p class="muted">
    {#if noKey}
      {tr("Z-Wave : aucune clé branchée")}
    {:else}
      Z-Wave{direct ? tr(" en direct") : ""}{st?.driver ? tr(" · Z-Wave JS {driver}", { driver: st.driver }) : ""}
      <span class="pill {st?.connected ? 'ok' : 'bad'}">{st?.connected ? tr("connecté") : tr("déconnecté")}</span>
    {/if}
  </p>
  <p class="muted">{tr("Pour ajouter un appareil sans te poser de question :")} <a href="#/ajouter">{tr("Ajouter un appareil")}</a>{tr(". Ici, on retire, on remplace et on dépanne.")}</p>
</header>

{#if noKey}
  <section class="panel pad"><p>{tr("Branche une clé Z-Wave sur la machine de NeoHome pour ajouter des appareils Z-Wave.")}</p></section>
{:else if st && !st.enabled}
  <section class="panel pad"><p>{tr("L'ajout d'appareils Z-Wave est coupé sur le serveur.")}</p></section>
{:else if s && s.phase !== "idle"}
  {@const left = s.endsAt ? Math.max(0, Math.round((s.endsAt - now) / 1000)) : 0}
  <section class="live panel" class:excl={s.phase === "exclusion"}>
    <span class="ring"><Radio size={38} /></span>
    <h2>{s.phase === "inclusion" ? (s.added.length ? tr("Appareil trouvé, sécurisation…") : tr("Recherche d'un nouvel appareil")) : tr("Retrait d'un appareil")}</h2>
    <p class="muted">{s.phase === "inclusion" ? tr("Mets l'appareil en mode inclusion : triple-clic sur son bouton pour la plupart des modèles.") : tr("Fais un triple-clic sur l'appareil à retirer.")}</p>
    {#if !s.added.length}<p class="count num">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>{/if}
    {#if s.phase === "inclusion" && !s.hasPin}
      <form class="pinform" onsubmit={(e) => (e.preventDefault(), act("/api/zwave/inclusion/pin", { pin: livePin }, tr("Code enregistré")))}>
        <label class="field"><span>{tr("Code S2")}{s.waitingPin ? tr(" · demandé maintenant") : ""}</span><input class="input" inputmode="numeric" maxlength="5" pattern="[0-9]{'{5}'}" placeholder={tr("5 premiers chiffres du DSK")} bind:value={livePin} /></label>
        <button class="btn primary" type="submit" disabled={livePin.length !== 5}>{tr("Envoyer")}</button>
      </form>
    {/if}
    <button class="btn" disabled={busy} onclick={() => act("/api/zwave/stop")}>{tr("Arrêter")}</button>
    <ol class="events">{#each [...s.events].reverse() as e (e.t + e.msg)}<li class={e.level}><time>{new Date(e.t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>{e.msg}</li>{/each}</ol>
  </section>
{:else}
  <section class="actions">
    <div class="panel pad card">
      <h2><CirclePlus size={22} /> {tr("Ajouter un appareil")}</h2>
      <ol class="steps"><li>{tr("Approche l'appareil de la clé ou d'une prise Z-Wave.")}</li><li>{tr("Note son code S2 : les 5 premiers chiffres du DSK, sur l'étiquette ou la boîte.")}</li><li>{tr("Lance la recherche, puis triple-clic sur l'appareil.")}</li></ol>
      <label class="field"><span>{tr("Code S2 (conseillé)")}</span><input class="input" inputmode="numeric" maxlength="5" placeholder="12345" bind:value={pin} /></label>
      <button class="btn primary" disabled={busy || !st?.connected} onclick={() => act("/api/zwave/inclusion/start", { pin: pin || null })}>{tr("Lancer la recherche")}</button>
      <p class="help">{tr("Appareil Zigbee, Shelly ou ESPHome ? Plus bas, sections Zigbee, Matter et Wi-Fi local.")}</p>
    </div>
    <div class="panel pad card">
      <h2><CircleMinus size={22} /> {tr("Retirer un appareil")}</h2>
      <p class="muted">{tr("Pour remettre un appareil à zéro avant de le ré-inclure, ou s'il a été inclus ailleurs. Il faut l'avoir sous la main.")}</p>
      <button class="btn" disabled={busy || !st?.connected} onclick={() => act("/api/zwave/exclusion/start")}>{tr("Lancer le retrait")}</button>
    </div>
  </section>
{/if}

{#if newcomers.length && !preview}
  <section class="panel pad found">
    {#each newcomers as n (n)}
      <div class="foundrow">
        <b>{tr("Nouvel appareil : nœud {n}", { n })}</b>
        {#if direct}
          <button class="btn primary" onclick={() => openPreview(n)}>{tr("Choisir ce qu'on garde et l'ajouter")}</button>
        {:else}
          <select class="input" onchange={(e) => e.currentTarget.value && attach(n, e.currentTarget.value)}><option value="">{tr("Rattacher à…")}</option>{#each app.devices.filter((d) => d.integration === "zwave") as d (d.id)}<option value={d.id}>{d.name}</option>{/each}</select>
        {/if}
      </div>
    {/each}
  </section>
{/if}

{#if preview}
  <section class="panel pad adopt">
    <h2>{preview.node.manufacturer ?? ""} {preview.node.product ?? ""} <small class="faint">{tr("nœud {id} ·", { id: preview.node.id })} {preview.node.security ?? tr("sécurité inconnue")}</small></h2>
    <div class="fields">
      <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={adopt.name} maxlength="80" /></label>
      <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={adopt.room}>{#each app.home?.rooms ?? [] as r (r.id)}<option value={r.id}>{roomLabel(r)}</option>{/each}</select></label>
      <label class="field"><span>{tr("Remplace un appareil existant")}</span><select class="input" bind:value={adopt.replaces}><option value="">{tr("Non, c'est un nouvel appareil")}</option>{#each app.devices.filter((d) => d.kind === preview!.kind) as d (d.id)}<option value={d.id}>{tr("{name} (garde son historique)", { name: d.name })}</option>{/each}</select></label>
    </div>
    <p class="muted">{tr("NeoHome a lu tout ce que l'appareil sait faire. Garde ce qui t'intéresse :")}</p>
    {#each ["primary", "control", "sensor", "diagnostic", "config"] as cat (cat)}
      {@const ents = preview.entities.filter((e) => e.category === cat)}
      {#if ents.length}
        <h3 class="cat">{CAT[cat]}</h3>
        <div class="list">
          {#each ents as e (e.key)}
            <div class="row">
              <div class="grow"><div class="title">{e.label}</div><div class="sub">{e.value === undefined || e.value === null ? "–" : e.states?.[String(e.value)] ?? `${typeof e.value === "number" ? e.value.toLocaleString(locale) : e.value}${e.unit ? ` ${e.unit}` : ""}`}</div></div>
              <Toggle label={tr("Garder {label}", { label: e.label })} checked={adopt.enabled.has(e.key)} onchange={(v) => { const s2 = new Set(adopt.enabled); v ? s2.add(e.key) : s2.delete(e.key); adopt.enabled = s2; }} />
            </div>
          {/each}
        </div>
      {/if}
    {/each}
    <div class="bar"><button class="btn" onclick={() => (preview = null)}>{tr("Plus tard")}</button><button class="btn primary" onclick={doAdopt} disabled={!adopt.name || !adopt.room}>{tr("Ajouter à la maison")}</button></div>
  </section>
{/if}

<section>
  <div class="section-head"><h2>{tr("Appareils du réseau")} <small>{st?.nodes ? tr("relevés {at}", { at: ago(st.nodes.at) }) : ""}</small></h2><button class="btn small" disabled={busy} onclick={() => act("/api/zwave/nodes/refresh")}><RefreshCw /> {tr("Relire")}</button></div>
  <div class="list">
    {#each (st?.nodes?.nodes ?? []).filter((n) => !n.controller) as n (n.id)}
      {@const own = st?.owners[n.id]}
      {@const [cls, label] = STATUS[n.status ?? "Unknown"] ?? ["", n.status ?? "–"]}
      {@const K = kindIcon(n.kind ?? "other")}
      <div class="row node">
        <span class="nid num">{n.id}</span>
        <K size={20} />
        <div class="grow">
          <div class="title">{own?.name ?? n.name ?? tr("Non rattaché")}</div>
          <div class="sub">{[n.manufacturer, n.product].filter(Boolean).join(" ")}{n.interviewStage && n.interviewStage !== "Complete" ? tr(" · interview incomplète") : ""}{n.security ? ` · ${n.security}` : ""} · {n.battery ? tr("sur pile") : tr("secteur")}{ping[n.id] ? ` · ${ping[n.id]}` : ""}</div>
        </div>
        <span class="pill {cls}">{label}</span>
        <span class="tools">
          <button class="btn ghost small" onclick={() => doPing(n.id)}>{tr("Ping")}</button>
          {#if !own && direct}<button class="btn ghost small" onclick={() => openPreview(n.id)}>{tr("Ajouter")}</button>{/if}
          {#if n.status === "Dead"}<button class="btn danger small" class:confirm={confirmRm === n.id} onclick={() => remove(n.id)}><Trash /> {confirmRm === n.id ? tr("Confirmer") : tr("Retirer")}</button>{/if}
        </span>
      </div>
    {:else}
      <div class="row"><p class="muted">{tr("Liste pas encore relevée : appuie sur Relire.")}</p></div>
    {/each}
  </div>
</section>

<ZigbeeSection />
<MatterSection />

<WifiSection />

<ViessmannSection />

<style>
  .head {
    margin-bottom: 18px;
    display: grid;
    gap: 6px;
  }
  .head p {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .pad {
    padding: 18px;
  }
  .actions {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 14px;
    margin-bottom: 22px;
    align-items: start;
  }
  .card {
    display: grid;
    gap: 12px;
  }
  .card h2 {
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
  .live {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: 12px;
    padding: 28px 18px;
    margin-bottom: 22px;
  }
  .ring {
    position: relative;
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    border-radius: 50%;
    background: var(--glacier);
    color: #fff;
  }
  .excl .ring {
    background: var(--accent);
  }
  .ring::after {
    content: "";
    position: absolute;
    inset: -8px;
    border-radius: 50%;
    border: 3px solid var(--glacier);
    animation: pulse 1.6s ease-out infinite;
  }
  .excl .ring::after {
    border-color: var(--accent);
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
  .count {
    font-size: 1.6rem;
    font-weight: 700;
  }
  .pinform {
    display: flex;
    gap: 8px;
    align-items: flex-end;
    width: min(420px, 100%);
  }
  .pinform .field {
    flex: 1;
    text-align: left;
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
  .found {
    margin-bottom: 22px;
    border-color: var(--moss);
  }
  .foundrow {
    display: flex;
    gap: 12px;
    align-items: center;
    flex-wrap: wrap;
  }
  .adopt {
    margin-bottom: 22px;
    display: grid;
    gap: 12px;
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px;
  }
  .cat {
    font-size: 0.9rem;
    color: var(--ink-2);
    margin-top: 6px;
  }
  .bar {
    display: flex;
    gap: 10px;
    justify-content: flex-end;
  }
  .nid {
    width: 28px;
    color: var(--ink-3);
    font-weight: 700;
  }
  .tools {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  @media (max-width: 640px) {
    .node {
      flex-wrap: wrap;
    }
  }
</style>
