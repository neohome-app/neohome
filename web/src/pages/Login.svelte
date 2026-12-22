<script lang="ts">
  import { lang, tr } from "../lib/i18n";
  import LangPicker from "../components/LangPicker.svelte";
  import { Flame } from "@lucide/svelte";
  import { post } from "../lib/api";
  import { app } from "../lib/state.svelte";

  let { onDone }: { onDone: () => void } = $props();
  let email = $state("");
  let password = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);
  let forgot = $state(false);
  /** Mot de passe oublié : null = pas encore demandé ; sinon, si un e-mail a pu partir (selon la maison). */
  let sent = $state<{ envoi: boolean } | null>(null);
  let forgotBusy = $state(false);

  async function askReset() {
    error = null;
    if (!email.includes("@")) return (error = tr("Écris d'abord ton adresse e-mail ci-dessus"));
    forgotBusy = true;
    try {
      sent = await post<{ envoi: boolean }>("/api/auth/forgot", { email, langue: lang });
    } catch (err) {
      error = (err as Error).message;
    } finally {
      forgotBusy = false;
    }
  }

  /* Installation existante sans compte : créer l'administrateur, une seule fois. */
  const firstAdmin = $derived(Boolean(app.auth?.needsAdmin));
  const legacy = $derived(Boolean(app.auth?.legacyPassword));
  let name = $state("");
  let password2 = $state("");
  let oldPassword = $state("");

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = null;
    if (firstAdmin) {
      if (password.length < 10) return (error = tr("Le mot de passe doit faire au moins 10 caractères"));
      if (password !== password2) return (error = tr("Les deux mots de passe ne correspondent pas"));
    }
    busy = true;
    try {
      if (firstAdmin) await post("/api/auth/first-admin", { name, email, password, legacyPassword: legacy ? oldPassword : undefined });
      else await post("/api/auth/login", { email, password });
      onDone();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="wrap">
  <form class="card panel" onsubmit={submit}>
    <span class="logo"><Flame size={26} /></span>
    <h1>{app.auth?.site ?? "NeoHome"}</h1>
    {#if app.auth?.error}<p class="note">{app.auth.error}</p>{/if}

    {#if firstAdmin}
      <h2>{tr("Créer le compte administrateur")}</h2>
      <p class="muted">{tr("Chacun a son compte, avec son e-mail et son mot de passe. Commence par le tien : ce sera celui de l'administrateur. Tu inviteras ensuite la famille depuis les Réglages.")}</p>
      <label class="field"><span>{tr("Ton prénom")}</span><input class="input" autocomplete="given-name" bind:value={name} required maxlength="80" /></label>
      <label class="field"><span>{tr("Ton adresse e-mail")}</span><input class="input" type="email" autocomplete="email" bind:value={email} required /></label>
      <label class="field"><span>{tr("Nouveau mot de passe (10 caractères minimum)")}</span><input class="input" type="password" autocomplete="new-password" bind:value={password} required minlength="10" /></label>
      <label class="field"><span>{tr("Encore une fois")}</span><input class="input" type="password" autocomplete="new-password" bind:value={password2} required /></label>
      {#if legacy}
        <label class="field"><span>{tr("Ancien mot de passe de NeoHome")}</span><input class="input" type="password" autocomplete="current-password" bind:value={oldPassword} required /></label>
        <p class="help">{tr("Pour prouver que c'est bien toi : le mot de passe unique utilisé jusqu'ici. Il ne servira plus ensuite.")}</p>
      {/if}
      {#if error}<p class="err">{error}</p>{/if}
      <button class="btn primary" type="submit" disabled={busy}>{tr("Créer mon compte")}</button>
    {:else}
      <label class="field"><span>{tr("Adresse e-mail")}</span><input class="input" type="email" autocomplete="username" bind:value={email} required /></label>
      <label class="field"><span>{tr("Mot de passe")}</span><input class="input" type="password" autocomplete="current-password" bind:value={password} required /></label>
      {#if error}<p class="err">{error}</p>{/if}
      <button class="btn primary" type="submit" disabled={busy || !password || !email}>{tr("Entrer")}</button>
      <button class="link" type="button" onclick={() => (forgot = !forgot)} aria-expanded={forgot}>{tr("Mot de passe oublié ?")}</button>
      {#if forgot}
        {#if sent?.envoi}
          <p class="note ok">{tr("Si cette adresse a un compte ici, un lien vient de partir : regarde tes e-mails (et les indésirables). Il marche une heure, une seule fois.")}</p>
        {:else if !sent}
          <p class="help">{tr("Écris ton adresse ci-dessus : on t'envoie un lien pour choisir un nouveau mot de passe.")}</p>
          <button class="btn" type="button" onclick={askReset} disabled={forgotBusy}>{tr("M'envoyer un lien")}</button>
        {/if}
        <p class="help">{sent?.envoi ? tr("Rien reçu ?") : sent ? tr("Cette maison ne peut pas envoyer d'e-mails.") : ""} {tr("Demande à la personne qui gère la maison de t'envoyer un nouveau lien : dans NeoHome,")} <b>{tr("Réglages → Comptes → Nouveau lien")}</b>{tr(". Tu choisiras alors un nouveau mot de passe.")}</p>
        <p class="help">{tr("C'est toi qui gères la maison ? Sur la machine NeoHome, tape")} <code>sudo neohome-setup --reset-admin</code> {tr(": tu obtiens un lien pour choisir un nouveau mot de passe.")}</p>
      {/if}
    {/if}
    <LangPicker />
  </form>
</div>

<style>
  .wrap {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 16px;
    background: radial-gradient(circle at 30% 20%, var(--accent-soft), transparent 45%), radial-gradient(circle at 80% 80%, var(--glacier-soft), transparent 50%), var(--bg);
  }
  .card {
    width: min(400px, 100%);
    padding: 28px;
    display: grid;
    gap: 16px;
  }
  h2 {
    font-size: 1.1rem;
    margin: 0;
  }
  .logo {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 14px;
    background: var(--ink);
    color: var(--accent);
  }
  .err {
    color: var(--alert);
    font-weight: 700;
  }
  .note {
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--amber-soft);
    color: var(--amber);
    font-weight: 600;
  }
  .link {
    justify-self: start;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--ink-2);
    text-decoration: underline;
    cursor: pointer;
  }
</style>
