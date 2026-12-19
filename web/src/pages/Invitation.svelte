<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Flame } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { get, post } from "../lib/api";
  import { route } from "../lib/router.svelte";

  /** Lien reçu par e-mail (ou SMS) : #/invitation?jeton=… → choisir son mot de passe. */
  let { onDone }: { onDone: () => void } = $props();
  const token = route.query.get("jeton") ?? "";
  let info = $state<{ name: string; email: string | null; purpose: "invite" | "reset"; site: string } | null>(null);
  let gone = $state<string | null>(null);
  let password = $state("");
  let password2 = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  onMount(async () => {
    if (!token) return (gone = tr("Ce lien est incomplet. Ouvre-le à nouveau depuis le message reçu."));
    try {
      info = await get("/api/auth/invitation?jeton=" + encodeURIComponent(token));
    } catch (e) {
      gone = (e as Error).message;
    }
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = null;
    if (password.length < 10) return (error = tr("Le mot de passe doit faire au moins 10 caractères"));
    if (password !== password2) return (error = tr("Les deux mots de passe ne correspondent pas"));
    busy = true;
    try {
      await post("/api/auth/invitation", { token, password });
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
    {#if gone}
      <h1>{tr("Lien plus valable")}</h1>
      <p class="muted">{gone}</p>
      <a class="btn" href="#/">{tr("Aller à la connexion")}</a>
    {:else if !info}
      <p class="muted">{tr("Vérification du lien…")}</p>
    {:else}
      <h1>{tr("Bonjour {name}", { name: info.name })}</h1>
      <p class="muted">
        {#if info.purpose === "reset"}{tr("Choisis un nouveau mot de passe pour {site}.", { site: info.site })}{:else}{tr("Bienvenue dans NeoHome, l'application de la maison « {site} ». Choisis ton mot de passe pour activer ton compte.", { site: info.site })}{/if}
      </p>
      {#if info.email}<p class="help">{tr("Tu te connecteras avec")} <b>{info.email}</b>.</p>{/if}
      <label class="field"><span>{tr("Mot de passe (10 caractères minimum)")}</span><input class="input" type="password" autocomplete="new-password" bind:value={password} required minlength="10" /></label>
      <label class="field"><span>{tr("Encore une fois")}</span><input class="input" type="password" autocomplete="new-password" bind:value={password2} required /></label>
      <p class="help">{tr("Astuce : une petite phrase facile à retenir, comme « le chat dort au soleil », fait un très bon mot de passe.")}</p>
      {#if error}<p class="err">{error}</p>{/if}
      <button class="btn primary" type="submit" disabled={busy}>{info.purpose === "reset" ? tr("Enregistrer") : tr("Activer mon compte")}</button>
    {/if}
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
    width: min(420px, 100%);
    padding: 28px;
    display: grid;
    gap: 16px;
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
</style>
