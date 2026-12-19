<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import ZigbeeNetworkPicker from "../components/ZigbeeNetworkPicker.svelte";
  import { defaultNet, type ZigbeeNet } from "../lib/zigbee";
  import { ArrowLeft, BadgeCheck, Check, ChevronRight, Radio, Search } from "@lucide/svelte";
  import Info from "../components/Info.svelte";
  import Sheet from "../components/Sheet.svelte";
  import { get, post } from "../lib/api";
  import { kindIcon } from "../lib/icons";
  import { app, isAdmin, loadAll, toast } from "../lib/state.svelte";

  type Found = { ref: string; protocol: "zwave" | "zigbee" | "wifi"; title: string; kind: string; kindLabel: string; suggestedName: string; ready: boolean; fresh: boolean; catalog: { id: string; level: "verified" | "compatible" } | null; note: string | null };
  type Radios = Record<"zwave" | "zigbee" | "wifi", { available: boolean; listening: boolean; error: string | null }>;
  type AddState = { active: boolean; startedAt: number | null; endsAt: number | null; radios: Radios; needsPin: boolean; found: Found[] };
  type Card = { id: string; protocol: "zwave" | "zigbee"; brand: string; model: string; description: string; type: string; typeLabel: string; level: "verified" | "compatible" };
  type Detail = Card & { capabilities: string[]; pairing: { steps: string[]; ours: string | null; manufacturer: string | null }; notes: string | null; verifiedSince: string | null };
  type Facets = { total: number; verified: number; brands: Array<{ key: string; name: string; count: number }>; types: Array<{ type: string; label: string; count: number }> };

  const admin = isAdmin();
  const LINK = { zwave: "Z-Wave", zigbee: "Zigbee", wifi: "Wi-Fi" } as const;
  // Types proposés quand NeoHome s'est trompé (les plus courants d'abord).
  const KINDS: Array<[string, string]> = [["plug", tr("Prise")], ["switch", tr("Interrupteur")], ["light", tr("Éclairage")], ["cover", tr("Volet roulant")], ["sensor", tr("Capteur")], ["contact", tr("Détecteur d'ouverture")], ["motion", tr("Détecteur de mouvement")], ["leak", tr("Détecteur de fuite d'eau")], ["smoke", tr("Détecteur de fumée")], ["trv", tr("Tête de radiateur")], ["thermostat", tr("Thermostat")], ["repeater", tr("Répéteur")], ["meter", tr("Compteur électrique")], ["other", tr("Autre")]];

  /* ---------- Recherche d'un appareil ---------- */
  let st = $state<AddState | null>(null);
  let busy = $state(false);
  let now = $state(Date.now());
  let pin = $state("");
  /** Fiche du catalogue d'où la recherche a été lancée : sa procédure reste affichée. */
  let guide = $state<Detail | null>(null);
  let picked = $state<Found | null>(null);
  let pickOpen = $state(false);
  let form = $state({ name: "", room: "", kind: "" });
  let changeKind = $state(false);
  let added = $state<{ id: string; name: string } | null>(null);

  async function load() {
    if (!admin) return;
    try {
      st = await get<AddState>("/api/add");
    } catch {
      /* serveur plus ancien : la page reste sur le catalogue */
    }
  }
  $effect(() => {
    void load();
    const t = setInterval(() => {
      now = Date.now();
      if (st?.active) void load();
    }, 1500);
    return () => clearInterval(t);
  });

  // Plusieurs clés Zigbee : on choisit celle qui écoute, pour décider où l'appareil ira.
  let zNets = $state<ZigbeeNet[]>([]);
  let zChoice = $state("");
  $effect(() => {
    if (!admin) return;
    void get<{ networks?: ZigbeeNet[] }>("/api/zigbee")
      .then((z) => {
        zNets = z.networks ?? [];
        if (zNets.length > 1) zChoice = defaultNet(zNets);
      })
      .catch(() => {});
  });

  async function start(protocol?: "zwave" | "zigbee") {
    busy = true;
    added = null;
    try {
      st = await post<AddState>("/api/add/start", { ...(protocol ? { protocol } : {}), ...(zNets.length > 1 && zChoice && protocol !== "zwave" ? { zigbeeNetwork: zChoice } : {}) });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
  async function stop() {
    busy = true;
    try {
      st = await post<AddState>("/api/add/stop");
      guide = null;
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = false;
    }
  }
  async function sendPin() {
    try {
      st = await post<AddState>("/api/add/pin", { pin });
      pin = "";
      toast(tr("Code envoyé"), "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  function pick(f: Found) {
    picked = f;
    pickOpen = true;
    changeKind = false;
    form = { name: f.suggestedName, room: app.home?.rooms[0]?.id ?? "", kind: f.kind };
  }
  async function adopt() {
    if (!picked) return;
    busy = true;
    try {
      const d = await post<{ id: string; name: string }>("/api/add/adopt", { ref: picked.ref, name: form.name.trim(), room: form.room, kind: changeKind ? form.kind : undefined });
      added = { id: d.id, name: d.name };
      pickOpen = false;
      toast(tr("{name} est dans la maison 🎉", { name: d.name }), "ok");
      await Promise.all([load(), loadAll()]);
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }

  const left = $derived(st?.endsAt ? Math.max(0, Math.round((st.endsAt - now) / 1000)) : 0);
  const fresh = $derived((st?.found ?? []).filter((f) => f.fresh));
  const waiting = $derived((st?.found ?? []).filter((f) => !f.fresh));
  const radioErrors = $derived(st ? Object.values(st.radios).map((r) => r.error).filter((e): e is string => Boolean(e)) : []);
  const listening = $derived(st ? (Object.keys(st.radios) as Array<keyof Radios>).filter((k) => st!.radios[k].listening).map((k) => LINK[k]) : []);

  /* ---------- Catalogue ---------- */
  let q = $state("");
  let type = $state("");
  let brand = $state("");
  let verifiedOnly = $state(false);
  let cards = $state<Card[]>([]);
  let total = $state(0);
  let facets = $state<Facets | null>(null);
  let loadingCards = $state(false);
  let detail = $state<Detail | null>(null);
  let detailOpen = $state(false);
  let seq = 0;

  const query = (offset: number) => {
    const p = new URLSearchParams({ offset: String(offset), limit: "30" });
    if (q.trim()) p.set("q", q.trim());
    if (type) p.set("type", type);
    if (brand) p.set("brand", brand);
    if (verifiedOnly) p.set("verified", "1");
    return `/api/catalog?${p}`;
  };
  async function search(more = false) {
    const mine = ++seq;
    loadingCards = true;
    try {
      const r = await get<{ total: number; items: Card[] }>(query(more ? cards.length : 0));
      if (mine !== seq) return;
      cards = more ? [...cards, ...r.items] : r.items;
      total = r.total;
    } catch (e) {
      if (mine === seq) toast((e as Error).message, "error");
    } finally {
      if (mine === seq) loadingCards = false;
    }
  }
  $effect(() => {
    // Relance à chaque changement de recherche ou de filtre, après une courte pause de frappe.
    void [q, type, brand, verifiedOnly];
    const t = setTimeout(() => void search(), 180);
    return () => clearTimeout(t);
  });
  $effect(() => {
    get<Facets>("/api/catalog/facets")
      .then((f) => (facets = f))
      .catch(() => {});
  });
  async function open(c: Card) {
    try {
      detail = await get<Detail>(`/api/catalog/item?id=${encodeURIComponent(c.id)}`);
      detailOpen = true;
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  async function addFromCatalog() {
    if (!detail) return;
    guide = detail;
    detailOpen = false;
    await start(detail.protocol);
  }
</script>

<a class="back" href="#/appareils"><ArrowLeft size={18} /> {tr("Appareils")}</a>
<header class="head">
  <h1>{tr("Ajouter un appareil")}</h1>
</header>

{#if admin}
  {#if st?.active}
    <section class="panel hero live">
      <span class="ring"><Radio size={36} /></span>
      <h2>{fresh.length ? tr("Appareil trouvé") : tr("NeoHome écoute…")}</h2>
      {#if guide}
        <p class="lead"><b>{guide.brand} {guide.model}</b> : {guide.pairing.ours ?? guide.pairing.steps[1]}</p>
      {:else}
        <p class="lead">{tr("Sur l'appareil : 3 appuis rapides sur son bouton, ou un appui long de 5 secondes selon le modèle.")}</p>
      {/if}
      {#if !fresh.length}<p class="count num" aria-label={tr("Temps restant")}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>{/if}
      {#if st.needsPin}
        <form class="pinform" onsubmit={(e) => (e.preventDefault(), sendPin())}>
          <label class="field"><span>{tr("Cet appareil demande son code : les 5 premiers chiffres imprimés sur son étiquette")}</span><input class="input" inputmode="numeric" maxlength="5" placeholder="12345" bind:value={pin} /></label>
          <button class="btn primary" type="submit" disabled={pin.length !== 5}>{tr("Envoyer")}</button>
        </form>
      {/if}
      {#each radioErrors as e (e)}<p class="warn">{e}</p>{/each}
      <div class="foot">
        {#if listening.length}<span class="faint">{tr("À l'écoute :")} {listening.join(" · ")}</span>{/if}
        <button class="btn" disabled={busy} onclick={stop}>{tr("Arrêter la recherche")}</button>
      </div>
    </section>
  {:else}
    <section class="panel hero">
      <span class="ring idle"><Radio size={36} /></span>
      {#if added}
        <h2><Check size={22} /> {tr("{name} est dans la maison", { name: added.name })}</h2>
        <p class="lead"><a href="#/appareils/{added.id}">{tr("Voir l'appareil")}</a></p>
      {:else}
        <h2>{tr("Prépare ton appareil, puis lance la recherche")}</h2>
        <p class="lead">{tr("Branche-le ou mets ses piles, et garde-le près de toi. Pas besoin de savoir comment il communique : NeoHome écoute tout en même temps.")}</p>
      {/if}
      <ZigbeeNetworkPicker networks={zNets} bind:value={zChoice} disabled={busy} />
      <button class="btn primary big" disabled={busy} onclick={() => start()}><Search size={20} /> {added ? tr("Ajouter un autre appareil") : tr("Chercher mon appareil")}</button>
    </section>
  {/if}

  {#if fresh.length || waiting.length}
    <section>
      {#if fresh.length}
        <h2 class="section-head">{tr("Trouvé à l'instant")}</h2>
        <div class="list">
          {#each fresh as f (f.ref)}{@render foundRow(f)}{/each}
        </div>
      {/if}
      {#if waiting.length}
        <h2 class="section-head">{tr("Déjà connus, pas encore rangés")} <Info text={tr("Ces appareils sont déjà reliés à NeoHome mais ne sont dans aucune pièce : ils n'apparaissent nulle part tant que tu ne les as pas rangés.")} /></h2>
        <div class="list">
          {#each waiting as f (f.ref)}{@render foundRow(f)}{/each}
        </div>
      {/if}
    </section>
  {/if}
{/if}

{#snippet foundRow(f: Found)}
  {@const K = kindIcon(f.kind)}
  <div class="row">
    <span class="ki"><K size={22} /></span>
    <div class="grow">
      <div class="title">{f.title} {#if f.catalog?.level === "verified"}<span class="pill ok"><BadgeCheck size={14} /> {tr("Vérifié")}</span>{/if}</div>
      <div class="sub">{f.kindLabel}{f.note ? ` · ${f.note}` : ""}</div>
    </div>
    <button class="btn primary small" disabled={!f.ready || busy} onclick={() => pick(f)}>{f.ready ? tr("Ranger dans une pièce") : tr("Patiente…")}</button>
  </div>
{/snippet}

<section class="catalog">
  <h2 class="section-head">{tr("Mon appareil est-il compatible ?")}{#if facets}<small>{facets.total.toLocaleString(locale)} {tr("modèles connus")}</small>{/if}</h2>
  <label class="search"><Search size={18} /><input class="input" placeholder={tr("Marque, référence ou type : « IKEA », « Fibaro », « prise »…")} bind:value={q} aria-label={tr("Chercher dans le catalogue")} /></label>
  <div class="filters">
    <div class="chips" role="group" aria-label={tr("Type d'appareil")}>
      <button class="chip" class:on={!type} onclick={() => (type = "")}>{tr("Tout")}</button>
      {#each facets?.types ?? [] as t (t.type)}
        <button class="chip" class:on={type === t.type} onclick={() => (type = type === t.type ? "" : t.type)}>{t.label}</button>
      {/each}
    </div>
    <div class="more">
      <select class="input" bind:value={brand} aria-label={tr("Marque")}>
        <option value="">{tr("Toutes les marques")}</option>
        {#each facets?.brands ?? [] as b (b.key)}<option value={b.name}>{b.name} ({b.count})</option>{/each}
      </select>
      <button class="chip" class:on={verifiedOnly} onclick={() => (verifiedOnly = !verifiedOnly)}><BadgeCheck size={16} /> {tr("Vérifiés seulement")}</button>
    </div>
  </div>

  {#if cards.length}
    <p class="muted count-line">{total.toLocaleString(locale)} {tr("modèle")}{total > 1 ? "s" : ""}</p>
    <div class="grid">
      {#each cards as c (c.id)}
        {@const K = kindIcon(c.type === "heating" ? "trv" : c.type)}
        <button class="card" onclick={() => open(c)}>
          <span class="ki"><K size={22} /></span>
          <span class="grow">
            <span class="brand">{c.brand}</span>
            <span class="model">{c.model}</span>
            <span class="desc">{c.description}</span>
            <span class="tags">
              <span class="pill">{c.typeLabel}</span>
              <span class="pill">{LINK[c.protocol]}</span>
              {#if c.level === "verified"}<span class="pill ok"><BadgeCheck size={14} /> {tr("Vérifié")}</span>{:else}<span class="pill">{tr("Compatible")}</span>{/if}
            </span>
          </span>
          <ChevronRight size={18} />
        </button>
      {/each}
    </div>
    {#if cards.length < total}<button class="btn more-btn" disabled={loadingCards} onclick={() => search(true)}>{tr("Afficher plus")}</button>{/if}
  {:else if !loadingCards}
    <p class="muted empty">{tr("Aucun modèle ne correspond. Ça ne veut pas dire qu'il ne marchera pas : beaucoup d'appareils se font reconnaître tout seuls.")}</p>
  {/if}
  {#if admin}
    <p class="help notlisted">{tr("Ton appareil n'est pas dans la liste ?")} <button class="linklike" onclick={() => start()}>{tr("Lance quand même la recherche")}</button> {tr(": NeoHome lit ce que l'appareil annonce et te montre ce qu'il sait faire.")}</p>
    <p class="help">{tr("Retirer un appareil, en remplacer un ou l'ajouter par son adresse :")} <a href="#/reseau">{tr("Réseau (avancé)")}</a>.</p>
  {/if}
</section>

<Sheet bind:open={detailOpen} title={detail ? `${detail.brand} ${detail.model}` : tr("Fiche")}>
  {#if detail}
    <div class="fiche">
    <p class="desc-big">{detail.description}</p>
    <div class="tags">
      <span class="pill">{detail.typeLabel}</span>
      <span class="pill">{LINK[detail.protocol]}</span>
      {#if detail.level === "verified"}<span class="pill ok"><BadgeCheck size={14} /> {tr("Vérifié")}</span>{:else}<span class="pill">{tr("Compatible")}</span>{/if}
    </div>
    <p class="muted">
      {#if detail.level === "verified"}{tr("Cet appareil a réellement été installé et utilisé avec NeoHome.")}{:else}{tr("Ce modèle est connu : il devrait fonctionner, mais personne ne l'a encore essayé avec NeoHome.")}{/if}
    </p>
    {#if detail.notes}<p>{detail.notes}</p>{/if}
    {#if detail.capabilities.length}
      <h3>{tr("Ce qu'il sait faire")}</h3>
      <div class="tags">{#each detail.capabilities as c (c)}<span class="pill">{c}</span>{/each}</div>
    {/if}
    <h3>{tr("Pour l'ajouter")}</h3>
    {#if detail.pairing.ours}
      <ol class="steps"><li>{detail.pairing.steps[0]}</li><li>{detail.pairing.ours}</li></ol>
    {:else}
      <ol class="steps">{#each detail.pairing.steps as s (s)}<li>{s}</li>{/each}</ol>
    {/if}
    {#if detail.pairing.manufacturer}
      <details class="maker"><summary>{tr("Notice du fabricant (en anglais)")}</summary><p>{detail.pairing.manufacturer}</p></details>
    {/if}
    </div>
  {/if}
  {#snippet footer()}
    {#if admin}<button class="btn primary" disabled={busy} onclick={addFromCatalog}>{tr("Ajouter cet appareil")}</button>{/if}
  {/snippet}
</Sheet>

<Sheet bind:open={pickOpen} title={picked?.title ?? tr("Nouvel appareil")}>
  {#if picked}
    <form class="form" onsubmit={(e) => (e.preventDefault(), adopt())}>
      <label class="field"><span>{tr("Son nom")}</span><input class="input" bind:value={form.name} maxlength="80" required /></label>
      <div class="field">
        <span>{tr("Sa pièce")}</span>
        <div class="chips wrap">
          {#each app.home?.rooms ?? [] as r (r.id)}
            <button type="button" class="chip" class:on={form.room === r.id} onclick={() => (form.room = r.id)}>{r.name}{#if r.floor}<span class="lvl"> · {r.floor}</span>{/if}</button>
          {/each}
        </div>
      </div>
      {#if changeKind}
        <label class="field"><span>{tr("C'est…")}</span><select class="input" bind:value={form.kind}>{#each KINDS as [k, l] (k)}<option value={k}>{l}</option>{/each}</select></label>
      {:else}
        <p class="muted">{tr("Reconnu comme :")} <b>{picked.kindLabel}</b>. <button type="button" class="linklike" onclick={() => (changeKind = true)}>{tr("Ce n'est pas ça ?")}</button></p>
      {/if}
      <button class="btn primary" type="submit" disabled={busy || !form.name.trim() || !form.room}>{tr("Ajouter à la maison")}</button>
      <button class="btn ghost" type="button" onclick={() => (pickOpen = false)}>{tr("Plus tard")}</button>
    </form>
  {/if}
</Sheet>

<style>
  .lvl {
    font-weight: 500;
    opacity: 0.7;
  }
  .back {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    text-decoration: none;
    color: var(--ink-2);
    font-weight: 700;
    margin-bottom: 6px;
  }
  .hero {
    display: grid;
    justify-items: center;
    gap: 10px;
    text-align: center;
    padding: 28px 20px;
  }
  .hero h2 {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
  }
  .lead {
    max-width: 52ch;
    color: var(--ink-2);
    margin: 0;
  }
  .ring {
    position: relative;
    display: grid;
    place-items: center;
    width: 84px;
    height: 84px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ring.idle {
    background: var(--panel-2);
    color: var(--ink-2);
  }
  .live .ring::after {
    content: "";
    position: absolute;
    inset: -6px;
    border-radius: 50%;
    border: 2px solid var(--accent);
    animation: pulse 1.8s ease-out infinite;
  }
  @keyframes pulse {
    from {
      transform: scale(0.85);
      opacity: 0.9;
    }
    to {
      transform: scale(1.35);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .live .ring::after {
      animation: none;
    }
  }
  .count {
    font-family: var(--display);
    font-size: 1.6rem;
    font-weight: 700;
    margin: 0;
  }
  .btn.big {
    padding: 14px 22px;
    font-size: 1.05rem;
  }
  .pinform {
    display: flex;
    gap: 10px;
    align-items: end;
    flex-wrap: wrap;
    justify-content: center;
    text-align: left;
  }
  .warn {
    color: var(--amber);
    font-weight: 600;
    margin: 0;
  }
  .foot {
    display: flex;
    gap: 14px;
    align-items: center;
    flex-wrap: wrap;
    justify-content: center;
    margin-top: 4px;
  }
  .ki {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: 12px;
    background: var(--panel-2);
    color: var(--ink-2);
    flex: none;
  }
  .row .title .pill {
    margin-left: 6px;
    vertical-align: middle;
  }
  .pill :global(svg) {
    vertical-align: -2px;
  }
  .catalog {
    margin-top: 28px;
  }
  .head {
    margin-bottom: 16px;
  }
  section {
    margin-bottom: 22px;
  }
  .search {
    position: relative;
    display: block;
    margin-bottom: 10px;
    max-width: 620px;
  }
  .search :global(svg) {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--ink-3);
  }
  .search input {
    padding-left: 40px;
  }
  .filters {
    display: grid;
    gap: 10px;
    margin-bottom: 12px;
  }
  .chips {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  /* Sur un téléphone, les types défilent sur une ligne au lieu d'empiler quatre rangées. */
  @media (max-width: 700px) {
    .chips:not(.wrap) {
      flex-wrap: nowrap;
      overflow-x: auto;
      padding-bottom: 4px;
      scrollbar-width: none;
    }
  }
  .chips.wrap {
    flex-wrap: wrap;
    overflow: visible;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    border: 1px solid var(--line-2);
    background: var(--panel);
    color: var(--ink-2);
    border-radius: 999px;
    padding: 7px 13px;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .chip.on {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .more {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .more select {
    max-width: 260px;
  }
  .count-line {
    margin: 0 0 8px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 10px;
  }
  .card {
    display: flex;
    align-items: center;
    gap: 12px;
    text-align: left;
    border: 1px solid var(--line);
    background: var(--panel);
    border-radius: var(--r-m);
    padding: 12px;
    font: inherit;
    color: var(--ink);
    cursor: pointer;
  }
  .card:hover {
    border-color: var(--line-2);
  }
  .card .grow {
    display: grid;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .brand {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .model {
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .desc {
    color: var(--ink-2);
    font-size: 0.92rem;
  }
  .tags {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 6px;
  }
  .more-btn {
    margin: 14px auto 0;
    display: block;
  }
  .empty,
  .notlisted {
    margin-top: 14px;
  }
  .linklike {
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-weight: 700;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
  }
  .desc-big {
    font-size: 1.05rem;
    margin: 0 0 8px;
  }
  .fiche h3 {
    margin: 18px 0 8px;
  }
  .fiche p {
    margin: 10px 0 0;
  }
  .fiche .desc-big {
    margin: 0 0 8px;
  }
  .steps {
    padding-left: 20px;
    display: grid;
    gap: 6px;
  }
  .maker summary {
    cursor: pointer;
    color: var(--ink-2);
    font-weight: 700;
  }
  .form {
    display: grid;
    gap: 14px;
  }
</style>
