<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Flame, Smartphone } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { get, post } from "../lib/api";
  import { route } from "../lib/router.svelte";

  /**
   * QR code d'accès scanné (#/rejoindre?jeton=…) : la personne entre dans la maison sans e-mail ni mot de
   * passe. Dans le navigateur, ou dans l'appli iPhone (neohome://join), qui consomme le même jeton.
   */
  let { onDone }: { onDone: () => void } = $props();
  const token = route.query.get("jeton") ?? "";
  let info = $state<{ name: string; role: string; site: string } | null>(null);
  let gone = $state<string | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);

  // Adresse de la maison telle que la voit ce navigateur (relais compris : /m/…/), pour l'appli iPhone.
  const server = `${location.origin}${location.pathname}`.replace(/\/+$/, "");
  const appLink = `neohome://join?server=${encodeURIComponent(server)}&token=${encodeURIComponent(token)}`;
  const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) && location.protocol === "https:";

  onMount(async () => {
    if (!token) return (gone = tr("Ce lien est incomplet. Scanne à nouveau le QR code."));
    try {
      info = await get("/api/auth/join?jeton=" + encodeURIComponent(token));
    } catch (e) {
      gone = (e as Error).message;
    }
  });

  async function enter() {
    error = null;
    busy = true;
    try {
      await post("/api/auth/join", { token });
      onDone();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="wrap">
  <div class="card panel">
    <span class="logo"><Flame size={26} /></span>
    {#if gone}
      <h1>{tr("QR code plus valable")}</h1>
      <p class="muted">{gone}</p>
      <a class="btn" href="#/">{tr("Aller à la connexion")}</a>
    {:else if !info}
      <p class="muted">{tr("Vérification du QR code…")}</p>
    {:else}
      <h1>{tr("Bonjour {name}", { name: info.name })}</h1>
      <p class="muted">{tr("Tu rejoins la maison « {site} » dans NeoHome. Pas de mot de passe : ce téléphone restera connecté.", { site: info.site })}</p>
      {#if error}<p class="err">{error}</p>{/if}
      {#if iphone}
        <a class="btn primary" href={appLink}><Smartphone /> {tr("Ouvrir dans l'appli NeoHome")}</a>
        <button class="btn" type="button" disabled={busy} onclick={enter}>{tr("Continuer dans le navigateur")}</button>
        <p class="help">{tr("Pas encore l'appli ? Installe-la, ouvre-la, touche « Rejoindre avec un QR code » et scanne à nouveau. Le QR code ne sert qu'une fois : choisis l'appli ou le navigateur.")}</p>
        <a class="btn" href="https://apps.apple.com/app/id6828597852" target="_blank" rel="noopener">{tr("Installer l'appli NeoHome (App Store)")}</a>
      {:else}
        <button class="btn primary" type="button" disabled={busy} onclick={enter}>{busy ? tr("Connexion…") : tr("Entrer dans la maison")}</button>
        <p class="help">{tr("Astuce : ajoute ensuite NeoHome à l'écran d'accueil de ton téléphone, il s'ouvrira comme une appli.")}</p>
      {/if}
    {/if}
  </div>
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
  .card h1,
  .card p {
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
  .btn {
    justify-content: center;
  }
  .err {
    color: var(--alert);
    font-weight: 700;
  }
</style>
