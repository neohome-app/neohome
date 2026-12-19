<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Bell, Blinds, Clock, Flame, GitBranch, House, Lightbulb, Power, Sparkles, X } from "@lucide/svelte";
  import { HOUSE_MODES, IF_DEPTH, coverIds, sourceLabel, type AutoAction, type Catalog, type CatalogSource, type HouseModeId } from "../lib/automation";
  import ActionsEditor from "./ActionsEditor.svelte";
  import AddMenu from "./AddMenu.svelte";
  import ConditionsEditor from "./ConditionsEditor.svelte";
  import { MODE_FR } from "../lib/format";
  import CoverPicker from "./CoverPicker.svelte";
  import ShutterIcon from "./ShutterIcon.svelte";
  import { app } from "../lib/state.svelte";
  import type { Device } from "../lib/types";
  import { COLORS, whitesFor } from "../lib/light";
  import type { HeatMode } from "../lib/types";

  /** `depth` : niveau dans les blocs « si » (0 : les actions du scénario). */
  let { actions = $bindable(), cat, depth = 0 }: { actions: AutoAction[]; cat: Catalog | null; depth?: number } = $props();
  const src = (deviceId: string): CatalogSource | undefined => cat?.sources.find((s) => s.deviceId === deviceId);
  const heatSources = $derived((cat?.sources ?? []).filter((s) => s.actions.setpoint || s.actions.modes));
  const powerSources = $derived((cat?.sources ?? []).filter((s) => s.actions.power));
  const lightSources = $derived((cat?.sources ?? []).filter((s) => s.actions.light));
  const coverSources = $derived((cat?.sources ?? []).filter((s) => s.actions.cover));
  type CoverAct = Extract<AutoAction, { type: "cover" }>;
  /** Le choix du menu des volets, recopié dans l'action (tous, ou la liste ; l'ancien volet unique s'y fond). */
  function pickCovers(a: CoverAct, all: boolean, ids: string[]) {
    a.all = all || undefined;
    a.deviceId = undefined;
    a.deviceIds = all ? undefined : ids;
  }
  /** Ouvrir, fermer, ou une position entre les deux (le pourcentage est toujours l'ouverture : 100 = ouvert). */
  const coverMode = (a: CoverAct) => (a.position <= 0 ? "close" : a.position >= 100 ? "open" : "position");
  function setCoverMode(a: CoverAct, v: string) {
    a.position = v === "close" ? 0 : v === "open" ? 100 : coverMode(a) === "position" ? a.position : 50;
  }
  /**
   * Les volets tels que l'action les laissera, chacun à sa forme et à sa hauteur, à la même échelle :
   * « ouvert à 20 % », c'est 20 % de la hauteur de chaque fenêtre. Tous les volets choisis, dans l'ordre
   * du menu ; une fenêtre ordinaire si aucun n'est encore coché.
   */
  function previewsOf(a: CoverAct): Array<{ device: Device; room: string }> {
    const ids = a.all ? coverSources.map((x) => x.deviceId) : coverSources.map((x) => x.deviceId).filter((id) => coverIds(a).includes(id));
    const one = (d: Partial<Device> & { id: string }, room: string) => ({ device: { name: "", room: "", kind: "cover", ...d, status: null, readings: { position: a.position }, readingsAt: {} } as Device, room });
    if (!ids.length) return [one({ id: "apercu" }, "")];
    // Sous chaque dessin, sa pièce ; deux volets dans la même pièce : leur nom (« Porte-fenêtre », « Fenêtre evier »).
    const rooms = ids.map((id) => src(id)?.room ?? "");
    return ids.map((id, i) => {
      const twin = rooms.filter((r) => r === rooms[i]).length > 1;
      const own = (src(id)?.name ?? "").replace(/^volet\s+(roulant\s+)?/i, "");
      return one(app.devices.find((x) => x.id === id) ?? { id }, twin && own ? own.charAt(0).toUpperCase() + own.slice(1) : rooms[i]!);
    });
  }
  /** Plus il y a de volets, plus ils sont dessinés petits, pour tenir sur une ou deux lignes. */
  const lookSize = (n: number) => (n <= 1 ? 128 : n <= 3 ? 96 : n <= 6 ? 72 : 60);
  const coverLabel = (pos: number) => (pos <= 0 ? tr("Volet fermé") : pos >= 100 ? tr("Volet ouvert") : tr("Ouvert à {open} % · fermé à {closed} %", { open: pos, closed: 100 - pos }));
  /** La case « Ouvert à … % » : le dessin suit pendant la saisie ; 0 ou 100 reviennent à Fermer ou Ouvrir. */
  function typePosition(a: CoverAct, raw: string, done: boolean) {
    const v = Math.round(Number(raw));
    if (raw === "" || !Number.isFinite(v)) return;
    if (v >= 1 && v <= 99) a.position = v;
    else if (done) a.position = v <= 0 ? 0 : 100;
  }

  type LightAct = Extract<AutoAction, { type: "light" }>;
  /** Ce que l'action demande : éteindre, un blanc, une couleur, ou seulement la luminosité. */
  const tint = (a: LightAct) => (a.on === false ? "off" : a.color ? `c:${a.color}` : a.kelvin ? `k:${a.kelvin}` : "keep");
  function setTint(a: LightAct, v: string) {
    a.on = v === "off" ? false : undefined;
    a.color = v.startsWith("c:") ? v.slice(2) : undefined;
    a.kelvin = v.startsWith("k:") ? Number(v.slice(2)) : undefined;
    if (v === "off") a.brightness = undefined;
    else if (a.brightness === undefined && v === "keep") a.brightness = 100;
  }

  function add(type: string) {
    if (type === "if") actions.push({ type: "if", conditions: [{ type: "mode", is: ["home"] }], match: "all", then: [], else: [] });
    else if (type === "scene") actions.push({ type: "scene", sceneId: cat?.scenes[0]?.id ?? "confort" });
    else if (type === "heat") actions.push({ type: "heat", deviceId: heatSources[0]?.deviceId ?? "", setpoint: 19, mode: "heat" });
    else if (type === "power") actions.push({ type: "power", deviceId: powerSources[0]?.deviceId ?? "", value: true });
    else if (type === "light") actions.push({ type: "light", deviceId: lightSources[0]?.deviceId ?? "", brightness: 60 });
    else if (type === "cover") actions.push({ type: "cover", all: true, position: 0 });
    else if (type === "notify") actions.push({ type: "notify", message: "" });
    else if (type === "mode") actions.push({ type: "mode", mode: "away" });
    else actions.push({ type: "wait", minutes: 10 });
  }

  /** Le menu « ＋ Ajouter un bloc » : les actions, puis le contrôle (Si / Alors / Sinon, Attendre), comme dans Jeedom. */
  const ACTION = { group: tr("Action"), tone: "var(--moss)" };
  const CONTROL = { group: tr("Contrôle"), tone: "var(--amber)" };
  const blocks = $derived([
    { id: "scene", label: tr("Lancer une scène"), icon: Sparkles, ...ACTION },
    { id: "heat", label: tr("Régler un radiateur"), icon: Flame, ...ACTION },
    { id: "power", label: tr("Allumer / couper"), icon: Power, ...ACTION },
    ...(lightSources.length ? [{ id: "light", label: tr("Régler une lumière"), icon: Lightbulb, ...ACTION }] : []),
    ...(coverSources.length ? [{ id: "cover", label: tr("Manœuvrer des volets"), icon: Blinds, ...ACTION }] : []),
    { id: "mode", label: tr("Mode de la maison"), icon: House, ...ACTION },
    { id: "notify", label: tr("M'alerter"), icon: Bell, ...ACTION },
    ...(depth < IF_DEPTH ? [{ id: "if", label: tr("Si / Alors / Sinon"), icon: GitBranch, ...CONTROL }] : []),
    { id: "wait", label: tr("Attendre"), icon: Clock, ...CONTROL, tone: "var(--glacier)" },
  ]);
</script>

{#each actions as a, i (i)}
  <div class="item" class:if-item={a.type === "if"} style:--tone={a.type === "if" ? "var(--amber)" : a.type === "wait" ? "var(--glacier)" : "var(--moss)"}>
    {#if a.type === "if"}
      <div class="if-block">
        <div class="if-part">
          <span class="k" style:--kc="var(--amber)">{tr("Si")}</span>
          <ConditionsEditor bind:conditions={a.conditions} bind:match={a.match} {cat} />
        </div>
        <div class="if-part">
          <span class="k" style:--kc="var(--moss)">{tr("Alors")}</span>
          <ActionsEditor bind:actions={a.then} {cat} depth={depth + 1} />
        </div>
        <div class="if-part">
          <span class="k" style:--kc="var(--ember)">{tr("Sinon")} <small>{tr("facultatif")}</small></span>
          <ActionsEditor bind:actions={a.else} {cat} depth={depth + 1} />
        </div>
      </div>
    {:else if a.type === "scene"}
      <label class="field grow"><span>{tr("Scène")}</span><select class="input" bind:value={a.sceneId}>{#each cat?.scenes ?? [] as s (s.id)}<option value={s.id}>{s.name}</option>{/each}</select></label>
    {:else if a.type === "heat"}
      {@const s = src(a.deviceId)}
      <div class="fields">
        <label class="field"><span>{tr("Radiateur")}</span><select class="input" bind:value={a.deviceId}>{#each heatSources as h (h.deviceId)}<option value={h.deviceId}>{sourceLabel(h)}</option>{/each}</select></label>
        <label class="field"><span>{tr("Consigne (°C)")}</span><input class="input" type="number" step="0.5" min={s?.actions.setpoint?.min ?? 5} max={s?.actions.setpoint?.max ?? 30} bind:value={a.setpoint} /></label>
        <label class="field"><span>{tr("Mode")}</span><select class="input" value={a.mode ?? ""} onchange={(e) => (a.mode = (e.currentTarget.value || undefined) as HeatMode | undefined)}><option value="">{tr("inchangé")}</option>{#each s?.actions.modes ?? [] as m (m)}<option value={m}>{MODE_FR[m]}</option>{/each}</select></label>
      </div>
    {:else if a.type === "power"}
      <div class="fields">
        <label class="field"><span>{tr("Prise")}</span><select class="input" bind:value={a.deviceId}>{#each powerSources as p (p.deviceId)}<option value={p.deviceId}>{sourceLabel(p)}</option>{/each}</select></label>
        <label class="field"><span>{tr("Action")}</span><select class="input" value={String(a.value)} onchange={(e) => (a.value = e.currentTarget.value === "true")}><option value="true">{tr("Allumer")}</option><option value="false">{tr("Couper")}</option></select></label>
      </div>
    {:else if a.type === "light"}
      {@const caps = src(a.deviceId)?.actions.light}
      <div class="fields">
        <label class="field"><span>{tr("Lumière")}</span><select class="input" bind:value={a.deviceId}>{#each lightSources as l (l.deviceId)}<option value={l.deviceId}>{sourceLabel(l)}</option>{/each}</select></label>
        <label class="field"
          ><span>{tr("Teinte")}</span>
          <select class="input" value={tint(a)} onchange={(e) => setTint(a, e.currentTarget.value)}>
            <option value="keep">{tr("Inchangée")}</option>
            <option value="off">{tr("Éteindre")}</option>
            {#if caps?.kelvin}<optgroup label={tr("Blancs")}>{#each whitesFor(caps.kelvin) as w (w.kelvin)}<option value="k:{w.kelvin}">{tr("Blanc {v}", { v: w.label.toLowerCase() })}</option>{/each}</optgroup>{/if}
            {#if caps?.color}<optgroup label={tr("Couleurs")}>{#each COLORS as c (c.hex)}<option value="c:{c.hex}">{c.label}</option>{/each}{#if a.color && !COLORS.some((c) => c.hex === a.color)}<option value="c:{a.color}">{tr("Autre ({color})", { color: a.color })}</option>{/if}</optgroup>{/if}
          </select>
        </label>
        {#if a.on !== false}
          {#if caps?.color}
            <label class="field narrow"><span>{tr("Autre couleur")}</span><input class="input color" type="color" value={a.color ?? "#ff7a00"} onchange={(e) => setTint(a, `c:${e.currentTarget.value}`)} /></label>
          {/if}
          {#if caps?.brightness !== false}
            <label class="field narrow"><span>{tr("Luminosité (%)")}</span><input class="input" type="number" min="1" max="100" step="1" placeholder={tr("inchangée")} value={a.brightness ?? ""} onchange={(e) => (a.brightness = e.currentTarget.value === "" ? undefined : Math.min(100, Math.max(1, Number(e.currentTarget.value))))} /></label>
          {/if}
        {/if}
      </div>
    {:else if a.type === "cover"}
      {@const mode = coverMode(a)}
      {@const looks = previewsOf(a)}
      <div class="cover-act">
        <div class="cover-what">
          <div class="fields">
            <label class="field"
              ><span>{tr("Action")}</span>
              <select class="input" value={mode} onchange={(e) => setCoverMode(a, e.currentTarget.value)}>
                <option value="open">{tr("Ouvrir")}</option>
                <option value="close">{tr("Fermer")}</option>
                <option value="position">{tr("Mettre à une position…")}</option>
              </select>
            </label>
            {#if mode === "position"}
              <label class="field narrow"
                ><span>{tr("Ouvert à")}</span>
                <span class="pct"><input class="input" type="number" inputmode="numeric" min="1" max="99" step="1" value={a.position} oninput={(e) => typePosition(a, e.currentTarget.value, false)} onchange={(e) => typePosition(a, e.currentTarget.value, true)} /><b>%</b></span>
                <small class="help pos-text">{tr("soit fermé à {v} %", { v: 100 - a.position })}</small>
              </label>
            {/if}
          </div>
          <div class="field">
            <span>{tr("Volets")}</span>
            <CoverPicker sources={coverSources} all={a.all === true} ids={coverIds(a)} onchange={(all, ids) => pickCovers(a, all, ids)} />
            {#if !a.all && !coverIds(a).length}<p class="help warn">{tr("Coche au moins un volet.")}</p>{/if}
          </div>
        </div>
        <div class="cover-look" role="img" aria-label={coverLabel(a.position)}>
          {#each looks as l (l.device.id)}
            <figure>
              <ShutterIcon device={l.device} size={lookSize(looks.length)} />
              {#if l.room && looks.length > 1}<figcaption style:max-width="{lookSize(looks.length) + 8}px" title={l.room}>{l.room}</figcaption>{/if}
            </figure>
          {/each}
        </div>
      </div>
    {:else if a.type === "notify"}
      <label class="field grow"><span>{tr("Message d'alerte")}</span><input class="input" bind:value={a.message} maxlength="300" placeholder={tr("ex. Il fait {value} °C dehors")} /></label>
    {:else if a.type === "mode"}
      <label class="field grow"><span>{tr("Passer la maison en")}</span><select class="input" value={a.mode} onchange={(e) => (a.mode = e.currentTarget.value as HouseModeId)}>{#each Object.entries(HOUSE_MODES) as [m, l] (m)}<option value={m}>{l}</option>{/each}</select></label>
    {:else}
      <label class="field"><span>{tr("Attendre (minutes)")}</span><input class="input" type="number" min="0.1" max="720" bind:value={a.minutes} /></label>
    {/if}
    <button class="btn ghost small rm" onclick={() => actions.splice(i, 1)} aria-label={a.type === "if" ? tr("Retirer le bloc") : tr("Retirer l'action")}><X /></button>
  </div>
{/each}
<div><AddMenu label={tr("Ajouter un bloc")} items={blocks} onpick={add} /></div>

<style>
  .field.narrow {
    max-width: 150px;
  }
  .cover-act {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    align-items: flex-start;
  }
  .cover-what {
    flex: 1 1 320px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .cover-look {
    flex: 0 1 440px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: flex-start;
    justify-content: center;
    padding-top: 4px;
  }
  .cover-look figure {
    margin: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .cover-look figcaption {
    font-size: 0.7rem;
    line-height: 1.2;
    color: var(--ink-2);
    text-align: center;
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .cover-what .fields {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .cover-what .fields > .field {
    flex: 1 1 210px;
  }
  .cover-what .fields > .field.narrow {
    flex: 0 0 140px;
  }
  .pct {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pct .input {
    font-variant-numeric: tabular-nums;
  }
  .pos-text {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
  .input.color {
    padding: 4px;
    height: 42px;
    cursor: pointer;
  }

  /* Bloc « si » : ses trois parties l'une sous l'autre, chacune avec sa couleur (Si, Alors, Sinon). */
  .item.if-item {
    align-items: flex-start;
  }
  .if-block {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 12px;
  }
  .if-part {
    display: grid;
    gap: 8px;
    padding-left: 10px;
    border-left: 2px solid color-mix(in srgb, var(--line-2) 70%, transparent);
  }
  .k {
    justify-self: start;
    font: 700 0.82rem var(--body);
    padding: 3px 10px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--kc) 16%, transparent);
    color: var(--kc);
  }
  .k small {
    font-weight: 400;
    color: var(--ink-3);
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 10px;
    flex: 1;
  }
  .item {
    display: flex;
    gap: 8px;
    align-items: flex-end;
    padding: 12px;
    border: 1px solid var(--line);
    border-left: 4px solid var(--tone);
    border-radius: var(--r-m);
    background: var(--panel-2);
  }
  .grow {
    flex: 1;
  }
  .rm {
    flex: none;
  }
</style>
