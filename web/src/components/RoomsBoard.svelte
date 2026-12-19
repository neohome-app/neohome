<script lang="ts">
  import { tr } from "../lib/i18n";
  import { GripVertical, Lock, LockOpen } from "@lucide/svelte";
  import { flip } from "svelte/animate";
  import RoomTile from "./RoomTile.svelte";
  import { put } from "../lib/api";
  import { arranged, furnished, levels } from "../lib/layout";
  import { sortable } from "../lib/sortable";
  import { app, isAdmin, loadHome, toast } from "../lib/state.svelte";

  /**
   * Les pièces de la maison, rangées par niveau (accueil et page « Pièces »).
   * `min` : largeur minimale d'une carte de pièce.
   * `hint` : le mot « Tes pièces sont prêtes » d'une maison neuve (pas sur l'accueil, qui a déjà sa carte « premier appareil »).
   */
  let { min = 190, hint = true }: { min?: number; hint?: boolean } = $props();
  const h = $derived(app.home);
  /* ---------- Niveaux et pièces ---------- */
  /** Cadenas ouvert : on range l'accueil (niveaux par leur titre, pièces par leur carte) au lieu de s'en servir. */
  let arranging = $state(false);
  /** Ordre en cours de glisser, tant que le serveur n'a pas confirmé. */
  let floorOrder = $state<string[] | null>(null);
  let roomOrder = $state<Record<string, string[]>>({});
  const everything = $derived.by(() => {
    if (!h) return [];
    return arranged(levels(h.rooms, h.floors), floorOrder, (l) => l.name).map((l) => ({ ...l, rooms: arranged(l.rooms, roomOrder[l.name], (r) => r.id) }));
  });
  // À l'usage, une pièce sans appareil n'a rien à montrer ; quand on range, tout est là.
  // Maison toute neuve (aucune pièce équipée) : on montre les pièces créées, plutôt qu'une page vide.
  const empty = $derived(h ? !h.rooms.some((r) => r.devices) : false);
  const floors = $derived(arranging || empty ? everything.filter((l) => l.rooms.length) : furnished(everything));
  const hidden = $derived(h ? h.rooms.filter((r) => !r.devices).length : 0);

  /** On enregistre tout l'ordre affiché (voir LevelsPanel) : seul ce qu'on a déplacé change de place. */
  async function saveLayout() {
    try {
      await put("/api/layout", { floors: everything.filter((l) => l.name).map((l) => l.name), rooms: everything.flatMap((l) => l.rooms.map((r) => r.id)) });
      await loadHome();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
      await loadHome();
    } finally {
      floorOrder = null;
      roomOrder = {};
    }
  }
</script>

{#if h}
  {#if floors.length}
    <div class="rooms-bar" class:arranging class:start={empty && hint && !arranging}>
      {#if arranging}
        <p class="how"><GripVertical size={16} /> {tr("Fais glisser un niveau par son titre, une pièce par sa carte.")}{#if hidden && !empty}{" "}{tr("Les pièces sans appareil, grisées, n'apparaissent qu'ici.")}{/if}</p>
      {:else if empty && hint}
        <p class="how start">{tr("Tes pièces sont prêtes : ajoute un premier appareil pour les remplir.")} <a class="btn small primary" href="#/ajouter">{tr("Ajouter un appareil")}</a></p>
      {/if}
      {#if isAdmin()}
        <button class="btn small lock" class:primary={arranging} aria-pressed={arranging} onclick={() => (arranging = !arranging)} title={arranging ? tr("Verrouiller l'accueil") : tr("Déverrouiller pour ranger les niveaux et les pièces")}>
          {#if arranging}<LockOpen /> {tr("Terminé")}{:else}<Lock /> {tr("Réorganiser")}{/if}
        </button>
      {/if}
    </div>
  {/if}

  <div class="floors" style:--min="{min}px" class:arranging use:sortable={{ enabled: arranging, item: ".floor:not(.fixed)", handle: ".floor-head", ghost: ".floor-head", onmove: (ids) => (floorOrder = ids), ondrop: () => void saveLayout() }}>
    {#each floors as l (l.name)}
      <section class="floor" class:fixed={!l.name} data-sort={l.name} animate:flip={{ duration: 180 }}>
        <h2 class="section-head floor-head">{#if arranging && l.name}<GripVertical size={18} />{/if}{l.name || (floors.length > 1 ? tr("Autres pièces") : tr("Pièces"))}</h2>
        <div class="grid" use:sortable={{ enabled: arranging, item: ".cell", onmove: (ids) => (roomOrder = { ...roomOrder, [l.name]: ids }), ondrop: () => void saveLayout() }}>
          {#each l.rooms as r (r.id)}
            <div class="cell" data-sort={r.id} animate:flip={{ duration: 180 }}><RoomTile room={r} {arranging} /></div>
          {/each}
        </div>
      </section>
    {/each}
  </div>

{/if}

<style>
  .rooms-bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 12px;
    min-height: 32px;
    margin-bottom: -34px;
    pointer-events: none;
  }
  .rooms-bar > * {
    pointer-events: auto;
  }
  .rooms-bar.arranging {
    position: sticky;
    top: 8px;
    z-index: 5;
    margin-bottom: 14px;
    padding: 8px 8px 8px 14px;
    border-radius: var(--r-m);
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    box-shadow: var(--shadow-1);
  }
  .rooms-bar.start {
    margin-bottom: 14px;
  }
  .how.start {
    flex-wrap: wrap;
    font-weight: 500;
  }
  .how {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: 0.9rem;
    font-weight: 600;
  }
  .how :global(svg) {
    flex: none;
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
  .floor {
    margin-bottom: 22px;
  }
  .floor-head {
    justify-content: flex-start;
    align-items: center;
    gap: 6px;
    /* La place du cadenas, à droite de la première ligne. */
    padding-right: 140px;
    min-height: 32px;
  }
  .floors.arranging .floor-head {
    padding: 6px 10px;
    border-radius: 12px;
    border: 1px dashed var(--line-2);
    background: var(--panel);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .floors.arranging .floor:not(.fixed) .floor-head {
    cursor: grab;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(var(--min), 1fr));
    gap: 12px;
  }
  /* Toutes les cartes d'une même ligne ont la même hauteur. */
  .cell {
    display: grid;
    min-width: 0;
  }
  @media (max-width: 640px) {
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
