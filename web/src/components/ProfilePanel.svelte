<script lang="ts">
  import { tr } from "../lib/i18n";
  import { LogOut, Smartphone } from "@lucide/svelte";
  import { get, post, put } from "../lib/api";
  import { app, loadAuth, toast } from "../lib/state.svelte";

  /** Mon profil : nom, mot de passe, déconnexion. */
  const u = $derived(app.auth?.user ?? null);
  /** Ce que montre ce bloc : le profil, la carte « Sur ton iPhone », ou les deux à la suite. */
  let { show = "both" }: { show?: "profile" | "app" | "both" } = $props();
  const proxy = $derived(app.auth?.mode === "proxy");
  let name = $state(app.auth?.user?.name ?? "");
  let pw = $state({ current: "", password: "", password2: "" });
  let mail = $state({ email: app.auth?.user?.email ?? "", current: "" });
  let busy = $state(false);
  const ROLE: Record<string, string> = { admin: tr("Administrateur"), member: tr("Famille"), guest: tr("Invité"), tablet: tr("Tablette") };

  // Appli iPhone : QR code vers /app (adresse de la maison et e-mail déjà remplis).
  let appLink = $state<{ link: string; qr: string } | null>(null);
  $effect(() => {
    if (show === "profile" || !u || proxy || u.role === "tablet") return;
    get<{ link: string; qr: string }>("/api/app-link")
      .then((r) => (appLink = r))
      .catch(() => {});
  });

  async function saveName(e: SubmitEvent) {
    e.preventDefault();
    try {
      await put("/api/me", { name });
      await loadAuth();
      toast(tr("Nom enregistré"), "ok");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  async function changePassword(e: SubmitEvent) {
    e.preventDefault();
    if (pw.password.length < 10) return toast(tr("Le nouveau mot de passe doit faire au moins 10 caractères"), "error");
    if (pw.password !== pw.password2) return toast(tr("Les deux nouveaux mots de passe ne correspondent pas"), "error");
    busy = true;
    try {
      await post("/api/me/password", { current: pw.current, password: pw.password });
      pw = { current: "", password: "", password2: "" };
      toast(tr("Mot de passe changé. Tes autres appareils devront se reconnecter."), "ok", 6000);
    } catch (err) {
      toast((err as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  async function changeEmail(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    try {
      await post("/api/me/email", { email: mail.email, current: mail.current });
      mail.current = "";
      await loadAuth();
      toast(tr("Adresse changée. Pour l'accès à distance et l'abonnement, il faudra la confirmer."), "ok", 6000);
    } catch (err) {
      toast((err as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  async function logout() {
    await post("/api/auth/logout").catch(() => {});
    location.reload();
  }
</script>

{#if show !== "app"}
<section class="panel pad wide">
  <div class="top">
    <div>
      <h2>{tr("Mon profil")}</h2>
      {#if u && !proxy}<p class="muted who">{u.email ?? ""} · <span class="pill">{ROLE[u.role] ?? u.role}</span></p>{/if}
    </div>
    {#if u && !proxy}<button class="btn" type="button" onclick={logout}><LogOut /> {tr("Se déconnecter")}</button>{/if}
  </div>
  {#if proxy}
    <p class="muted">{tr("Ici, NeoHome ne demande pas de mot de passe : c'est le serveur qui protège l'accès. Les comptes personnels (famille, invités) s'activent à l'installation, voir docs/comptes.md.")}</p>
  {:else if u}
    <!-- À l'horizontale : le nom à gauche, le changement de mot de passe à droite, sur une seule ligne. -->
    <div class="split">
      <form class="form row2" onsubmit={saveName}>
        <label class="field"><span>{tr("Prénom ou nom")}</span><input class="input" bind:value={name} maxlength="80" required /></label>
        <button class="btn" type="submit">{tr("Enregistrer")}</button>
      </form>
      <form class="form pw" onsubmit={changePassword} aria-label={tr("Changer de mot de passe")}>
        <label class="field"><span>{tr("Mot de passe actuel")}</span><input class="input" type="password" autocomplete="current-password" bind:value={pw.current} required /></label>
        <label class="field"><span>{tr("Nouveau (10 caractères minimum)")}</span><input class="input" type="password" autocomplete="new-password" bind:value={pw.password} minlength="10" required /></label>
        <label class="field"><span>{tr("Encore une fois")}</span><input class="input" type="password" autocomplete="new-password" bind:value={pw.password2} required /></label>
        <button class="btn primary" type="submit" disabled={busy}>{tr("Changer le mot de passe")}</button>
      </form>
    </div>
    {#if u.role !== "tablet"}
      <!-- L'adresse sert à se connecter et à recevoir les liens (mot de passe oublié) : une faute de frappe se corrige ici. -->
      <form class="form mail" onsubmit={changeEmail} aria-label={tr("Changer d'adresse e-mail")}>
        <label class="field"><span>{tr("Adresse e-mail")}</span><input class="input" type="email" autocomplete="email" bind:value={mail.email} maxlength="200" required /></label>
        <label class="field"><span>{tr("Mot de passe actuel")}</span><input class="input" type="password" autocomplete="current-password" bind:value={mail.current} required /></label>
        <button class="btn" type="submit" disabled={busy || !mail.email.trim() || mail.email.trim().toLowerCase() === (u.email ?? "")}>{tr("Changer d'adresse")}</button>
      </form>
    {/if}
  {/if}
</section>
{/if}

{#if appLink}
  <section class="panel pad">
    <h2><Smartphone /> {tr("Sur ton iPhone")}</h2>
    <div class="app">
      <div class="qr">{@html appLink.qr}</div>
      <div>
        <p>{tr("Installe l'appli")} <b>NeoHome</b>{tr(", puis vise ce code avec l'appareil photo de l'iPhone : l'appli s'ouvre avec l'adresse de la maison et ton e-mail déjà remplis. Il ne reste que le mot de passe.")}</p>
        <p class="muted">{tr("Depuis l'iPhone lui-même :")} <a href={appLink.link}>{tr("ouvre ce lien")}</a>.</p>
      </div>
    </div>
  </section>
{/if}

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
  .mail {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto;
    align-items: end;
    padding-top: 14px;
    border-top: 1px solid var(--line);
  }
  @media (max-width: 760px) {
    .mail {
      grid-template-columns: 1fr;
    }
  }
  .row2 {
    grid-template-columns: 1fr auto;
    align-items: end;
  }
  .top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .top h2,
  .who {
    margin: 0;
  }
  .who {
    margin-top: 4px;
  }
  .split {
    display: grid;
    grid-template-columns: minmax(260px, 1fr) minmax(0, 2.6fr);
    gap: 16px 28px;
    align-items: end;
  }
  .pw {
    grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
    align-items: end;
    padding-left: 28px;
    border-left: 1px solid var(--line);
  }
  @media (max-width: 1100px) {
    .split {
      grid-template-columns: 1fr;
    }
    .pw {
      padding-left: 0;
      border-left: 0;
    }
  }
  @media (max-width: 760px) {
    .pw {
      grid-template-columns: 1fr;
    }
  }
  h2 :global(svg) {
    width: 1.1em;
    height: 1.1em;
    vertical-align: -0.15em;
  }
  .app {
    display: grid;
    grid-template-columns: minmax(148px, 190px) 1fr;
    gap: 18px;
    align-items: center;
  }
  .qr {
    background: #fff;
    border-radius: 12px;
    padding: 8px;
    line-height: 0;
  }
  .qr :global(svg) {
    width: 100%;
    height: auto;
  }
  .app p {
    margin: 0 0 8px;
  }
  @media (max-width: 520px) {
    .app {
      grid-template-columns: 1fr;
      justify-items: center;
    }
    .qr {
      width: 180px;
    }
  }
</style>
