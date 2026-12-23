<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ChevronRight, Plus, TriangleAlert } from "@lucide/svelte";
  import BoilerCard from "../components/BoilerCard.svelte";
  import BoilerDirectCard from "../components/BoilerDirectCard.svelte";
  import { hasBoiler } from "../lib/chauffage";
  import GateControl from "../components/GateControl.svelte";
  import HouseModeCard from "../components/HouseMode.svelte";
  import RoomsBoard from "../components/RoomsBoard.svelte";
  import WeatherCards from "../components/WeatherCards.svelte";
  import { get, post } from "../lib/api";
  import { ago, deg, thermal, time } from "../lib/format";
  import { hasHeating } from "../lib/house";
  import { ICONS, type IconName } from "../lib/icons";
  import { app, isAdmin, loadHome, toast } from "../lib/state.svelte";
  import type { Scene } from "../lib/types";
  import { wxIcon, wxLabel, type Wx } from "../lib/weather";

  const h = $derived(app.home);
  /** Chaudière lue par son port de service (Viessmann Optolink) : la carte de l'accueil, faute de prise mesurée. */
  const directBoiler = $derived(app.devices.find((d) => d.kind === "boiler" && d.integration === "viessmann") ?? null);
  // Sans chaudière, vanne ni thermostat, l'accueil ne parle pas de chauffage (modes, coups de pouce de chauffe).
  const heating = $derived(hasHeating(h));
  /** Météo du jour (maintenant, soleil, lune), relue toutes les 10 minutes. */
  let wx = $state<Wx | null>(null);
  $effect(() => {
    const load = () => get<Wx>("/api/weather").then((x) => (wx = x)).catch(() => {});
    load();
    const id = setInterval(load, 10 * 60_000);
    return () => clearInterval(id);
  });
  /** Portes de garage et portails : un simple bouton sur l'accueil. */
  const gates = $derived(app.devices.filter((d) => d.kind === "gate" && d.controls?.pulse));
  const issues = $derived(h ? h.rooms.flatMap((r) => r.issues.map((i) => ({ ...i, room: r.name }))) : []);
  let asking = $state<string | null>(null);
  let applying = $state<string | null>(null);

  // Absence / Hors-gel existent déjà comme modes de la maison : on ne les montre pas deux fois.
  const quickScenes = $derived((h?.scenes ?? []).filter((x) => !/^(absen|hors[- ]?gel)/i.test(x.name.normalize("NFD").replace(/[\u0300-\u036f]/g, ""))));

  // Sans chauffage, seules les scènes qui allument ou coupent quelque chose ont un sens.
  const shownScenes = $derived(heating ? quickScenes : quickScenes.filter((s) => s.actions.some((a) => a.power !== undefined)));

  async function scene(s: Scene) {
    if (asking !== s.id) {
      asking = s.id;
      setTimeout(() => asking === s.id && (asking = null), 4000);
      return;
    }
    asking = null;
    applying = s.id;
    try {
      const r = await post<{ applied: unknown[]; skipped: unknown[]; failed: Array<{ name: string; error: string }> }>(`/api/scenes/${s.id}/apply`);
      toast(tr("{name} : {length} appareil{v} réglé{v2}{v3}{v4}", { name: s.name, length: r.applied.length, v: r.applied.length > 1 ? "s" : "", v2: r.applied.length > 1 ? "s" : "", v3: r.failed.length ? tr(", {length} en échec", { length: r.failed.length }) : "", v4: r.skipped.length ? tr(", {length} sauté{v}", { length: r.skipped.length, v: r.skipped.length > 1 ? "s" : "" }) : "" }), r.failed.length ? "error" : "ok", 6000);
      await loadHome();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      applying = null;
    }
  }
</script>

{#if !h}
  <p class="muted">{tr("Lecture de la maison…")}</p>
{:else}
  {@const inT = h.indoor}
  {@const outT = h.outside?.temperature ?? null}
  <header class="hero">
    <div class="title">
      <h1>{h.site.name}</h1>
    </div>
    {#if wx}
      <WeatherCards w={wx} lead={heating || inT !== null ? inside : undefined} />
      {#snippet inside()}
        <div class="card inside" style:--in={thermal(inT)} style:--out={thermal(outT)}>
          <h3>{tr("Dedans")}</h3>
          <span class="big num">{deg(inT)}</span>
          <span class="faint">{tr("moyenne des pièces chauffées")}</span>
          {#if inT !== null && outT !== null}<span class="ecart"><span class="bar" aria-hidden="true"></span><small class="num">{tr("{v} d'écart", { v: deg(inT - outT, 0) })}</small></span>{/if}
        </div>
      {/snippet}
    {:else}
      <div class="gap" class:solo={!heating && inT === null} style:--in={thermal(inT)} style:--out={thermal(outT)}>
        {#if heating || inT !== null}
          <div class="side">
            <span class="lbl">{tr("Dedans")}</span>
            <span class="big num">{deg(inT)}</span>
            <span class="faint">{tr("moyenne des pièces chauffées")}</span>
          </div>
          <div class="bar" aria-hidden="true"></div>
        {/if}
        <div class="side right">
          <span class="lbl">{tr("Dehors")} {#if h.outside}{@const W = wxIcon(h.outside.code, h.outside.isDay !== false)}<W size={18} />{/if}</span>
          <span class="big num">{deg(outT)}</span>
          <span class="faint">{h.outside ? wxLabel(h.outside.code) : tr("pas de météo")}{#if h.today} · {deg(h.today.tmin, 0)} / {deg(h.today.tmax, 0)}{/if}</span>
        </div>
      </div>
    {/if}
  </header>

  <div class="board">
    <div class="col left">
    {#if heating}<HouseModeCard compact />{/if}

    <section class="scenes" aria-label={tr("Scènes")}>
      <span class="lbl">{heating ? tr("Coup de pouce") : tr("Scènes")}</span>
      {#each shownScenes as s (s.id)}
        {@const I = ICONS[s.icon as IconName] ?? ICONS.sparkles}
        <button class="scene" style:--sc={s.color} class:ask={asking === s.id} class:last={h.lastScene?.id === s.id} disabled={applying !== null || !h.control.enabled} onclick={() => scene(s)} title={s.description}>
          <span class="si"><I size={18} /></span>
          <span class="st">{asking === s.id ? tr("Appliquer ?") : applying === s.id ? tr("En cours…") : s.name}</span>
        </button>
      {/each}
      <a class="scene add" href="#/scenes/nouvelle" aria-label={tr("Nouvelle scène")}><span class="si"><Plus size={18} /></span><span class="st">{tr("Scène")}</span></a>
    </section>


      {#each gates as g (g.id)}
        <section class="panel gate">
          <div class="gate-head"><b>{g.name}</b><a class="faint" href="#/appareils/{g.id}" aria-label={tr("Fiche de {name}", { name: g.name })}><ChevronRight size={18} /></a></div>
          <GateControl device={g} compact disabled={/dead/i.test(g.status ?? "")} />
        </section>
      {/each}
    </div>
    <div class="col center">

    {#if !app.devices.length}
      <section class="empty panel">
        <h2>{tr("Ajoute ton premier appareil")}</h2>
        <p class="muted">{tr("NeoHome lit ce que l'appareil sait faire, et tu choisis ce que tu gardes.")}</p>
        {#if isAdmin()}<a class="btn primary" href="#/reseau"><Plus /> {tr("Ajouter un appareil")}</a>{/if}
      </section>
    {/if}

    {#if issues.length}
      <section class="issues">
        <TriangleAlert size={18} />
        <p>{#each issues as i, k (i.device + i.kind)}{k ? " · " : ""}<a href="#/appareils/{i.device}">{i.name}</a> {i.kind === "dead" ? tr("ne répond pas") : tr("pile faible")}{/each}</p>
      </section>
    {/if}

    <RoomsBoard hint={false} />

    </div>
    <div class="col right">
      {#if h.boiler}<BoilerCard b={h.boiler} now={h.now} />
      {:else if directBoiler}<BoilerDirectCard device={directBoiler} />
      {:else if hasBoiler(h.site.heating) && isAdmin()}
        <a class="card panel follow" href="#/ajouter">
          <b>{tr("Suivre ta chaudière")}</b>
          <span class="muted">{tr("Une prise qui mesure la consommation, ou le cordon Optolink d'une Viessmann : NeoHome voit le brûleur, compte les démarrages et te prévient si elle ne chauffe plus.")}</span>
          <span class="btn small primary"><Plus /> {tr("Ajouter un appareil")}</span>
        </a>
      {/if}
    {#if h.notifications.latest.length}
      <section>
        <div class="section-head"><h2>{tr("Dernières alertes")}</h2><a href="#/alertes" class="faint">{tr("Tout voir")}</a></div>
        <div class="list">
          {#each h.notifications.latest.slice(0, 3) as n (n.at + n.title)}
            <div class="row"><div class="grow"><div class="title">{n.title}</div><div class="sub">{n.message}</div></div><span class="faint">{time(n.at)}</span></div>
          {/each}
        </div>
      </section>
    {/if}
    </div>
  </div>
  <p class="foot faint">{tr("Mis à jour {now}", { now: ago(h.now) })}{h.control.zwave === "simulator" ? tr(" · réseau simulé") : ""}</p>
{/if}

<style>
  .follow {
    display: grid;
    gap: 8px;
    justify-items: start;
    padding: 18px;
    margin-bottom: 22px;
    text-decoration: none;
    color: var(--ink);
  }
  .hero {
    display: grid;
    gap: 18px;
    margin-bottom: 22px;
  }
  .title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .inside {
    display: grid;
    align-content: start;
    gap: 4px;
  }
  .inside .big {
    color: var(--in);
    font-size: clamp(2.4rem, 4.2vw, 3.8rem);
  }
  /* Sur téléphone, « dedans » tient sur une ligne. */
  @media (max-width: 520px) {
    .inside {
      grid-template-columns: 1fr auto;
      align-items: center;
    }
    .inside .big {
      grid-row: 1 / span 2;
      grid-column: 2;
      font-size: 2.4rem;
    }
    .inside h3 {
      margin: 0 !important;
    }
    .ecart {
      display: none;
    }
  }
  .ecart {
    display: grid;
    gap: 4px;
    margin-top: 8px;
    color: var(--ink-3);
  }
  .gap {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 20px;
    padding: 22px 24px;
    border-radius: var(--r-l);
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: var(--shadow-1);
  }
  .side {
    display: grid;
    gap: 2px;
  }
  .side.right {
    text-align: right;
    justify-items: end;
  }
  /* Maison sans chauffage ni sonde : il ne reste que le temps qu'il fait dehors. */
  .gap.solo {
    grid-template-columns: 1fr;
  }
  .gap.solo .side.right {
    text-align: left;
    justify-items: start;
  }
  .lbl {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    font-weight: 700;
    color: var(--ink-2);
  }
  .big {
    font-size: clamp(2.6rem, 7vw, 4.2rem);
    font-weight: 700;
    line-height: 1;
  }
  .side:first-child .big {
    color: var(--in);
  }
  .side.right .big {
    color: var(--out);
  }
  /* L'écart dedans / dehors, de la couleur de l'un à celle de l'autre. */
  .bar {
    height: 10px;
    border-radius: 10px;
    background: linear-gradient(90deg, var(--in), var(--out));
    opacity: 0.85;
  }
  .scenes .lbl {
    align-self: center;
    font-size: 0.8rem;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .scenes {
    display: flex;
    gap: 10px;
    overflow-x: auto;
    padding: 2px 2px 8px;
    margin: 0 -2px 18px;
    scrollbar-width: none;
  }
  .scene {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 16px 8px 8px;
    border-radius: 16px;
    border: 1px solid var(--line);
    background: var(--panel);
    cursor: pointer;
    font-weight: 700;
    white-space: nowrap;
    text-decoration: none;
    color: var(--ink);
    transition: background 0.15s, border-color 0.15s;
  }
  .scene .si {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 11px;
    background: color-mix(in srgb, var(--sc, var(--ink-3)) 16%, transparent);
    color: var(--sc, var(--ink-2));
  }
  .scene.last {
    border-color: var(--sc);
  }
  .scene.ask {
    background: var(--sc);
    color: #fff;
    border-color: var(--sc);
  }
  .scene.ask .si {
    background: rgb(255 255 255 / 22%);
    color: #fff;
  }
  .scene.add {
    border-style: dashed;
    color: var(--ink-2);
  }
  .empty {
    padding: 22px;
    display: grid;
    gap: 10px;
    justify-items: start;
    margin-bottom: 22px;
    background: linear-gradient(135deg, var(--ember-soft), var(--panel) 60%);
  }
  .issues {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 12px 16px;
    border-radius: var(--r-m);
    background: var(--amber-soft);
    color: var(--amber);
    font-weight: 700;
    margin-bottom: 18px;
  }
  .issues a {
    color: inherit;
  }
  /* La ligne du cadenas : discrète à l'usage, bien visible quand on range. */
  /* Le tableau : la météo en bandeau, puis trois colonnes sur grand écran (réglages rapides, pièces,
     chaudière et alertes), deux sur un écran moyen, une seule sur téléphone. */
  .board {
    display: grid;
    gap: 18px;
    align-items: start;
  }
  .col {
    display: grid;
    gap: 16px;
    min-width: 0;
    align-content: start;
  }
  .col:empty {
    display: none;
  }
  @media (min-width: 1100px) {
    .board {
      grid-template-columns: minmax(0, 1fr) 340px;
      grid-template-areas:
        "center left"
        "center right";
    }
    .left {
      grid-area: left;
    }
    .center {
      grid-area: center;
    }
    .right {
      grid-area: right;
    }
  }
  @media (min-width: 1560px) {
    .board {
      grid-template-columns: 320px minmax(0, 1fr) 360px;
      grid-template-areas: "left center right";
    }
  }
  /* En colonne, les scènes passent à la ligne au lieu de défiler. */
  @media (min-width: 1100px) {
    .left .scenes {
      flex-wrap: wrap;
      overflow: visible;
      margin-bottom: 0;
    }
    .left .scenes .lbl {
      flex-basis: 100%;
    }
    .right :global(.card) {
      margin-bottom: 0;
    }
  }
  .gate {
    padding: 16px;
    display: grid;
    gap: 10px;
  }
  .gate-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .foot {
    margin-top: 18px;
    font-size: 0.84rem;
  }
  @media (max-width: 640px) {
    .gap {
      grid-template-columns: 1fr 1fr;
      padding: 18px;
    }
    .bar {
      grid-column: 1 / -1;
      grid-row: 2;
    }
  }
</style>
