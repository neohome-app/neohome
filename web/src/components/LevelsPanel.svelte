<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ArrowRightLeft, GripVertical, Layers, Plus, Trash } from "@lucide/svelte";
  import { flip } from "svelte/animate";
  import { del, patch, post, put } from "../lib/api";
  import { roomIcon } from "../lib/icons";
  import { arranged, levelIdeas, levels } from "../lib/layout";
  import { sortable } from "../lib/sortable";
  import { app, loadHome, toast } from "../lib/state.svelte";

  /** Ordre en cours de glisser, tant que le serveur n'a pas répondu. */
  let floorOrder = $state<string[] | null>(null);
  let roomOrder = $state<Record<string, string[]>>({});
  let busy = $state(false);
  let newLevel = $state("");
  let newRoom = $state<Record<string, string>>({});

  const all = $derived.by(() => {
    const h = app.home;
    if (!h) return [];
    const base = levels(h.rooms, h.floors);
    return arranged(base, floorOrder, (l) => l.name).map((l) => ({ ...l, rooms: arranged(l.rooms, roomOrder[l.name], (r) => r.id) }));
  });
  /** Les vrais niveaux ; les pièces « sans niveau » sont à part, toujours en dernier. */
  const named = $derived(all.filter((l) => l.name));
  const loose = $derived(all.find((l) => !l.name)?.rooms ?? []);
  const ideas = $derived(levelIdeas(named.map((l) => l.name)));

  async function run(fn: () => Promise<unknown>, ok?: string) {
    busy = true;
    try {
      await fn();
      await loadHome();
      if (ok) toast(ok, "ok");
      return true;
    } catch (e) {
      toast((e as Error).message, "error", 6000);
      await loadHome();
      return false;
    } finally {
      floorOrder = null;
      roomOrder = {};
      busy = false;
    }
  }

  const url = (name: string) => `/api/floors/${encodeURIComponent(name)}`;
  async function addLevel(name: string) {
    if (!name.trim()) return;
    if (await run(() => post("/api/floors", { name }), tr("Niveau créé"))) newLevel = "";
  }
  function renameLevel(name: string, next: string, input: HTMLInputElement) {
    if (!next.trim() || next.trim() === name) return void (input.value = name);
    void run(() => patch(url(name), { name: next }), tr("Niveau renommé")).then((ok) => !ok && (input.value = name));
  }
  async function addRoom(level: string) {
    const name = (newRoom[level] ?? "").trim();
    if (!name) return;
    if (await run(() => post("/api/rooms", { name, floor: level }), tr("{name} ajoutée", { name }))) newRoom = { ...newRoom, [level]: "" };
  }
  /**
   * On enregistre toujours tout l'ordre affiché, niveaux et pièces : au premier rangement, le serveur quitte
   * son ordre par défaut (pièces chauffées d'abord), et rien ne doit bouger d'autre que ce qu'on a déplacé.
   */
  function save(level?: string, ids?: string[]) {
    const rooms = all.flatMap((l) => (l.name === level && ids ? ids : l.rooms.map((r) => r.id)));
    void run(() => put("/api/layout", { floors: named.map((l) => l.name), rooms }));
  }
</script>

<section class="panel levels wide">
  <div class="intro">
    <h2>{tr("Niveaux et pièces")}</h2>
    <p class="muted">{tr("Un niveau par étage de la maison, et ses pièces dedans. Fais glisser la poignée")} <GripVertical size={14} /> {tr("pour changer l'ordre : l'accueil suit.")}</p>
  </div>

  {#if !named.length && !loose.length}
    <p class="hint">{tr("Commence par créer un niveau : même une maison de plain-pied en a un.")}</p>
  {/if}

  <!-- Les niveaux côte à côte, tous de la même hauteur ; le dernier bloc sert à en créer un. -->
  <div class="stack" use:sortable={{ enabled: !busy, item: ".level.real", handle: ".lv-grip", ghost: ".lv-head", onmove: (ids) => (floorOrder = ids), ondrop: () => save() }}>
    {#each named as l (l.name)}
      <article class="level real" data-sort={l.name} animate:flip={{ duration: 180 }}>
        <header class="lv-head">
          <span class="grip lv-grip" title={tr("Glisser pour déplacer le niveau")}><GripVertical size={18} /></span>
          <span class="lv-ic"><Layers size={17} /></span>
          <input class="input bare lv-name" value={l.name} maxlength="40" aria-label={tr("Nom du niveau {name}", { name: l.name })} onchange={(e) => renameLevel(l.name, e.currentTarget.value, e.currentTarget)} />
          <span class="faint small">{tr("{length} pièce", { length: l.rooms.length })}{l.rooms.length > 1 ? "s" : ""}</span>
          {#if !l.rooms.length}<button class="btn ghost small" aria-label={tr("Supprimer le niveau {name}", { name: l.name })} disabled={busy} onclick={() => run(() => del(url(l.name)), tr("Niveau supprimé"))}><Trash /></button>{/if}
        </header>
        <div class="rooms" use:sortable={{ enabled: !busy, item: ".room", handle: ".r-grip", onmove: (ids) => (roomOrder = { ...roomOrder, [l.name]: ids }), ondrop: (ids) => save(l.name, ids) }}>
          {#each l.rooms as r (r.id)}
            {@render room(r, l.name, true)}
          {:else}
            <p class="none faint">{tr("Aucune pièce à ce niveau pour l'instant.")}</p>
          {/each}
        </div>
        <form class="add-room" onsubmit={(e) => (e.preventDefault(), addRoom(l.name))}>
          <input class="input" value={newRoom[l.name] ?? ""} oninput={(e) => (newRoom = { ...newRoom, [l.name]: e.currentTarget.value })} placeholder={tr("Nouvelle pièce")} maxlength="60" aria-label={tr("Nouvelle pièce au niveau {name}", { name: l.name })} />
          <button class="btn small" type="submit" disabled={busy || !(newRoom[l.name] ?? "").trim()} aria-label={tr("Ajouter la pièce au niveau {name}", { name: l.name })}><Plus /> {tr("Ajouter")}</button>
        </form>
      </article>
    {/each}

    {#if loose.length}
      <article class="level loose">
        <header class="lv-head">
          <span class="lv-ic"><Layers size={17} /></span>
          <strong class="lv-title">{tr("Sans niveau")}</strong>
          <span class="faint small">{tr("{length} pièce", { length: loose.length })}{loose.length > 1 ? "s" : ""}</span>
        </header>
        <div class="rooms">
          {#each loose as r (r.id)}{@render room(r, "", false)}{/each}
        </div>
        {#if named.length}<p class="none faint">{tr("Range ces pièces dans un niveau avec le bouton à droite de leur nom.")}</p>{/if}
      </article>
    {/if}
  </div>

  <!-- Créer un niveau : une bande sur toute la largeur, sous les blocs. -->
  <form class="add-level" onsubmit={(e) => (e.preventDefault(), addLevel(newLevel))}>
    <span class="lv-ic"><Plus size={17} /></span>
    <input class="input" bind:value={newLevel} placeholder={tr("Nouveau niveau (Sous-sol, 3e étage…)")} maxlength="40" aria-label={tr("Nom du nouveau niveau")} />
    <button class="btn primary" type="submit" disabled={busy || !newLevel.trim()}><Plus /> {tr("Créer un niveau")}</button>
    {#if ideas.length}
      <span class="ideas">
        {#each ideas as n (n)}<button class="idea" type="button" disabled={busy} onclick={() => addLevel(n)}><Plus size={13} /> {n}</button>{/each}
      </span>
    {/if}
  </form>
</section>

{#snippet room(r: (typeof loose)[number], level: string, grip: boolean)}
  {@const Icon = roomIcon(r.name, r.icon)}
  <div class="room" data-sort={r.id}>
    {#if grip}<span class="grip r-grip" title={tr("Glisser pour déplacer la pièce")}><GripVertical size={16} /></span>{/if}
    <span class="r-ic"><Icon size={16} /></span>
    <input class="input bare r-name" value={r.name} maxlength="60" aria-label={tr("Nom de {name}", { name: r.name })} onchange={(e) => run(() => patch(`/api/rooms/${r.id}`, { name: e.currentTarget.value }), tr("Pièce renommée"))} />
    {#if named.length > (level ? 1 : 0)}
      <label class="move" class:ask={!level} title={tr("Déplacer {name} vers un autre niveau", { name: r.name })}>
        <ArrowRightLeft size={15} /><span class="mv-txt">{level ? tr("Déplacer") : tr("Choisir un niveau")}</span>
        <select aria-label={tr("Niveau de {name}", { name: r.name })} value={level} disabled={busy} onchange={(e) => run(() => patch(`/api/rooms/${r.id}`, { floor: e.currentTarget.value || null }), tr("{name} déplacée", { name: r.name }))}>
          {#if !level}<option value="">{tr("Choisir un niveau…")}</option>{/if}
          {#each named as o (o.name)}<option value={o.name}>{o.name}</option>{/each}
        </select>
      </label>
    {/if}
    {#if r.devices}
      <span class="faint small count">{r.devices} app.</span>
    {:else}
      <button class="btn ghost small" aria-label={tr("Supprimer {name}", { name: r.name })} disabled={busy} onclick={() => run(() => del(`/api/rooms/${r.id}`), tr("Pièce supprimée"))}><Trash /></button>
    {/if}
  </div>
{/snippet}

<style>
  .levels {
    display: grid;
    gap: 14px;
    padding: 18px 20px;
  }
  .levels h2,
  .levels p {
    margin: 0;
  }
  .intro {
    display: grid;
    gap: 6px;
  }
  .muted :global(svg) {
    vertical-align: -2px;
  }
  .hint {
    padding: 12px 14px;
    border-radius: var(--r-m);
    background: var(--accent-soft);
    font-weight: 600;
  }
  /* Les niveaux côte à côte : chaque ligne est remplie, tous les blocs d'une ligne ont la même hauteur. */
  .stack {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    gap: 12px;
  }
  .level {
    container-type: inline-size;
    flex: 1 1 280px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    background: var(--bg);
    overflow: hidden;
  }
  .level.loose {
    border-style: dashed;
  }
  .lv-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 54px;
    padding: 8px 10px;
    background: var(--panel-2, var(--bg-2));
    border-bottom: 1px solid var(--line);
    border-radius: var(--r-m) var(--r-m) 0 0;
  }
  .lv-ic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    flex: none;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .lv-name,
  .lv-title {
    flex: 1;
    min-width: 0;
    font-weight: 700;
    font-size: 1.02rem;
  }
  .lv-title {
    padding: 6px 8px;
  }
  .grip {
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 36px;
    border-radius: 8px;
    color: var(--ink-3);
    cursor: grab;
    touch-action: none;
  }
  .grip:hover {
    background: var(--bg-2);
    color: var(--ink);
  }
  /* Les pièces prennent la hauteur qui reste : « Nouvelle pièce » est toujours en bas du bloc. */
  .rooms {
    display: grid;
    align-content: start;
    flex: 1;
  }
  .room {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    min-height: 50px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  .r-ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 9px;
    background: var(--bg-2);
    color: var(--ink-2);
  }
  .r-name {
    flex: 1;
    min-width: 0;
    font-weight: 600;
  }
  .bare {
    border-color: transparent;
    background: transparent;
    padding: 6px 8px;
  }
  .bare:hover {
    border-color: var(--line);
  }
  /* « Déplacer » : un bouton, avec dessous le menu du téléphone ou de l'ordinateur. */
  .move {
    position: relative;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--bg-2);
    color: var(--ink-2);
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
  }
  .move:hover {
    color: var(--ink);
    border-color: var(--line-2);
  }
  .move.ask {
    background: var(--accent-soft);
    color: var(--accent);
    border-color: transparent;
  }
  .move select {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
    cursor: pointer;
    font-size: 1rem;
  }
  .small {
    font-size: 0.82rem;
    white-space: nowrap;
  }
  .count {
    min-width: 44px;
    text-align: right;
  }
  .none {
    padding: 10px 14px;
    font-size: 0.9rem;
  }
  .add-room {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
    padding: 8px 10px;
  }
  .add-room .input {
    padding: 7px 10px;
    font-size: 0.94rem;
  }
  .add-level {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px;
    border: 1px dashed var(--line-2);
    border-radius: var(--r-m);
  }
  .add-level .input {
    flex: 1 1 240px;
    width: auto;
    max-width: 380px;
  }
  .ideas {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-left: auto;
  }
  .idea {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 5px 11px;
    border-radius: 999px;
    border: 1px dashed var(--line-2);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
  }
  .idea:hover {
    border-style: solid;
    color: var(--ink);
    background: var(--bg-2);
  }
  /* Bloc étroit : « Déplacer » se réduit à son icône, le nom de la pièce garde la place. */
  @container (max-width: 400px) {
    .move .mv-txt {
      display: none;
    }
    .move {
      padding: 4px 9px;
    }
    .count {
      min-width: 0;
    }
  }
</style>
