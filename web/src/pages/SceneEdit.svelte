<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ArrowDown, ArrowLeft, ArrowUp, Play, Plus, Trash, X } from "@lucide/svelte";
  import { del, post, put } from "../lib/api";
  import { ICONS, type IconName } from "../lib/icons";
  import { go } from "../lib/router.svelte";
  import { app, loadHome, toast } from "../lib/state.svelte";
  import type { SceneAction } from "../lib/types";

  let { id }: { id: string } = $props();
  const isNew = $derived(id === "nouvelle");
  const COLORS = ["#F4892F", "#E5484D", "#D6409F", "#8E4EC6", "#3A82F7", "#0EA5A4", "#30A46C", "#B97A06", "#6B7685"];
  let draft = $state({ name: "", icon: "sparkles", color: "#3A82F7", description: "", actions: [{ target: { type: "all" }, heat: { mode: "heat", setpoint: 19 } }] as SceneAction[] });
  let confirmDelete = $state(false);
  let saving = $state(false);
  let loaded = false;

  $effect(() => {
    if (loaded || !app.home) return;
    loaded = true;
    const s = app.home.scenes.find((x) => x.id === id);
    if (s) draft = { name: s.name, icon: s.icon, color: s.color, description: s.description, actions: structuredClone($state.snapshot(s.actions)) as SceneAction[] };
  });

  const rooms = $derived(app.home?.rooms ?? []);
  const floors = $derived([...new Set(rooms.map((r) => r.floor).filter((f): f is string => Boolean(f)))]);
  const heaters = $derived(app.devices.filter((d) => d.kind === "trv" || d.kind === "thermostat"));
  const plugs = $derived(app.devices.filter((d) => d.controls.power));

  // Une ligne = une cible + un réglage. On l'édite via deux listes simples.
  const targetValue = (a: SceneAction) => (a.target.type === "all" ? "all" : `${a.target.type}:${a.target.id}`);
  function setTarget(a: SceneAction, v: string) {
    if (v === "all") a.target = { type: "all" };
    else {
      const [type, ...rest] = v.split(":");
      a.target = { type: type as SceneAction["target"]["type"], id: rest.join(":") };
    }
    const isPlug = a.target.type === "device" && plugs.some((p) => p.id === a.target.id);
    if (isPlug) {
      a.heat = undefined;
      a.power ??= true;
    } else {
      a.power = undefined;
      a.heat ??= { mode: "heat", setpoint: 19 };
    }
  }
  const settingValue = (a: SceneAction) => (a.power !== undefined ? (a.power ? "on" : "off") : a.heat?.preset === "frost" ? "frost" : a.heat?.mode === "off" ? "stop" : a.heat?.mode === "eco" ? "eco" : "setpoint");
  function setSetting(a: SceneAction, v: string) {
    if (v === "on" || v === "off") a.power = v === "on";
    else if (v === "frost") a.heat = { preset: "frost" };
    else if (v === "stop") a.heat = { mode: "off" };
    else if (v === "eco") a.heat = { mode: "eco" };
    else a.heat = { mode: "heat", setpoint: a.heat?.setpoint ?? 19 };
  }
  const isPlugLine = (a: SceneAction) => a.power !== undefined;
  function move(i: number, d: number) {
    const [x] = draft.actions.splice(i, 1);
    draft.actions.splice(i + d, 0, x!);
  }

  async function save(apply = false) {
    if (!draft.name.trim()) return toast(tr("Donne un nom à la scène"), "error");
    saving = true;
    try {
      const s = isNew ? await post<{ id: string }>("/api/scenes", draft) : await put<{ id: string }>(`/api/scenes/${id}`, draft);
      if (apply) {
        const r = await post<{ applied: unknown[]; failed: unknown[] }>(`/api/scenes/${s.id}/apply`);
        toast(tr("{name} appliquée : {length} appareil(s){v}", { name: draft.name, length: r.applied.length, v: r.failed.length ? tr(", {length} en échec", { length: r.failed.length }) : "" }), r.failed.length ? "error" : "ok");
      } else toast(tr("Scène enregistrée"), "ok");
      await loadHome();
      go("/automatismes");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      saving = false;
    }
  }
  async function remove() {
    if (!confirmDelete) return (confirmDelete = true);
    await del(`/api/scenes/${id}`);
    await loadHome();
    toast(tr("Scène supprimée"), "ok");
    go("/automatismes");
  }
  const I = $derived(ICONS[draft.icon as IconName] ?? ICONS.sparkles);
</script>

<a class="back" href="#/automatismes"><ArrowLeft size={18} /> {tr("Automatismes")}</a>
<header class="head" style:--sc={draft.color}>
  <span class="si"><I size={26} /></span>
  <input class="title-input" bind:value={draft.name} placeholder={tr("Nom de la scène")} aria-label={tr("Nom de la scène")} maxlength="60" />
</header>

<section class="panel pad look">
  <div class="field"><span>{tr("Couleur")}</span><div class="swatches">{#each COLORS as c (c)}<button class="sw" style:background={c} aria-pressed={draft.color === c} aria-label={tr("Couleur {c}", { c })} onclick={() => (draft.color = c)}></button>{/each}</div></div>
  <div class="field"><span>{tr("Icône")}</span><div class="icons">{#each Object.entries(ICONS) as [k, Ic] (k)}<button class="icn" aria-pressed={draft.icon === k} aria-label={k} onclick={() => (draft.icon = k)}><Ic size={19} /></button>{/each}</div></div>
  <label class="field"><span>{tr("Description")}</span><input class="input" bind:value={draft.description} maxlength="200" placeholder={tr("ex. Pièces principales à 10 °C, étage en hors-gel")} /></label>
</section>

<section>
  <h2 class="section-head">{tr("Réglages")} <small>{tr("chaque ligne précise les précédentes")}</small></h2>
  <div class="lines">
    {#each draft.actions as a, i (i)}
      <div class="line">
        <span class="n">{i + 1}</span>
        <label class="field"><span>{tr("Pour")}</span>
          <select class="input" value={targetValue(a)} onchange={(e) => setTarget(a, e.currentTarget.value)}>
            <option value="all">{tr("Toute la maison")}</option>
            {#if floors.length}<optgroup label={tr("Étages")}>{#each floors as f (f)}<option value="floor:{f}">{f}</option>{/each}</optgroup>{/if}
            <optgroup label={tr("Pièces")}>{#each rooms as r (r.id)}<option value="room:{r.id}">{r.name}</option>{/each}</optgroup>
            <optgroup label={tr("Radiateurs")}>{#each heaters as d (d.id)}<option value="device:{d.id}">{d.name}</option>{/each}</optgroup>
            <optgroup label={tr("Prises")}>{#each plugs as d (d.id)}<option value="device:{d.id}">{d.name}</option>{/each}</optgroup>
          </select>
        </label>
        <label class="field"><span>{tr("Réglage")}</span>
          <select class="input" value={settingValue(a)} onchange={(e) => setSetting(a, e.currentTarget.value)}>
            {#if isPlugLine(a)}
              <option value="on">{tr("Allumer")}</option><option value="off">{tr("Couper")}</option>
            {:else}
              <option value="setpoint">{tr("Consigne")}</option><option value="eco">{tr("Mode éco")}</option><option value="frost">{tr("Hors-gel")}</option><option value="stop">{tr("Arrêt")}</option>
            {/if}
          </select>
        </label>
        {#if a.heat?.setpoint !== undefined}
          <label class="field sp"><span>°C</span><input class="input" type="number" min="4" max="30" step="0.5" bind:value={a.heat.setpoint} /></label>
        {/if}
        <span class="tools">
          <button class="btn ghost small" disabled={i === 0} onclick={() => move(i, -1)} aria-label={tr("Monter")}><ArrowUp /></button>
          <button class="btn ghost small" disabled={i === draft.actions.length - 1} onclick={() => move(i, 1)} aria-label={tr("Descendre")}><ArrowDown /></button>
          <button class="btn ghost small" disabled={draft.actions.length === 1} onclick={() => draft.actions.splice(i, 1)} aria-label={tr("Retirer")}><X /></button>
        </span>
      </div>
    {/each}
  </div>
  <button class="btn small add" onclick={() => draft.actions.push({ target: { type: "all" }, heat: { mode: "heat", setpoint: 19 } })}><Plus /> {tr("Ajouter un réglage")}</button>
  <p class="help">{tr("Hors-gel : 8 °C, ou le mode hors-gel des têtes qui ne descendent pas si bas (Fibaro). Les consignes sont ramenées dans les limites de chaque modèle.")}</p>
  <p class="help">{tr("« Toute la maison » laisse de côté les radiateurs des pièces qui ne suivent pas les modes de la maison (une chambre laissée en hors-gel, par exemple). Pour les régler quand même, choisis la pièce par son nom.")}</p>
</section>

<div class="bar">
  {#if !isNew}<button class="btn danger" class:confirm={confirmDelete} onclick={remove}><Trash /> {confirmDelete ? tr("Confirmer") : tr("Supprimer")}</button>{/if}
  <span class="grow"></span>
  <a class="btn" href="#/automatismes">{tr("Annuler")}</a>
  <button class="btn" disabled={saving || !app.home?.control.enabled} onclick={() => save(true)}><Play /> {tr("Enregistrer et appliquer")}</button>
  <button class="btn primary" disabled={saving} onclick={() => save(false)}>{tr("Enregistrer")}</button>
</div>

<style>
  .back {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    text-decoration: none;
    color: var(--ink-2);
    font-weight: 700;
    margin-bottom: 14px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 14px;
    margin-bottom: 16px;
  }
  .si {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 16px;
    background: var(--sc);
    color: #fff;
    flex: none;
  }
  .title-input {
    flex: 1;
    font: 700 clamp(1.5rem, 3vw, 2rem) var(--display);
    letter-spacing: -0.02em;
    border: 0;
    border-bottom: 2px dashed var(--line-2);
    background: transparent;
    color: var(--ink);
    padding: 4px 0;
    min-width: 0;
  }
  .title-input:focus {
    outline: none;
    border-bottom-color: var(--focus);
  }
  .pad {
    padding: 18px;
  }
  .look {
    display: grid;
    gap: 14px;
    margin-bottom: 22px;
  }
  .swatches,
  .icons {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .sw {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: 3px solid var(--panel);
    box-shadow: 0 0 0 1px var(--line-2);
    cursor: pointer;
  }
  .sw[aria-pressed="true"] {
    box-shadow: 0 0 0 2px var(--ink);
  }
  .icn {
    width: 40px;
    height: 40px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel);
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  .icn[aria-pressed="true"] {
    border-color: var(--ink);
    background: var(--bg-2);
  }
  .lines {
    display: grid;
    gap: 10px;
  }
  .line {
    display: flex;
    gap: 10px;
    align-items: flex-end;
    padding: 12px 14px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    flex-wrap: wrap;
  }
  .line .field {
    flex: 1;
    min-width: 160px;
  }
  .line .sp {
    flex: 0 0 96px;
    min-width: 96px;
  }
  .n {
    align-self: center;
    font: 700 0.9rem var(--display);
    color: var(--ink-3);
    width: 18px;
  }
  .tools {
    display: flex;
  }
  .add {
    margin: 12px 0 8px;
  }
  .bar {
    position: sticky;
    bottom: 0;
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 14px 0;
    background: linear-gradient(transparent, var(--bg) 30%);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    flex-wrap: wrap;
    margin-top: 16px;
  }
  .grow {
    flex: 1;
  }
  @media (max-width: 899px) {
    .bar {
      bottom: calc(64px + env(safe-area-inset-bottom));
    }
  }
</style>
