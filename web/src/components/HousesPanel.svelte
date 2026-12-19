<script lang="ts">
  import { tr } from "../lib/i18n";
  import { House, Plus, Trash } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { houseHost, houses, loadHouses, saveHouses } from "../lib/houses.svelte";
  import { app, toast } from "../lib/state.svelte";

  /** Mes maisons : les autres NeoHome de ce compte. On passe de l'une à l'autre par le nom de la maison, en haut du menu. */
  let name = $state("");
  let url = $state("");
  let busy = $state(false);
  const here = $derived(app.home?.site.name || tr("cette maison"));

  onMount(() => void loadHouses());

  async function save(list: typeof houses.list, done: string) {
    busy = true;
    try {
      await saveHouses(list);
      toast(done, "ok");
      return true;
    } catch (e) {
      toast((e as Error).message, "error", 7000);
      return false;
    } finally {
      busy = false;
    }
  }
  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (await save([...houses.list, { name, url }], tr("{v} ajoutée à tes maisons", { v: name.trim() }))) {
      name = "";
      url = "";
    }
  }
</script>

<section class="panel pad">
  <h2>{tr("Mes maisons")}</h2>
  <p class="muted">{tr("Tu as un autre NeoHome ? Ajoute-le ici : un clic sur « {here} », en haut du menu, t'y emmène. Chaque maison garde sa propre connexion.", { here })}</p>
  {#if houses.list.length}
    <div class="list">
      {#each houses.list as h (h.url)}
        <div class="row node">
          <House size={20} />
          <div class="grow"><div class="title">{h.name}</div><div class="sub">{houseHost(h.url)}</div></div>
          <a class="btn small" href={h.url}>{tr("Ouvrir")}</a>
          <button class="btn ghost small" disabled={busy} onclick={() => save(houses.list.filter((x) => x.url !== h.url), tr("{name} retirée de tes maisons", { name: h.name }))} aria-label={tr("Retirer {name} de mes maisons", { name: h.name })}><Trash /></button>
        </div>
      {/each}
    </div>
  {/if}
  <form class="add" onsubmit={add}>
    <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={name} placeholder={tr("Maison de vacances")} maxlength="40" required /></label>
    <label class="field grow"><span>{tr("Adresse")}</span><input class="input" bind:value={url} placeholder="https://maison.exemple.fr" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" maxlength="300" required /></label>
    <button class="btn primary" type="submit" disabled={busy || !name.trim() || !url.trim()}><Plus size={18} /> {tr("Ajouter")}</button>
  </form>
  <p class="help">{tr("L'adresse est celle où tu ouvres l'autre maison dans ton navigateur. Pour une maison sans adresse à elle, c'est le lien de Réglages → Maison et pièces → Accès à distance. Pense à faire pareil dans l'autre maison pour pouvoir revenir.")}</p>
</section>

<style>
  .pad {
    padding: 18px;
    display: grid;
    gap: 12px;
  }
  .add {
    display: grid;
    grid-template-columns: minmax(120px, 1fr) minmax(160px, 2fr) auto;
    gap: 10px;
    align-items: end;
  }
  @media (max-width: 640px) {
    .add {
      grid-template-columns: 1fr;
    }
    .node {
      flex-wrap: wrap;
    }
  }
</style>
