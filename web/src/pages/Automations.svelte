<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Pencil, Play, Plus } from "@lucide/svelte";
  import AutoFlow from "../components/AutoFlow.svelte";
  import Templates from "../components/Templates.svelte";
  import Toggle from "../components/Toggle.svelte";
  import { get, post } from "../lib/api";
  import type { Automation, Catalog, HouseModeId, Live, Run } from "../lib/automation";
  import { ago, dateTime } from "../lib/format";
  import { ICONS, type IconName } from "../lib/icons";
  import { app, loadHome, toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  let autos = $state<Automation[]>([]);
  let runs = $state<Run[]>([]);
  let cat = $state<Catalog | null>(null);

  // Valeurs du moment, pour montrer où en est chaque scénario (températures, prise, mode de la maison).
  let devices = $state<Device[]>([]);
  let houseMode = $state<HouseModeId | null>(null);
  const live = $derived<Live>({
    values: { ...Object.fromEntries(devices.map((d) => [d.id, d.readings])), ...(app.home?.outside ? { outside: { temperature: app.home.outside.temperature } } : {}) },
    mode: houseMode,
  });

  async function loadLive() {
    const [d, h] = await Promise.all([get<Device[]>("/api/devices").catch(() => null), get<{ mode?: { mode?: HouseModeId } }>("/api/heating").catch(() => null)]);
    if (d) devices = d;
    houseMode = h?.mode?.mode ?? null;
  }
  async function load() {
    [autos, runs, cat] = await Promise.all([get<Automation[]>("/api/automations"), get<Run[]>("/api/automations/runs"), get<Catalog>("/api/automations/catalog")]);
  }
  $effect(() => {
    void load();
    void loadLive();
    const timer = setInterval(() => void loadLive(), 60_000);
    return () => clearInterval(timer);
  });

  async function setEnabled(a: Automation, enabled: boolean) {
    try {
      await post(`/api/automations/${a.id}/enabled`, { enabled });
      a.enabled = enabled;
      toast(enabled ? tr("« {name} » activé", { name: a.name }) : tr("« {name} » en pause", { name: a.name }), "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  async function run(a: Automation) {
    try {
      const r = await post<{ status: string; run?: Run }>(`/api/automations/${a.id}/run`);
      toast(`${a.name} : ${r.run?.detail ?? r.status}`, r.status === "ok" ? "ok" : "error", 7000);
      await Promise.all([load(), loadHome()]);
      setTimeout(() => void loadLive(), 4000); // le temps que la prise ou le radiateur réponde
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  const STATUS: Record<string, [string, string]> = { ok: ["ok", tr("Exécuté")], partial: ["warn", tr("En partie")], error: ["bad", tr("Échec")], skipped: ["", tr("Ignoré")] };
</script>

<header class="head">
  <h1>{tr("Automatismes")}</h1>
</header>

<section>
  <div class="section-head"><h2>{tr("Scènes")} <small>{tr("un clic, toute la maison réglée")}</small></h2><a class="btn small" href="#/scenes/nouvelle"><Plus /> {tr("Nouvelle scène")}</a></div>
  <div class="scenes">
    {#each app.home?.scenes ?? [] as s (s.id)}
      {@const I = ICONS[s.icon as IconName] ?? ICONS.sparkles}
      <a class="scene" href="#/scenes/{s.id}" style:--sc={s.color}>
        <span class="si"><I size={22} /></span>
        <b>{s.name}</b>
        <span class="muted">{s.description || tr("{length} réglage{v}", { length: s.actions.length, v: s.actions.length > 1 ? "s" : "" })}</span>
        <span class="edit"><Pencil size={16} /></span>
      </a>
    {/each}
  </div>
</section>

<section>
  <div class="section-head"><h2>{tr("Modèles")} <small>{tr("prêts à l'emploi, modifiables ensuite")}</small></h2></div>
  <Templates {cat} onadded={() => void load()} />
</section>

<section>
  <div class="section-head"><h2>{tr("Scénarios")} <small>{tr("la maison réagit toute seule")}</small></h2><a class="btn primary small" href="#/automatismes/nouveau"><Plus /> {tr("Nouveau scénario")}</a></div>
  <div class="autos">
    {#each autos as a (a.id)}
      {@const [cls, label] = a.lastStatus ? (STATUS[a.lastStatus] ?? ["", a.lastStatus]) : ["", ""]}
      <article class="auto panel" class:off={!a.enabled}>
        <div class="top">
          <h3 title={a.description || undefined}>{a.name}</h3>
          <span class="meta">
            <span class="last faint">
              {#if a.lastRunAt}{ago(a.lastRunAt)}{#if cls && cls !== "ok"} <span class="pill {cls}">{label}</span>{/if}{:else}{tr("jamais déclenché")}{/if}
            </span>
            <span class="btns">
              <button class="btn ghost small" onclick={() => run(a)} title={tr("Exécuter les actions maintenant, sans attendre le déclencheur")}><Play /> {tr("Tester")}</button>
              <a class="btn ghost small" href="#/automatismes/{a.id}"><Pencil /> {tr("Modifier")}</a>
            </span>
          </span>
          <Toggle label={tr("Activer {name}", { name: a.name })} checked={a.enabled} onchange={(v) => setEnabled(a, v)} />
        </div>
        <AutoFlow {a} {cat} live={a.enabled ? live : null} />
      </article>
    {/each}
  </div>
</section>

{#if runs.length}
  <section>
    <h2 class="section-head">{tr("Journal")}</h2>
    <div class="list">
      {#each runs.slice(0, 15) as r (r.id)}
        {@const [cls, label] = STATUS[r.status] ?? ["", r.status]}
        <div class="row">
          <div class="grow">
            <div class="title">{autos.find((a) => a.id === r.automationId)?.name ?? r.automationId}</div>
            <div class="sub">{r.trigger}{r.detail ? ` — ${r.detail}` : ""}</div>
          </div>
          <span class="pill {cls}">{label}</span>
          <span class="faint when-t">{dateTime(r.at)}</span>
        </div>
      {/each}
    </div>
  </section>
{/if}

<style>
  .head {
    margin-bottom: 18px;
  }
  section {
    margin-bottom: 28px;
  }
  .scenes {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: 12px;
  }
  .scene {
    position: relative;
    display: grid;
    gap: 4px;
    padding: 16px;
    border-radius: var(--r-l);
    text-decoration: none;
    background: linear-gradient(160deg, color-mix(in srgb, var(--sc) 20%, var(--panel)), var(--panel) 75%);
    border: 1px solid color-mix(in srgb, var(--sc) 35%, var(--line));
  }
  .scene .si {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 13px;
    background: var(--sc);
    color: #fff;
    margin-bottom: 8px;
  }
  .scene .muted {
    font-size: 0.88rem;
  }
  .edit {
    position: absolute;
    top: 14px;
    right: 14px;
    color: var(--ink-3);
  }
  .autos {
    display: grid;
    gap: 12px;
  }
  .auto {
    padding: 14px 16px 16px;
    display: grid;
    gap: 12px;
  }
  .auto.off {
    background: var(--panel-2);
  }
  .auto.off :global(.flow) {
    opacity: 0.55;
    filter: grayscale(0.6);
  }
  .top {
    display: flex;
    gap: 6px 12px;
    align-items: center;
    flex-wrap: wrap;
  }
  .top h3 {
    flex: 1 1 0;
    min-width: 0;
    margin: 0;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .last {
    font-size: 0.84rem;
    white-space: nowrap;
  }
  .btns {
    display: flex;
    gap: 2px;
  }
  .when-t {
    font-size: 0.82rem;
    white-space: nowrap;
  }
  @media (max-width: 640px) {
    /* Téléphone : titre et interrupteur en haut, « dernière fois » et boutons dessous. */
    .meta {
      order: 3;
      flex-basis: 100%;
      justify-content: space-between;
    }
    .when-t {
      display: none;
    }
  }
</style>
