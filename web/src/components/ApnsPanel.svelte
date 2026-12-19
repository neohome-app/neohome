<script lang="ts">
  import { tr } from "../lib/i18n";
  import { get, put } from "../lib/api";
  import { toast } from "../lib/state.svelte";

  type S = { keyId: string; teamId: string; bundleId: string; key: string; configured: boolean } | null;
  let s = $state<S>(null);
  $effect(() => void get<S>("/api/push/apns/settings").then((x) => (s = x)).catch(() => {}));

  async function save() {
    if (!s) return;
    try {
      s = await put<S>("/api/push/apns/settings", s);
      toast(tr("Clé des notifications iPhone enregistrée"), "ok");
    } catch (e) {
      toast((e as Error).message, "error", 8000);
    }
  }
</script>

{#if s}
  <section class="panel pad">
    <h2>{tr("Notifications de l'appli iPhone")}</h2>
    <p class="muted">
      {#if s.configured}{tr("Réglé : les iPhone qui ont l'appli NeoHome et ont accepté les notifications reçoivent les alertes.")}{:else}{tr("Pour que l'appli iPhone reçoive les alertes, il faut une clé « Apple Push Notifications » du compte développeur qui publie l'appli (developer.apple.com → Certificates, IDs & Profiles → Keys).")}{/if}
    </p>
    <div class="grid">
      <label class="field"><span>{tr("Key ID")}</span><input class="input" bind:value={s.keyId} placeholder="ABC123DEFG" autocomplete="off" /></label>
      <label class="field"><span>{tr("Team ID")}</span><input class="input" bind:value={s.teamId} placeholder="XYZ987WVUT" autocomplete="off" /></label>
      <label class="field"><span>{tr("Identifiant de l'appli")}</span><input class="input" bind:value={s.bundleId} /></label>
    </div>
    <label class="field"><span>{tr("Contenu du fichier AuthKey_….p8")}</span><textarea class="input" rows="4" bind:value={s.key} placeholder={tr("-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----")} spellcheck="false"></textarea></label>
    <div><button class="btn small" onclick={save}>{tr("Enregistrer")}</button></div>
  </section>
{/if}

<style>
  .pad {
    padding: 18px;
    display: grid;
    gap: 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
  }
  textarea {
    font-family: ui-monospace, monospace;
    font-size: 0.85em;
  }
</style>
