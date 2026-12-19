<script lang="ts">
  import { tr } from "../lib/i18n";
  import Sheet from "./Sheet.svelte";
  import { post } from "../lib/api";
  import { app, loadAll, toast } from "../lib/state.svelte";

  let { open = $bindable(false) }: { open?: boolean } = $props();
  let form = $state({ name: "", room: "", snapshotUrl: "", user: "", password: "" });
  let busy = $state(false);
  const rooms = $derived(app.home?.rooms ?? []);
  $effect(() => {
    if (open && !form.room) form.room = rooms[0]?.id ?? "";
  });

  async function save() {
    busy = true;
    try {
      await post("/api/cameras", form);
      toast(tr("Caméra ajoutée : son image apparaît dans la pièce"), "ok", 6000);
      open = false;
      form = { name: "", room: form.room, snapshotUrl: "", user: "", password: "" };
      await loadAll();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title={tr("Ajouter une caméra")}>
  <form class="form" onsubmit={(e) => (e.preventDefault(), void save())}>
    <p class="help">{tr("NeoHome affiche l'image de la caméra, rafraîchie toutes les 2 à 3 secondes. Les identifiants restent sur le Pi.")}</p>
    <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={form.name} required maxlength="60" placeholder={tr("ex. Portail")} /></label>
    <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={form.room}>{#each rooms as r (r.id)}<option value={r.id}>{r.name}</option>{/each}</select></label>
    <label class="field"><span>{tr("Adresse de l'image (instantané)")}</span><input class="input" bind:value={form.snapshotUrl} required placeholder="http://192.168.1.50/cgi-bin/api.cgi?cmd=Snap&channel=0" /></label>
    <details class="help">
      <summary>{tr("Où trouver cette adresse ?")}</summary>
      <p><b>{tr("Reolink")}</b> : <code>http://IP/cgi-bin/api.cgi?cmd=Snap&amp;channel=0&amp;user=…&amp;password=…</code></p>
      <p><b>{tr("Webcam sur Raspberry Pi")}</b> {tr("(mjpg-streamer) :")} <code>http://IP:8080/?action=snapshot</code></p>
      <p><b>go2rtc</b> : <code>http://IP:1984/api/frame.jpeg?src=nom</code></p>
    </details>
    <div class="grid">
      <label class="field"><span>{tr("Identifiant (si demandé)")}</span><input class="input" bind:value={form.user} autocomplete="off" /></label>
      <label class="field"><span>{tr("Mot de passe")}</span><input class="input" type="password" bind:value={form.password} autocomplete="new-password" /></label>
    </div>
    <button class="btn primary" type="submit" disabled={busy}>{tr("Ajouter")}</button>
  </form>
</Sheet>

<style>
  .form {
    display: grid;
    gap: 14px;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  code {
    background: var(--bg-2);
    padding: 1px 5px;
    border-radius: 5px;
    word-break: break-all;
  }
</style>
