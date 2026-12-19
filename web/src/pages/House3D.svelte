<script lang="ts">
  // Le plan vient du serveur : chaque maison a le sien (fichier house3d.json), aucune n'est livrée avec NeoHome.
  import { tr } from "../lib/i18n";
  import { onMount } from "svelte";
  import { api } from "../lib/api";
  import type { Floor } from "../lib/house3d";
  import House3DView from "./House3DView.svelte";

  let plan = $state<Floor | null>(null);
  let failed = $state(false);
  onMount(async () => {
    try {
      plan = await api<Floor>("GET", "/api/house3d");
    } catch {
      failed = true;
    }
  });
</script>

{#if plan}
  <House3DView {plan} />
{:else if failed}
  <p class="muted">{tr("Pas de plan 3D pour cette maison.")}</p>
{:else}
  <p class="muted">{tr("Construction de la maison…")}</p>
{/if}
