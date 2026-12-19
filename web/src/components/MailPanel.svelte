<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Send } from "@lucide/svelte";
  import { get, post, put } from "../lib/api";
  import { toast } from "../lib/state.svelte";

  /** Envoi des e-mails d'invitation (SMTP). Le mot de passe n'est jamais réaffiché. */
  type M = { url: string; password: string; hasPassword: boolean; from: string; source: "settings" | "env" | "none"; configured: boolean };
  let m = $state<M | null>(null);
  let form = $state({ url: "", password: "", from: "" });
  let busy = $state(false);

  async function load() {
    m = await get<M>("/api/settings/mail");
    if (m) form = { url: m.url, password: m.password, from: m.from };
  }
  $effect(() => {
    void load();
  });

  async function save(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    try {
      m = await put<M>("/api/settings/mail", form);
      form = { url: m.url, password: m.password, from: m.from };
      toast(tr("Envoi des e-mails enregistré"), "ok");
    } catch (err) {
      toast((err as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  async function test() {
    busy = true;
    try {
      const r = await post<{ to: string }>("/api/settings/mail/test");
      toast(tr("E-mail d'essai envoyé à {to}", { to: r.to }), "ok", 6000);
    } catch (err) {
      toast((err as Error).message, "error", 8000);
    } finally {
      busy = false;
    }
  }
</script>

<section class="panel pad">
  <h2>{tr("Envoi des e-mails")}</h2>
  <p class="muted">{tr("Pour envoyer les invitations par e-mail. Sans réglage, NeoHome te donne le lien à copier et à envoyer toi-même (SMS, WhatsApp…).")}</p>
  {#if m?.source === "env"}<p class="help">{tr("Réglé actuellement par le serveur (SMTP_URL). Ce que tu enregistres ici passe devant.")}</p>{/if}
  <form class="form" onsubmit={save}>
    <label class="field"><span>{tr("Serveur d'envoi")}</span><input class="input" bind:value={form.url} placeholder="smtps://maison%40gmail.com@smtp.gmail.com:465" autocomplete="off" /></label>
    <label class="field"><span>{tr("Mot de passe du compte d'envoi")}</span><input class="input" type="password" bind:value={form.password} autocomplete="new-password" placeholder={m?.hasPassword ? tr("inchangé") : ""} /></label>
    <label class="field"><span>{tr("Expéditeur")}</span><input class="input" bind:value={form.from} placeholder={tr("NeoHome <maison@gmail.com>")} /></label>
    <p class="help">{tr("Avec Gmail : crée un « mot de passe d'application » (compte Google → Sécurité → Validation en deux étapes → Mots de passe des applications) et utilise-le ici. Dans l'adresse, le @ de l'identifiant s'écrit %40.")}</p>
    <div class="btns">
      <button class="btn primary" type="submit" disabled={busy}>{tr("Enregistrer")}</button>
      <button class="btn" type="button" disabled={busy || !m?.configured} onclick={test}><Send /> {tr("M'envoyer un essai")}</button>
    </div>
  </form>
</section>

<style>
  .pad {
    padding: 18px 20px;
    display: grid;
    gap: 12px;
  }
  .form {
    display: grid;
    gap: 12px;
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
</style>
