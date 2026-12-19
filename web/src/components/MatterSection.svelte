<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { roomLabel } from "../lib/layout";
  import { CirclePlus, Info, Radio, Trash } from "@lucide/svelte";
  import { untrack } from "svelte";
  import { ApiError, del, get, post } from "../lib/api";
  import { kindIcon } from "../lib/icons";
  import { app, loadAll, toast } from "../lib/state.svelte";

  type MNode = {
    nodeId: number;
    title: string;
    vendor: string | null;
    product: string | null;
    available: boolean;
    bridge: boolean;
    kind: string;
    readings: string[];
    owner: { id: string; name: string } | null;
    isNew: boolean;
  };
  type MState = {
    configured: boolean;
    connected: boolean;
    sdk: string | null;
    bluetooth: boolean;
    thread: { reachable: boolean; state: string | null; networkName: string | null; credentialsSet: boolean };
    commissioning: { active: boolean; startedAt: number | null };
    events: Array<{ t: number; level: string; msg: string }>;
    nodes: MNode[];
  };

  let st = $state<MState | null>(null);
  let busy = $state(false);
  let code = $state("");
  let now = $state(Date.now());
  let confirmRm = $state<number | null>(null);
  let adopting = $state<{ nodeId: number; name: string; room: string } | null>(null);

  async function load() {
    try {
      st = await get<MState>("/api/matter");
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
      if ((pairing && n % 2 === 0) || n % 30 === 0) void load();
    }, 1000);
    return () => clearInterval(t);
  });
  $effect(() => {
    const m = app.matter as MState | null;
    if (m) untrack(() => (st = m));
  });

  const pairing = $derived(Boolean(st?.commissioning.active));
  const elapsed = $derived(st?.commissioning.startedAt ? Math.max(0, Math.round((now - st.commissioning.startedAt) / 1000)) : 0);
  const codeOk = $derived(/^MT:[0-9A-Z.\-]{10,}$/i.test(code.trim()) || /^(\d{11}|\d{21})$/.test(code.replace(/[\s-]/g, "")));
  const threadLabel = $derived(
    !st?.thread.reachable ? tr("routeur Thread injoignable") : st.thread.state === "leader" || st.thread.state === "router" ? tr("Thread : {v} ({v2})", { v: st.thread.networkName ?? tr("réseau"), v2: st.thread.state === "leader" ? tr("chef du réseau") : tr("routeur") }) : tr("Thread : {v}", { v: st.thread.state ?? tr("état inconnu") }),
  );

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
  /**
   * Ce que NeoHome répond quand il n'y a rien à appairer (« cet appareil est déjà relié : c'est la lampe du
   * salon »). Ce n'est pas une panne : le message reste affiché sous le code, au lieu d'une alerte rouge qui
   * disparaît. Sans lui, on attendait trois minutes un appareil qui ne s'annonce plus.
   */
  let note = $state<string | null>(null);
  async function pair() {
    busy = true;
    note = null;
    try {
      await post("/api/matter/commission", { code: code.trim() });
      code = "";
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) note = e.message;
      else toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  async function remove(n: MNode) {
    if (confirmRm !== n.nodeId) {
      confirmRm = n.nodeId;
      setTimeout(() => confirmRm === n.nodeId && (confirmRm = null), 6000);
      return;
    }
    confirmRm = null;
    await act(() => del(`/api/matter/nodes/${n.nodeId}`), tr("{v} retiré du réseau Matter", { v: n.owner?.name ?? n.title }));
  }

  function startAdopt(n: MNode) {
    adopting = { nodeId: n.nodeId, name: n.product ?? n.title, room: app.home?.rooms[0]?.id ?? "" };
  }
  async function doAdopt() {
    if (!adopting) return;
    const a = adopting;
    await act(async () => {
      await post(`/api/matter/nodes/${a.nodeId}/adopt`, { name: a.name, room: a.room });
      adopting = null;
      await loadAll();
    }, tr("{name} ajouté à la maison 🎉", { name: a.name }));
  }
</script>

<section class="matter">
  <div class="section-head">
    <h2>Matter <small>{st?.sdk ? tr("matter-server · {sdk}", { sdk: st.sdk }) : ""}</small></h2>
    {#if st?.configured}<span class="pill {st.connected ? 'ok' : 'bad'}">{st.connected ? tr("connecté") : tr("ne répond pas")}</span>{/if}
  </div>

  {#if !st}
    <p class="muted">{tr("Lecture…")}</p>
  {:else if !st.configured}
    <div class="panel pad card">
      <p>{tr("Matter n'est pas encore branché. Il faut :")}</p>
      <ol class="steps">
        <li>{tr("matter-server sur le Pi (installé avec NeoHome :")} <code>sudo neohome-setup --matter</code>) ;</li>
        <li>{tr("pour les appareils Thread (ampoules IKEA, capteurs sur pile) : une clé en firmware Thread et le routeur Thread ;")}</li>
        <li>{tr("l'adresse du serveur dans NeoHome (")}<code>MATTER_URL</code>{tr("), puis un redémarrage.")}</li>
      </ol>
    </div>
  {:else if !st.connected}
    <div class="panel pad card">
      <p>{tr("NeoHome n'arrive pas à joindre le serveur Matter.")}</p>
      <p class="muted">{tr("Vérifie que le service")} <code>neohome-matter</code> {tr("tourne. Les appareils déjà appairés reviennent tout seuls.")}</p>
    </div>
  {:else if pairing}
    <div class="live panel">
      <span class="ring"><Radio size={38} /></span>
      <h2>{tr("Appairage en cours")}</h2>
      <p class="muted">{tr("Laisse l'appareil sous tension, près du Pi. NeoHome le rejoint en Bluetooth, lui donne le réseau de la maison, puis lit ce qu'il sait faire.")}</p>
      <p class="count num">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</p>
      <button class="btn" disabled={busy} onclick={() => act(() => post("/api/matter/commission/cancel", {}))}>{tr("Annuler")}</button>
      {#if st.events.length}
        <ol class="events">{#each [...st.events].reverse().slice(0, 6) as e, i (i)}<li class={e.level}><time>{new Date(e.t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>{e.msg}</li>{/each}</ol>
      {/if}
    </div>
  {:else}
    <form class="panel pad card" onsubmit={(e) => (e.preventDefault(), codeOk && pair())}>
      <h3><CirclePlus size={20} /> {tr("Ajouter un appareil Matter")}</h3>
      <ol class="steps">
        <li>{tr("Branche l'appareil (ampoule vissée et allumée, prise branchée, piles mises) : neuf, il attend d'être appairé.")}</li>
        <li>{tr("Recopie le code à 11 chiffres imprimé sous le QR code Matter (sur l'appareil, sa notice ou sa boîte).")}</li>
        <li>{tr("NeoHome fait le reste : ça prend une à deux minutes.")}</li>
      </ol>
      <label class="field"><span>{tr("Code Matter")}</span><input class="input num" bind:value={code} placeholder="1234-567-8901" autocomplete="off" inputmode="numeric" maxlength="200" /></label>
      <p class="help">
        {st.bluetooth ? tr("Bluetooth actif") : tr("Bluetooth absent : seuls les appareils déjà sur le Wi-Fi pourront s'appairer")} {tr("· {threadLabel}. Un appareil déjà relié à une autre box (Apple, Google, Alexa, IKEA) doit d'abord y être retiré, ou remis à zéro.", { threadLabel })}
      </p>
      {#if note}<p class="note" role="status"><Info size={18} /> <span>{note}</span></p>{/if}
      <button class="btn primary" type="submit" disabled={busy || !codeOk}>{tr("Appairer")}</button>
      {#if st.events.length}
        <ol class="events">{#each [...st.events].reverse().slice(0, 3) as e, i (i)}<li class={e.level}><time>{new Date(e.t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</time>{e.msg}</li>{/each}</ol>
      {/if}
    </form>
  {/if}

  {#if st?.configured && st.nodes.length}
    <div class="list devs">
      {#each st.nodes as n (n.nodeId)}
        {@const K = kindIcon(n.kind)}
        <div class="row node">
          <K size={20} />
          <div class="grow">
            <div class="title">{n.owner?.name ?? n.title}{#if n.isNew}<span class="pill ok new">{tr("nouveau")}</span>{/if}</div>
            <div class="sub">{n.title}{n.bridge ? tr(" · pont") : ""}{n.available ? "" : tr(" · ne répond plus")}</div>
          </div>
          <span class="tools">
            {#if n.owner}
              <a class="btn ghost small" href="#/appareils/{n.owner.id}">{tr("Voir")}</a>
            {:else}
              <button class="btn primary small" onclick={() => startAdopt(n)}>{tr("Ajouter à la maison")}</button>
            {/if}
            <button class="btn danger small" class:confirm={confirmRm === n.nodeId} disabled={busy} onclick={() => remove(n)}><Trash /> {confirmRm === n.nodeId ? tr("Confirmer") : tr("Retirer")}</button>
          </span>
        </div>
        {#if adopting?.nodeId === n.nodeId}
          <form class="row adopt" onsubmit={(e) => (e.preventDefault(), doAdopt())}>
            <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={adopting.name} maxlength="80" /></label>
            <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={adopting.room}>{#each app.home?.rooms ?? [] as r (r.id)}<option value={r.id}>{roomLabel(r)}</option>{/each}</select></label>
            <div class="bar"><button type="button" class="btn" onclick={() => (adopting = null)}>{tr("Annuler")}</button><button class="btn primary" type="submit" disabled={busy || !adopting.name || !adopting.room}>{tr("Ajouter")}</button></div>
          </form>
        {/if}
      {/each}
    </div>
    <p class="help">{tr("Retirer un appareil le sort du réseau Matter de NeoHome (il faudra le remettre à zéro pour le réappairer) ; pour l'effacer de la maison, passe par sa fiche.")}</p>
  {:else if st?.connected}
    <p class="muted">{tr("Aucun appareil Matter pour l'instant.")}</p>
  {/if}
</section>

<style>
  .matter {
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
  .field {
    display: grid;
    gap: 4px;
    max-width: 320px;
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
  .note {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    margin: 0;
    padding: 12px 14px;
    border-radius: 12px;
    background: var(--ember-soft);
    border: 1px solid color-mix(in srgb, var(--ember) 35%, transparent);
    color: var(--ink);
    line-height: 1.4;
  }
  .note :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--ember);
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
