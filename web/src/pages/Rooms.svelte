<script lang="ts">
  import { Plus } from "@lucide/svelte";
  import { tr } from "../lib/i18n";
  import RoomsBoard from "../components/RoomsBoard.svelte";
  import { app, isAdmin } from "../lib/state.svelte";

  /** « Pièces » : toutes les pièces, rangées par niveau, en grandes cartes. */
  const n = $derived(app.home?.rooms.filter((r) => r.devices).length ?? 0);
</script>

<header class="head">
  <h1>{tr("Pièces")}</h1>
  {#if n}<span class="muted">{n > 1 ? tr("{n} pièces équipées", { n }) : tr("1 pièce équipée")}</span>{/if}
</header>

{#if !app.home}
  <p class="muted">{tr("Lecture de la maison…")}</p>
{:else if !app.home.rooms.length}
  <!-- Les pièces ne se créent plus au premier démarrage (essai du 18/12) : on dit où le faire. -->
  <section class="empty panel">
    <h2>{tr("Aucune pièce pour l'instant")}</h2>
    <p class="muted">{tr("Crée les pièces de ta maison, niveau par niveau, puis range tes appareils dedans.")}</p>
    {#if isAdmin()}<a class="btn primary" href="#/reglages?onglet=maison"><Plus /> {tr("Créer mes pièces")}</a>{/if}
  </section>
{:else}
  <RoomsBoard min={220} />
{/if}

<style>
  .head {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 18px;
  }
  .head h1 {
    margin: 0;
  }
  .empty {
    display: grid;
    justify-items: start;
    gap: 10px;
    max-width: 560px;
    padding: 24px;
  }
  .empty h2,
  .empty p {
    margin: 0;
  }
</style>
