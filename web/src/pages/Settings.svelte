<script lang="ts">
  import { LANGS, lang, setLang, tr, locale } from "../lib/i18n";
  import { HEATING, heatingLabel, type Heating } from "../lib/chauffage";
  import BackupPanel from "../components/BackupPanel.svelte";
  import AiPanel from "../components/AiPanel.svelte";
  import AccountsPanel from "../components/AccountsPanel.svelte";
  import MailPanel from "../components/MailPanel.svelte";
  import RemotePanel from "../components/RemotePanel.svelte";
  import AbonnementPanel from "../components/AbonnementPanel.svelte";
  import HousesPanel from "../components/HousesPanel.svelte";
  import ProfilePanel from "../components/ProfilePanel.svelte";
  import TvPhotosPanel from "../components/TvPhotosPanel.svelte";
  import AppearancePanel from "../components/AppearancePanel.svelte";
  import LevelsPanel from "../components/LevelsPanel.svelte";
  import { BadgeCheck, Bell, BellRing, Bot, Cpu, Download, HardDrive, House, Plus, Trash, Tv, UserRound, Users } from "@lucide/svelte";
  import Segmented from "../components/Segmented.svelte";
  import Sheet from "../components/Sheet.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { del, get, patch, post, put } from "../lib/api";
  import { ago } from "../lib/format";
  import { currentSubscription, isIOS, isStandalone, promptInstall, pushSupported, pwa, subscribePush, testPush, unsubscribePush } from "../lib/pwa.svelte";
  import { route } from "../lib/router.svelte";
  import { app, isAdmin, loadHome, toast } from "../lib/state.svelte";
  import { checkFresh } from "../lib/freshness.svelte";
  import { updateProgress, type UpdateStage } from "../lib/updateProgress";
  import StepBar from "../components/StepBar.svelte";

  /** L'administrateur voit tout ; la famille ne voit que son profil, ce téléphone et l'apparence. */
  const admin = $derived((void app.auth, isAdmin()));

  /* ---------- Rubriques ---------- */
  type Cat = "compte" | "maison" | "personnes" | "alertes" | "tele" | "assistant" | "sauvegardes" | "abonnement" | "systeme";
  const ALL = [
    { id: "compte", label: tr("Mon compte"), icon: UserRound, admin: false },
    { id: "maison", label: tr("Maison et pièces"), icon: House, admin: true },
    { id: "personnes", label: tr("Personnes"), icon: Users, admin: true },
    { id: "alertes", label: tr("Alertes"), icon: Bell, admin: false },
    { id: "tele", label: tr("Télé et photos"), icon: Tv, admin: false },
    { id: "assistant", label: tr("Assistant IA"), icon: Bot, admin: true },
    { id: "sauvegardes", label: tr("Sauvegardes"), icon: HardDrive, admin: true },
    { id: "abonnement", label: tr("Abonnement"), icon: BadgeCheck, admin: true },
    { id: "systeme", label: tr("Système"), icon: Cpu, admin: false },
  ] as const;
  const cats = $derived(ALL.filter((c) => admin || !c.admin));
  const saved = (() => {
    try {
      return localStorage.getItem("neohome.settings.cat") as Cat | null;
    } catch {
      return null;
    }
  })();
  // Un lien peut ouvrir un onglet précis (#/reglages?onglet=compte), sinon on revient au dernier consulté.
  const asked = route.query.get("onglet") as Cat | null;
  let chosen = $state<Cat>(asked ?? saved ?? "compte");
  const cat = $derived(cats.some((c) => c.id === chosen) ? chosen : "compte");
  function pick(c: Cat) {
    chosen = c;
    try {
      localStorage.setItem("neohome.settings.cat", c);
    } catch {
      /* navigation privée */
    }
  }

  /* ---------- Appli et alertes sur ce téléphone ---------- */
  const ios = isIOS();
  const iosNeedsInstall = ios && !isStandalone();
  const supported = pushSupported();
  let subscribed = $state(false);
  let pushBusy = $state(false);
  let denied = $state(typeof Notification !== "undefined" && Notification.permission === "denied");
  let phones = $state<Array<{ label: string | null; lastOkAt: number | null }>>([]);

  async function loadPush() {
    subscribed = Boolean(await currentSubscription().catch(() => null));
    phones = await get<typeof phones>("/api/push/subscriptions").catch(() => []);
  }
  $effect(() => {
    void loadPush();
  });

  async function install() {
    if (await promptInstall()) toast(tr("NeoHome est installé sur l'écran d'accueil"), "ok");
  }
  async function togglePush(on: boolean) {
    pushBusy = true;
    try {
      if (on) {
        await subscribePush();
        toast(tr("Ce téléphone recevra les alertes"), "ok");
      } else {
        await unsubscribePush();
        toast(tr("Ce téléphone ne recevra plus les alertes"), "ok");
      }
    } catch (e) {
      toast((e as Error).message, "error", 8000);
    } finally {
      denied = typeof Notification !== "undefined" && Notification.permission === "denied";
      pushBusy = false;
      await loadPush();
    }
  }
  async function sendTestAll() {
    pushBusy = true;
    try {
      const r = await post<{ sent: number; failed: number }>("/api/push/test", {});
      toast(r.sent ? tr("Essai envoyé à {sent} appareil{v}", { sent: r.sent, v: r.sent > 1 ? "s" : "" }) : tr("L'essai n'est pas parti : réessaie dans un instant"), r.sent ? "ok" : "error", 7000);
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      pushBusy = false;
    }
  }

  async function sendTest() {
    pushBusy = true;
    try {
      const r = await testPush();
      toast(r.sent ? tr("Essai envoyé : la notification arrive dans quelques secondes") : tr("L'essai n'est pas parti, réessaie dans un instant"), r.sent ? "ok" : "error");
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      pushBusy = false;
    }
  }

  type S = { site: { name: string; latitude?: number; longitude?: number; elevation?: number; address?: string; heating?: Heating }; notify: { webhookUrl?: string }; auth: { mode: string }; publicUrl: { value: string; env: string | null } };
  type Sys = { version: string; startedAt: number; zwave: { mode: string; connected: boolean | null; driver: string | null }; control: boolean; dbBytes: number | null; devices: number; node: string };
  let s = $state<S | null>(null);
  let sys = $state<Sys | null>(null);
  type UpdInfo = { current: string; channel: string; latest: string | null; updateAvailable: boolean; error?: string; canApply: boolean; mode?: "manual" | "auto"; autoHour?: number; status: { phase: string; step?: string; from?: string; to?: string; message?: string } };
  let upd = $state<UpdInfo | null>(null);
  let updBusy = $state(false);
  // Pendant une mise à jour, NeoHome redémarre : il ne répond plus quelques secondes, et c'est une étape.
  let updReachable = $state(true);
  let updReached = $state(0);
  let updFollowing = false;
  const updating = $derived(upd?.status.phase === "updating" || upd?.status.phase === "checking");
  const updProgress = $derived(updBusy || updating ? updateProgress({ phase: upd?.status.phase, step: upd?.status.step, reachable: updReachable, reached: updReached }) : null);
  const updStage: Record<UpdateStage, () => string> = {
    fetch: () => tr("recherche de la nouvelle version"),
    install: () => tr("téléchargement et installation"),
    restart: () => tr("redémarrage de NeoHome"),
    check: () => tr("vérification que tout répond"),
  };
  const shortVer = (v: string) => v.split(".").pop() ?? v;
  async function loadUpd(): Promise<boolean> {
    try {
      upd = await get<UpdInfo>("/api/update");
      return true;
    } catch {
      return false; // lecture seule, sans gravité ; pendant une mise à jour, c'est le redémarrage
    }
  }
  /**
   * Suit une mise à jour jusqu'au bout (3 min au plus) : le service écrit l'état, et NeoHome redémarre
   * au milieu. Sert au bouton, et à la page ouverte pendant qu'une mise à jour tourne déjà (lancée d'un
   * autre écran, ou celle de la nuit).
   */
  async function followUpdate() {
    if (updFollowing) return;
    updFollowing = true;
    updReached = 0;
    try {
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        updReachable = await loadUpd();
        updReached = Math.max(updReached, updateProgress({ phase: upd?.status.phase, step: upd?.status.step, reachable: updReachable })?.step ?? 0);
        const ph = upd?.status.phase;
        if (updReachable && (ph === "ok" || ph === "rolledback" || ph === "failed")) break;
      }
      const ph = upd?.status.phase;
      if (ph === "ok") {
        toast(tr("NeoHome est à jour"), "ok");
        // L'interface a changé avec le serveur : cette page se recharge pour montrer la nouvelle.
        void checkFresh();
      } else if (ph === "rolledback") toast(upd?.status.message ?? tr("Version précédente rétablie"), "error", 8000);
      else if (ph === "failed") toast(upd?.status.message ?? tr("La mise à jour a échoué"), "error", 8000);
    } finally {
      updReachable = true;
      updFollowing = false;
    }
  }
  // Avant d'installer : ce que la mise à jour change (les nouveautés du site, entre les deux versions).
  type Notes = { from: string; to: string | null; notes: Array<{ date: string; title: string; items: string[] }>; page: string; error?: string };
  let notesOpen = $state(false);
  let notes = $state<Notes | null>(null);
  let notesBusy = $state(false);
  const noteDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(locale, { day: "numeric", month: "long" });
  async function askUpdate() {
    notesOpen = true;
    notes = null;
    notesBusy = true;
    try {
      notes = await get<Notes>(`/api/update/notes?lang=${lang}`);
    } catch {
      notes = null; // la liste est un plus : sans elle, on peut quand même installer
    } finally {
      notesBusy = false;
    }
  }
  function confirmUpdate() {
    notesOpen = false;
    void doUpdate();
  }
  let modeBusy = $state(false);
  async function setUpdMode(mode: string) {
    if (!upd || modeBusy) return;
    modeBusy = true;
    try {
      await put("/api/update/mode", { mode });
      toast(mode === "auto" ? tr("Mises à jour automatiques activées") : tr("Mises à jour manuelles"), "ok");
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      await loadUpd();
      modeBusy = false;
    }
  }
  async function doUpdate() {
    if (!upd?.latest) return;
    updBusy = true;
    try {
      await post("/api/update");
      toast(tr("Mise à jour lancée — NeoHome va redémarrer"), "ok");
      await followUpdate();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      updBusy = false;
    }
  }
  let site = $state({ name: "", address: "", latitude: "", longitude: "", elevation: "", publicUrl: "", heating: "" });
  let webhook = $state("");

  async function load() {
    sys = await get<Sys>("/api/system");
    // Une mise à jour tourne déjà (autre écran, ou celle de la nuit) : on la suit aussi, avec sa barre.
    void loadUpd().then(() => updating && !updBusy && void followUpdate());
    if (!isAdmin()) return;
    s = await get<S>("/api/settings");
    site = { name: s.site.name, address: s.site.address ?? "", latitude: String(s.site.latitude ?? ""), longitude: String(s.site.longitude ?? ""), elevation: String(s.site.elevation ?? ""), publicUrl: s.publicUrl.value, heating: s.site.heating ?? "" };
    webhook = s.notify.webhookUrl ?? "";
  }
  $effect(() => {
    void load();
  });

  const n = (v: string) => (v.trim() === "" ? undefined : Number(v.replace(",", ".")));
  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast(ok, "ok");
      await Promise.all([load(), loadHome()]);
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    }
  }
  const mb = (b: number | null) => (b === null ? "–" : `${(b / 1e6).toLocaleString(locale, { maximumFractionDigits: 1 })} Mo`);
</script>

<header class="head"><h1>{tr("Réglages")}</h1></header>

<nav class="cats" aria-label={tr("Rubriques des réglages")}>
  {#each cats as c (c.id)}
    <button class="cat" class:on={cat === c.id} aria-current={cat === c.id ? "page" : undefined} onclick={() => pick(c.id)}><c.icon size={16} /> {c.label}</button>
  {/each}
</nav>

<div class="cols">
  {#if cat === "compte"}
  <!-- Trois lignes qui remplissent la largeur : le profil, l'apparence, puis l'iPhone et les maisons côte à côte. -->
  <ProfilePanel show="profile" />

  <section class="panel pad wide">
    <div class="langrow">
      <h2>{tr("Apparence")}</h2>
      <span class="lang"><span class="muted">{tr("Langue")}</span> <Segmented value={lang} options={LANGS.map((l) => ({ value: l.id, label: l.name }))} label={tr("Langue")} onchange={(v) => v !== lang && setLang(v)} /></span>
    </div>
    <AppearancePanel />
  </section>

  <ProfilePanel show="app" />
  {#if app.auth?.user?.role !== "tablet"}<HousesPanel />{/if}
  {:else if cat === "maison"}
  <LevelsPanel />

  <section class="panel pad big">
    <h2>{tr("Maison")}</h2>
    <form class="form site" onsubmit={(e) => (e.preventDefault(), run(() => put("/api/settings/site", { name: site.name, address: site.address || undefined, latitude: n(site.latitude), longitude: n(site.longitude), elevation: n(site.elevation), publicUrl: site.publicUrl.trim(), heating: (site.heating || undefined) as Heating | undefined }), tr("Maison enregistrée")))}>
      <label class="field c2"><span>{tr("Nom")}</span><input class="input" bind:value={site.name} maxlength="60" required /></label>
      <label class="field c4"><span>{tr("Adresse ou commune")}</span><input class="input" bind:value={site.address} maxlength="200" /></label>
      <div class="three c6">
        <label class="field"><span>{tr("Latitude")}</span><input class="input" inputmode="decimal" bind:value={site.latitude} /></label>
        <label class="field"><span>{tr("Longitude")}</span><input class="input" inputmode="decimal" bind:value={site.longitude} /></label>
        <label class="field"><span>{tr("Altitude (m)")}</span><input class="input" inputmode="numeric" bind:value={site.elevation} /></label>
      </div>
      <p class="help c6">{tr("La position sert à la météo ; l'altitude rend les températures justes en montagne.")}</p>
      <label class="field c3"><span>{tr("Chauffage de la maison")}</span>
        <select class="input" bind:value={site.heating}>
          <option value="">{tr("Non indiqué")}</option>
          {#each HEATING as h (h)}<option value={h}>{heatingLabel(h)}</option>{/each}
        </select>
      </label>
      <label class="field c6"><span>{tr("Adresse publique de NeoHome")}</span><input class="input" type="url" bind:value={site.publicUrl} placeholder={s?.publicUrl.env ?? "https://neohome.exemple.fr"} /></label>
      <p class="help c6">{tr("Sert à fabriquer les liens d'invitation et de tablette. Vide :")} {s?.publicUrl.env ? tr("celle du serveur ({env})", { env: s.publicUrl.env }) : tr("l'adresse de cette page")}.</p>
      <button class="btn primary c6" type="submit">{tr("Enregistrer")}</button>
    </form>
  </section>

  {#if admin}<RemotePanel />{/if}
  {:else if cat === "personnes"}
  <AccountsPanel />

  <MailPanel />
  {:else if cat === "alertes"}
  <section class="panel pad">
    <h2>{tr("Recevoir les alertes")}</h2>
    <p class="muted">{tr("Chaudière en défaut, chauffage qui ne répond plus, piles vides, scénarios « M'alerter » : une notification arrive, même appli fermée.")}</p>
    {#if phones.length}
      <div class="who">
        {#each phones as p, i (i)}<span class="pill ok"><BellRing size={14} /> {p.label ?? tr("un appareil")}</span>{/each}
      </div>
      <div class="btns"><button class="btn small" disabled={pushBusy} onclick={sendTestAll}><BellRing /> {tr("Envoyer un essai")}</button></div>
    {:else}
      <p class="note">{tr("Aucun téléphone ne reçoit encore les alertes.")}</p>
    {/if}
    <p class="help"><b>{tr("iPhone :")}</b> {tr("l'appli NeoHome le demande toute seule au premier lancement.")} <b>{tr("Android ou ordinateur :")}</b> {tr("active l'interrupteur ci-dessous.")}</p>

    <div class="line">
      <div class="grow">
        <div class="title">{ios || /Android/i.test(navigator.userAgent) ? tr("Ce téléphone") : tr("Ce navigateur")}</div>
        {#if denied}<div class="sub">{tr("Notifications refusées par")} {ios || /Android/i.test(navigator.userAgent) ? tr("le téléphone") : tr("le navigateur")} {tr(": autorise-les dans ses réglages pour l'ajouter.")}</div>{:else if !supported}<div class="sub">{tr("Ce navigateur ne sait pas recevoir d'alertes.")}</div>{:else if iosNeedsInstall}<div class="sub">{tr("Sur iPhone, utilise l'appli NeoHome.")}</div>{/if}
      </div>
      <Toggle label={tr("Recevoir les alertes ici")} checked={subscribed} disabled={pushBusy || iosNeedsInstall || !supported} onchange={togglePush} />
    </div>
    {#if !pwa.installed && pwa.canInstall}
      <div class="line">
        <div class="grow"><div class="title">{tr("Installer NeoHome comme une appli")}</div></div>
        <button class="btn small" onclick={install}><Download /> {tr("Installer")}</button>
      </div>
    {/if}
  </section>
  {:else if cat === "tele"}
  <TvPhotosPanel />
  {:else if cat === "assistant"}
  <AiPanel />
  {:else if cat === "sauvegardes"}
  <BackupPanel />
  {:else if cat === "abonnement"}
  <AbonnementPanel />
  {:else}
  <section class="panel pad">
    <h2>{tr("Système")}</h2>
    {#if sys}
      <dl>
        <div><dt>NeoHome</dt><dd>version {sys.version}</dd></div>
        {#if upd}
          <div><dt>{tr("Mise à jour")}</dt><dd>
            {#if updating}{tr("en cours…")}
            {:else if upd.updateAvailable}{tr("disponible")}{upd.latest ? ` (${shortVer(upd.latest)})` : ""}
            {:else if upd.error}{tr("dépôt injoignable")}
            {:else}{tr("à jour")}{/if}{upd.channel === "test" ? ` · ${tr("canal test")}` : ""}
          </dd></div>
          {#if admin && upd.canApply}
            <div><dt>{tr("Installation")}</dt><dd>
              <select class="input sel upd-mode" aria-label={tr("Installation des mises à jour")} value={upd.mode ?? "manual"} disabled={modeBusy} onchange={(e) => setUpdMode((e.currentTarget as HTMLSelectElement).value)}>
                <option value="manual">{tr("à la main, avec le bouton")}</option>
                <option value="auto">{tr("automatique, la nuit")}</option>
              </select>
            </dd></div>
          {/if}
        {/if}
        <div><dt>Z-Wave</dt><dd>{sys.zwave.mode === "direct" ? tr("Z-Wave JS en direct") : sys.zwave.mode === "simulator" ? tr("réseau simulé") : sys.zwave.mode === "mqtt" ? tr("Z-Wave JS UI par MQTT") : tr("aucune clé")}{sys.zwave.driver ? ` · ${sys.zwave.driver}` : ""}</dd></div>
        <div><dt>{tr("Pilotage")}</dt><dd>{sys.control ? tr("actif") : tr("désactivé")}</dd></div>
        <div><dt>{tr("Base de données")}</dt><dd>{mb(sys.dbBytes)}</dd></div>
        <div><dt>{tr("Démarré")}</dt><dd>{ago(sys.startedAt)}</dd></div>
      </dl>
    {/if}
    {#if admin && upd?.canApply && upd.mode === "auto"}
      <p class="faint small upd-hint">{tr("Vers {h} h du matin, NeoHome installe la nouvelle version, vérifie qu'elle répond, et revient à la précédente sinon. Tu reçois une notification.", { h: upd.autoHour ?? 4 })}{upd.channel === "test" ? ` ${tr("Sur le canal test, chaque version d'essai sera installée.")}` : ""}</p>
    {/if}
    {#if updBusy || updating}
      <StepBar
        name={tr("Mise à jour en cours")}
        pct={updProgress ? Math.round(((updProgress.step - 0.5) / updProgress.steps) * 100) : 4}
        label={updProgress ? `${tr("Étape {step} sur {steps}", { step: updProgress.step, steps: updProgress.steps })} : ${updStage[updProgress.stage]()}` : tr("Mise à jour en cours…")}
      />
    {/if}
    <div class="btns">{#if admin && upd?.updateAvailable && upd.canApply}<button class="btn small" disabled={updBusy || updating} onclick={askUpdate}><Download /> {updBusy || updating ? tr("Mise à jour…") : tr("Mettre à jour")}</button>{:else if admin && upd?.updateAvailable && !upd.canApply}<span class="faint small">{tr("Pour mettre à jour d'ici, tape une fois sur la machine :")} <code>sudo neohome-setup --maj</code></span>{/if}<a class="btn small" href="#/sante">{tr("Voir la santé de la maison")}</a>{#if admin}<a class="btn small" href="/api/registry/export"><Download /> {tr("Exporter les appareils")}</a>{/if}</div>
  </section>
  {#if admin}
  <details class="panel pad adv">
    <summary><b>{tr("Réglages avancés")}</b> <span class="faint">{tr("· à faire une fois, à l'installation")}</span></summary>
  <section class="sub-panel">
    <h2>{tr("Alertes vers un workflow")}</h2>
    <p class="muted">{tr("Facultatif : chaque alerte peut aussi partir vers un workflow (n8n, puis Telegram, e-mail…).")}</p>
    <form class="form" onsubmit={(e) => (e.preventDefault(), run(() => put("/api/settings/notify", { webhookUrl: webhook }), tr("Adresse enregistrée")))}>
      <label class="field"><span>{tr("Adresse du webhook")}</span><input class="input" type="url" bind:value={webhook} placeholder="https://n8n.exemple.fr/webhook/neohome" /></label>
      <div class="btns"><button class="btn primary" type="submit">{tr("Enregistrer")}</button><button class="btn" type="button" onclick={() => run(() => post("/api/notifications/test"), tr("Alerte de test envoyée"))}>{tr("Tester")}</button></div>
    </form>
  </section>
  </details>
  {/if}
  {/if}
</div>

<Sheet bind:open={notesOpen} title={tr("Mettre à jour NeoHome")}>
  <div class="upd-notes">
    {#if upd?.latest}<p class="faint small upd-ver">{tr("Version {a} → {b}", { a: shortVer(upd.current), b: shortVer(upd.latest) })}</p>{/if}
    <h3>{tr("Ce qui change")}</h3>
    {#if notesBusy}
      <p class="faint">{tr("Lecture des nouveautés…")}</p>
    {:else if notes && notes.notes.length}
      {#each notes.notes as n (n.date + n.title)}
        <article>
          <b>{n.title}</b> <span class="faint small">{noteDay(n.date)}</span>
          <ul>{#each n.items as item}<li>{item}</li>{/each}</ul>
        </article>
      {/each}
    {:else if notes && !notes.error}
      <p>{tr("Des corrections et des améliorations, sans nouveauté annoncée.")}</p>
    {:else}
      <p class="faint">{tr("La liste des nouveautés n'a pas pu être lue. Tu peux installer quand même.")}</p>
    {/if}
    {#if notes?.page}<p class="small"><a href={notes.page} target="_blank" rel="noopener">{tr("Toutes les nouveautés sur le site")}</a></p>{/if}
    <p class="faint small">{tr("NeoHome redémarre pendant deux à trois minutes. Si la nouvelle version ne démarre pas, la précédente revient toute seule.")}</p>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => (notesOpen = false)}>{tr("Plus tard")}</button>
    <button class="btn primary" disabled={updBusy || updating} onclick={confirmUpdate}><Download /> {tr("Installer maintenant")}</button>
  {/snippet}
</Sheet>

<style>
  .head {
    margin-bottom: 18px;
  }
  .who {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .adv {
    grid-column: 1 / -1;
  }
  .adv summary {
    cursor: pointer;
    list-style: revert;
  }
  .adv[open] summary {
    margin-bottom: 12px;
  }
  .sub-panel {
    display: grid;
    gap: 10px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .cats {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 16px;
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 6px 0;
    background: var(--bg);
  }
  /* En verre : la barre laisse voir l'aurore, floutée. */
  :global(html.glass) .cats {
    background: transparent;
    -webkit-backdrop-filter: blur(24px) saturate(170%);
    backdrop-filter: blur(24px) saturate(170%);
  }
  .cat {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink-2);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .cat:hover {
    color: var(--ink);
  }
  .cat.on {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  @media (max-width: 640px) {
    .cats {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .cat {
      white-space: nowrap;
    }
  }
  /* Des blocs qui s'assemblent en rectangle : chaque ligne est remplie sur toute la largeur, les blocs
     d'une même ligne ont la même hauteur, et le dernier s'élargit pour ne laisser aucun trou. */
  .cols {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    align-items: stretch;
  }
  .cols > :global(*) {
    flex: 1 1 380px;
    min-width: 0;
    align-content: start;
  }
  .cols > :global(.wide) {
    flex-basis: 100%;
  }
  .cols > :global(.big) {
    flex-grow: 2;
    flex-basis: 560px;
  }
  .pad {
    padding: 18px 20px;
    display: grid;
    gap: 12px;
  }
  .form {
    display: grid;
    gap: 12px;
  }
  /* La maison : le nom et l'adresse côte à côte, puis la position, puis l'adresse publique. */
  .site {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .site > .c2 {
    grid-column: span 2;
  }
  .site > .c4 {
    grid-column: span 4;
  }
  .site > .c6 {
    grid-column: 1 / -1;
  }
  .site > button {
    justify-self: start;
    min-width: 200px;
  }
  .three {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .line .grow {
    flex: 1;
    min-width: 0;
  }
  .line .title {
    font-weight: 700;
  }
  .line .sub {
    font-size: 0.86rem;
    color: var(--ink-2);
  }
  .note {
    font-size: 0.88rem;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--amber-soft);
    color: var(--amber);
    font-weight: 600;
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .small {
    font-size: 0.82rem;
    white-space: nowrap;
  }
  /* Choix « à la main / automatique » : un menu discret, aligné à droite comme les autres valeurs. */
  .upd-mode {
    width: auto;
    min-width: 0;
    max-width: 100%;
    text-overflow: ellipsis;
    padding: 4px 28px 4px 10px;
    font: inherit;
    font-weight: 650;
  }
  .upd-notes h3 {
    margin: 0 0 10px;
    font-size: 1.05rem;
  }
  .upd-notes article {
    margin-bottom: 14px;
  }
  .upd-notes p {
    white-space: normal;
    line-height: 1.4;
  }
  .upd-notes ul {
    margin: 6px 0 0;
    padding-left: 20px;
    display: grid;
    gap: 4px;
    line-height: 1.4;
  }
  .upd-ver {
    margin: 0 0 12px;
    white-space: normal;
  }
  .upd-hint {
    margin: 8px 0 0;
    max-width: 60ch;
    white-space: normal;
    line-height: 1.4;
  }
  dl {
    margin: 0;
    display: grid;
    /* minmax(0, …) : une valeur longue (ou un menu) passe à la ligne au lieu d'élargir la carte sur téléphone */
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
  dl div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
  dt {
    color: var(--ink-2);
    flex: none;
  }
  dd {
    margin: 0;
    min-width: 0;
    font-weight: 700;
    text-align: right;
    overflow-wrap: anywhere;
  }
  @media (max-width: 640px) {
    .cols > :global(*) {
      flex-basis: 100%;
    }
    .site {
      grid-template-columns: 1fr;
    }
    .site > :global(*) {
      grid-column: auto;
    }
  }
  .langrow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .langrow h2 {
    margin: 0;
  }
  .lang {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 0.9rem;
  }
</style>
