<script lang="ts">
  import { tr } from "./lib/i18n";
  import { Bell, CloudSun, DoorOpen, Ellipsis, Flame, LayoutDashboard, MessageCircle, Moon, Sparkles, Sun, Zap } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { post, setUnauthorizedHandler } from "./lib/api";
  import { route } from "./lib/router.svelte";
  import { app, isAdmin, isGuest, isTabletAccount, loadAll, loadAuth, onStreamReopen, refreshNow, startStream, toast } from "./lib/state.svelte";
  import { watchFreshness } from "./lib/freshness.svelte";
  import Toasts from "./components/Toasts.svelte";
  import FreshNotice from "./components/FreshNotice.svelte";
  import UpdateNotice from "./components/UpdateNotice.svelte";
  import Assistant from "./components/Assistant.svelte";
  import HouseSwitcher from "./components/HouseSwitcher.svelte";
  import { moreItems } from "./lib/moreItems";
  import { hasBoiler } from "./lib/house";
  import { isDark, loadAppearance, theme, toggleTheme } from "./lib/theme.svelte";
  import Home from "./pages/Home.svelte";
  import Rooms from "./pages/Rooms.svelte";
  import More from "./pages/More.svelte";
  import Room from "./pages/Room.svelte";
  import Add from "./pages/Add.svelte";
  import Devices from "./pages/Devices.svelte";
  import DevicePage from "./pages/Device.svelte";
  import DeviceAdvanced from "./pages/DeviceAdvanced.svelte";
  import Energy from "./pages/Energy.svelte";
  import Electricity from "./pages/Electricity.svelte";
  import Automations from "./pages/Automations.svelte";
  import AutomationEdit from "./pages/AutomationEdit.svelte";
  import SceneEdit from "./pages/SceneEdit.svelte";
  import Weather from "./pages/Weather.svelte";
  import House3D from "./pages/House3D.svelte";
  import Network from "./pages/Network.svelte";
  import SettingsPage from "./pages/Settings.svelte";
  import Login from "./pages/Login.svelte";
  import Setup from "./pages/Setup.svelte";
  import Notifications from "./pages/Notifications.svelte";
  import Planning from "./pages/Planning.svelte";
  import Health from "./pages/Health.svelte";
  import Activity from "./pages/Activity.svelte";
  import Tablet from "./pages/Tablet.svelte";
  import Invitation from "./pages/Invitation.svelte";
  import Join from "./pages/Join.svelte";
  import GuestHome from "./pages/GuestHome.svelte";

  let phase = $state<"loading" | "login" | "setup" | "app">("loading");
  let chatOpen = $state(false);
  const dark = $derived((void theme.mode, isDark()));

  /**
   * Six entrées, toujours les mêmes : Tableau, Pièces, Énergie, Météo, Scénarios, Plus.
   * Le reste (appareils, planning, maison 3D, réseau, activité, santé, réglages) est rangé dans « Plus ».
   */
  const NAV = [
    { href: "#/", label: tr("Tableau"), icon: LayoutDashboard, match: (p: string[]) => p.length === 0 },
    { href: "#/pieces", label: tr("Pièces"), icon: DoorOpen, match: (p: string[]) => p[0] === "pieces" },
    { href: "#/electricite", label: tr("Énergie"), icon: Zap, match: (p: string[]) => p[0] === "electricite" || p[0] === "energie" },
    { href: "#/meteo", label: tr("Météo"), icon: CloudSun, match: (p: string[]) => p[0] === "meteo" },
    { href: "#/automatismes", label: tr("Scénarios"), icon: Sparkles, match: (p: string[]) => p[0] === "automatismes" || p[0] === "scenes" },
    { href: "#/plus", label: tr("Plus"), icon: Ellipsis, match: (p: string[]) => ["plus", "appareils", "ajouter", "planning", "maison-3d", "reseau", "activite", "sante", "reglages", "alertes"].includes(p[0] ?? "") },
  ];
  /**
   * Grand écran : la colonne de gauche a la place de tout montrer, « Plus » s'efface et ses entrées
   * suivent les cinq premières (demande du 18/12). Les Alertes restent en bas, avec leur pastille.
   */
  const extra = $derived(moreItems().filter((i) => i.href !== "#/alertes"));
  /** Sur téléphone, la barre du bas garde cinq entrées : la météo est sur le tableau. */
  const TABS = NAV.filter((n) => n.href !== "#/meteo");

  async function boot() {
    try {
      // Lien de tablette (#/tablette?jeton=…) : échangé une seule fois contre un cookie, puis retiré de l'adresse.
      const jeton = route.query.get("jeton");
      if (route.parts[0] === "tablette" && jeton) {
        try {
          await post("/api/auth/tablet", { token: jeton });
          toast(tr("Tablette connectée à NeoHome"), "ok");
        } catch (e) {
          toast((e as Error).message, "error", 10000);
        }
        location.replace("#/tablette");
      }
      const a = await loadAuth();
      if (!a.setupDone) return (phase = "setup");
      if (!a.loggedIn) return (phase = "login");
      phase = "app";
      void loadAppearance();
      if (isGuest()) return;
      await loadAll();
      startStream();
      void refreshNow();
    } catch (e) {
      app.error = (e as Error).message;
      phase = "app";
    }
  }

  onMount(() => {
    setUnauthorizedHandler(() => (phase = "login"));
    void boot();
    // Retour sur l'onglet : on relit tout et on réinterroge les vannes.
    const vis = () => document.visibilityState === "visible" && phase === "app" && !isGuest() && (void loadAll(), void refreshNow());
    document.addEventListener("visibilitychange", vis);
    const t = setInterval(() => phase === "app" && void loadAll(), 60_000);
    // Après une mise à jour, la page restée ouverte se recharge d'elle-même (écran de connexion compris).
    const stopFresh = watchFreshness(onStreamReopen, () => toast(tr("NeoHome a été mis à jour : cette page vient de se recharger."), "ok", 6000));
    return () => {
      document.removeEventListener("visibilitychange", vis);
      clearInterval(t);
      stopFresh();
    };
  });

  const p = $derived(route.parts);
  const unread = $derived(app.home?.notifications.unread ?? 0);
</script>

{#if phase === "loading"}
  <div class="splash"><span class="logo"><Flame size={28} /></span></div>
{:else if p[0] === "invitation"}
  <Invitation onDone={() => (location.replace("#/"), void boot())} />
{:else if p[0] === "rejoindre"}
  <Join onDone={() => (location.replace("#/"), void boot())} />
{:else if phase === "login"}
  <Login onDone={boot} />
{:else if phase === "setup"}
  <Setup onDone={boot} />
{:else if isGuest()}
  <GuestHome tablet={isTabletAccount() || p[0] === "tablette"} />
{:else if p[0] === "tablette" || isTabletAccount()}
  <Tablet />
{:else}
  <div class="shell">
    <nav class="rail" aria-label={tr("Navigation")}>
      <div class="brand">
        <a class="logo" href="#/" aria-label={tr("Accueil")}><Flame size={20} /></a>
        <span class="brand-text"><a href="#/"><b>NeoHome</b></a><HouseSwitcher /></span>
      </div>
      {#each NAV as n (n.href)}
        <a href={n.href} class="nav" class:plus={n.href === "#/plus"} aria-current={n.match(p) ? "page" : undefined}><n.icon size={20} /> <span class="lbl">{n.label}</span></a>
      {/each}
      <div class="rail-more">
        {#each extra as i (i.href)}
          <a href={i.href} class="nav" aria-current={p[0] === i.href.slice(2) ? "page" : undefined}><i.icon size={20} /> <span class="lbl">{i.label}</span></a>
        {/each}
      </div>
      <div class="rail-foot">
        <a href="#/alertes" class="nav" aria-current={p[0] === "alertes" ? "page" : undefined}><Bell size={20} /> <span class="lbl">{tr("Alertes")}</span> {#if unread}<span class="badge">{unread}</span>{/if}</a>
        <button class="nav theme" onclick={toggleTheme} aria-label={dark ? tr("Passer en mode clair") : tr("Passer en mode sombre")}>{#if dark}<Sun size={20} /> <span class="lbl">{tr("Mode clair")}</span>{:else}<Moon size={20} /> <span class="lbl">{tr("Mode sombre")}</span>{/if}</button>
        <span class="live" class:on={app.live} title={app.live ? tr("En direct") : tr("Hors ligne")}><i></i><span class="lbl">{app.live ? tr("En direct") : tr("Hors ligne")}</span></span>
      </div>
    </nav>

    <main class:wide={p.length === 0}>
      <button class="theme-mobile" onclick={toggleTheme} aria-label={dark ? tr("Passer en mode clair") : tr("Passer en mode sombre")}>{#if dark}<Sun size={20} />{:else}<Moon size={20} />{/if}</button>
      {#if app.error}<div class="banner">{app.error}</div>{/if}
      {#if p.length === 0}<Home />
      {:else if p[0] === "pieces" && p[1]}{#key p[1]}<Room id={p[1]} />{/key}
      {:else if p[0] === "pieces"}<Rooms />
      {:else if p[0] === "plus"}<More />
      {:else if p[0] === "appareils" && p[1] && p[2] === "avance" && isAdmin()}{#key p[1]}<DeviceAdvanced id={p[1]} />{/key}
      {:else if p[0] === "appareils" && p[1]}{#key p[1]}<DevicePage id={p[1]} />{/key}
      {:else if p[0] === "appareils"}<Devices />
      {:else if p[0] === "ajouter"}<Add />
      {:else if p[0] === "planning"}<Planning />
      {:else if p[0] === "energie"}{#if hasBoiler(app.home)}<Energy />{:else}<Electricity />{/if}
      {:else if p[0] === "electricite"}<Electricity />
      {:else if p[0] === "automatismes" && p[1]}{#key p[1]}<AutomationEdit id={p[1]} />{/key}
      {:else if p[0] === "automatismes"}<Automations />
      {:else if p[0] === "scenes" && p[1]}{#key p[1]}<SceneEdit id={p[1]} />{/key}
      {:else if p[0] === "meteo"}<Weather />
      {:else if p[0] === "maison-3d" && app.home?.house3d}<House3D />
      {:else if p[0] === "reseau" && isAdmin()}<Network />
      {:else if p[0] === "reglages"}<SettingsPage />
      {:else if p[0] === "alertes"}<Notifications />
      {:else if p[0] === "sante"}<Health />
      {:else if p[0] === "activite"}<Activity />
      {:else}<Home />{/if}
    </main>

    <nav class="tabbar" aria-label={tr("Navigation principale")}>
      {#each TABS as n (n.href)}
        <a href={n.href} aria-current={n.match(p) ? "page" : undefined}><n.icon size={22} /><span>{n.label}</span>{#if n.href === "#/plus" && unread}<i class="dot"></i>{/if}</a>
      {/each}
    </nav>
    {#if !chatOpen}
      <button class="fab" onclick={() => (chatOpen = true)} aria-label={tr("Ouvrir l'assistant")}><MessageCircle size={24} /><span>{tr("Assistant")}</span></button>
    {:else}
      <Assistant onclose={() => (chatOpen = false)} />
    {/if}
    <!-- Une mise à jour attend : l'administrateur le voit où qu'il soit, sans aller dans les réglages. -->
    {#if isAdmin()}<UpdateNotice />{/if}
  </div>
{/if}
<FreshNotice />
<Toasts />

<style>
  .splash {
    min-height: 100vh;
    display: grid;
    place-items: center;
  }
  .logo {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--ink);
    color: var(--accent);
  }
  .shell {
    min-height: 100vh;
  }
  .rail {
    position: fixed;
    inset: 0 auto 0 0;
    width: var(--rail);
    padding: 20px 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    border-right: 1px solid var(--line);
    background: var(--bg);
  }
  .brand {
    display: flex;
    gap: 10px;
    align-items: center;
    text-decoration: none;
    margin: 0 6px 22px;
  }
  .brand-text {
    min-width: 0;
    flex: 1;
  }
  .brand-text > a {
    text-decoration: none;
  }
  .brand b {
    display: block;
    font-family: var(--display);
    font-size: 1.1rem;
    letter-spacing: -0.02em;
  }
  .nav {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 12px;
    text-decoration: none;
    font-weight: 700;
    color: var(--ink-2);
  }
  .nav:hover {
    background: var(--bg-2);
    color: var(--ink);
  }
  .nav[aria-current="page"] {
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-1);
    border: 1px solid var(--line);
  }
  /* Grand écran : les entrées de « Plus » dans la colonne, « Plus » caché. */
  .nav.plus {
    display: none;
  }
  .rail-more {
    display: grid;
    gap: 2px;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }
  .rail-more .nav {
    padding: 8px 12px;
    font-weight: 600;
  }
  .rail {
    overflow-y: auto;
  }
  .rail-foot {
    margin-top: auto;
    display: grid;
    gap: 8px;
  }
  .badge {
    margin-left: auto;
    background: var(--accent);
    color: #fff;
    border-radius: 999px;
    font-size: 0.75rem;
    padding: 1px 7px;
  }
  .theme {
    border: 0;
    background: none;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
    text-align: left;
  }
  .theme-mobile {
    display: none;
  }
  .fab {
    position: fixed;
    z-index: 55;
    right: 24px;
    bottom: 24px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 20px 14px 16px;
    border: 0;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font: inherit;
    font-weight: 800;
    box-shadow: var(--shadow-2);
    cursor: pointer;
  }
  .fab:hover {
    filter: brightness(1.08);
  }
  .live {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    color: var(--ink-3);
    font-size: 0.84rem;
  }
  .live i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ink-3);
  }
  .live.on i {
    background: var(--moss);
    box-shadow: 0 0 0 4px var(--moss-soft);
  }
  main {
    margin-left: var(--rail);
    padding: 28px clamp(16px, 3vw, 40px) 60px;
    max-width: calc(1240px + var(--rail));
  }
  .banner {
    background: var(--alert-soft);
    color: var(--alert);
    padding: 10px 14px;
    border-radius: 12px;
    font-weight: 700;
    margin-bottom: 16px;
  }
  .tabbar {
    display: none;
  }
  /* Le tableau profite des grands écrans (trois colonnes). */
  main.wide {
    max-width: calc(1720px + var(--rail));
  }
  /* Tablette debout (iPad, tablette Android) : un rail d'icônes, les libellés dessous, plutôt que la
     barre d'onglets du téléphone ; le contenu garde presque toute la largeur. */
  @media (min-width: 700px) and (max-width: 1279px) {
    :global(:root) {
      --rail: 92px;
    }
    /* Colonne d'icônes étroite : pas la place, « Plus » revient. */
    .nav.plus {
      display: flex;
    }
    .rail-more {
      display: none;
    }
    .rail {
      padding: 16px 8px;
      align-items: stretch;
    }
    .brand {
      justify-content: center;
      margin: 0 0 18px;
    }
    .brand-text {
      display: none;
    }
    .nav {
      position: relative;
      flex-direction: column;
      gap: 4px;
      padding: 10px 4px;
      font-size: 0.72rem;
      text-align: center;
      line-height: 1.15;
    }
    .theme {
      text-align: center;
    }
    .badge {
      position: absolute;
      top: 4px;
      right: 14px;
      margin: 0;
    }
    .live {
      justify-content: center;
    }
    .live .lbl {
      display: none;
    }
  }
  @media (max-width: 699px) {
    .rail {
      display: none;
    }
    .theme-mobile {
      display: grid;
      place-items: center;
      position: absolute;
      top: 14px;
      right: 14px;
      z-index: 5;
      width: 40px;
      height: 40px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: var(--panel);
      color: var(--ink-2);
      cursor: pointer;
    }
    main {
      position: relative;
    }
    .fab {
      right: 16px;
      bottom: calc(80px + env(safe-area-inset-bottom));
      padding: 14px;
    }
    .fab span {
      display: none;
    }
    main {
      margin-left: 0;
      padding: 18px 16px calc(100px + env(safe-area-inset-bottom));
    }
    .tabbar {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      position: fixed;
      z-index: 50;
      inset: auto 0 0 0;
      padding: 6px 4px calc(6px + env(safe-area-inset-bottom));
      background: color-mix(in srgb, var(--panel) 88%, transparent);
      backdrop-filter: blur(16px);
      border-top: 1px solid var(--line);
    }
    .tabbar a {
      position: relative;
      display: grid;
      justify-items: center;
      gap: 2px;
      padding: 6px 0;
      border: 0;
      background: none;
      text-decoration: none;
      color: var(--ink-3);
      font-size: 0.72rem;
      font-weight: 700;
      cursor: pointer;
    }
    .tabbar [aria-current="page"] {
      color: var(--ink);
    }
    .tabbar .dot {
      position: absolute;
      top: 4px;
      right: calc(50% - 16px);
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
    }
  }
</style>
