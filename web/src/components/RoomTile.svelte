<script lang="ts">
  import { tr } from "../lib/i18n";
  import { BatteryWarning, Clock, Flame, GripVertical, Lightbulb, Power, TriangleAlert } from "@lucide/svelte";
  import { post } from "../lib/api";
  import { lowBatteries } from "../lib/battery";
  import { age, ago, deg, thermal } from "../lib/format";
  import { litSummary, shortName, switchable } from "../lib/glance";
  import { glanceIcon } from "../lib/icons";
  import { roomArt } from "../lib/art";
  import Art3D from "./Art3D.svelte";
  import { app, loadHome, toast } from "../lib/state.svelte";
  import type { Glance, Room } from "../lib/types";

  /** `arranging` : on range l'accueil, la carte ne s'ouvre plus et ne commande plus rien, elle se déplace. */
  let { room, arranging = false }: { room: Room; arranging?: boolean } = $props();
  const t = $derived(room.temperature);
  // Hauteur du « mercure » : de 5 °C (vide) à 25 °C (plein).
  const level = $derived(typeof t === "number" ? Math.max(0.06, Math.min(1, (t - 5) / 20)) : 0);

  let busy = $state<string | null>(null);
  /** Ce qu'on vient de demander, le temps que l'appareil le confirme. */
  let want = $state<Record<string, boolean>>({});
  const glance = $derived((room.glance ?? []).map((g) => (g.id in want ? { ...g, on: want[g.id]! } : g)));
  /** Lumières et prises commandées d'un appui ; les autres appareils ne font que montrer leur état. */
  const toggles = $derived(glance.filter((g) => g.toggle));
  // La présence a son voyant en haut de la carte, le chauffage sa pastille : pas deux fois.
  const glyphs = $derived(glance.filter((g) => !g.toggle && g.icon !== "presence" && g.icon !== "heat"));
  const lit = $derived(glance.some((g) => switchable(g) && g.on === true));
  const headline = $derived(litSummary(glance) ?? tr("{n} appareil{v}", { n: room.devices, v: room.devices > 1 ? "s" : "" }));
  const tint = $derived(t !== null ? thermal(t) : lit ? "var(--glow)" : "var(--ink-3)");

  const devs = $derived(app.devices.filter((d) => d.room === room.id));
  // La pire batterie de la pièce, si une passe sous 20 %.
  const low = $derived(devs.flatMap((d) => lowBatteries(d).map((b) => ({ ...b, device: d.name }))).sort((a, b) => a.value - b.value)[0] ?? null);

  async function toggle(g: Glance) {
    const v = g.on !== true;
    busy = g.id;
    try {
      await post(`/api/devices/${g.id}/command`, { action: "power", value: v, confirm: true });
      want = { ...want, [g.id]: v };
      toast(`${g.name} ${v ? tr("allumée") : g.icon === "light" ? tr("éteinte") : tr("coupée")}`, "ok");
      void loadHome();
      setTimeout(() => (want = Object.fromEntries(Object.entries(want).filter(([k]) => k !== g.id))), 15000);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = null;
    }
  }
</script>

<div class="tile" class:arranging class:lit class:vacant={!room.devices} class:stale={room.stale && t !== null} style:--c={tint}>
  {#if !arranging}<a class="cover" href="#/pieces/{room.id}" aria-label={room.name}></a>{/if}
  {#if t !== null}<span class="mercury" aria-hidden="true"><span style:height="{level * 100}%"></span></span>{/if}
  <span class="top">
    <Art3D src={roomArt(room.name, room.icon)} state={room.heating ? "heat" : lit ? "on" : "off"} size={46} />
    {#if room.presence === true}
      <span class="who on" title={tr("Quelqu'un dans la pièce")}><i aria-hidden="true"></i> {tr("présence")}</span>
    {:else if room.presence === false}
      <span class="who" title={tr("Personne dans la pièce")}><i aria-hidden="true"></i></span>
    {/if}
    <span class="flags">
      {#if room.heating}<span class="pill heat" class:mini={low} title={tr("chauffe")}><Flame size={14} />{#if !low} {tr("chauffe")}{/if}</span>{/if}
      {#if low}<span class="batt-alert" title="{low.device} : {low.label.toLowerCase()} {low.value} %"><BatteryWarning size={13} /> {low.value} %</span>{/if}
      {#if room.issues.length}<span class="warn" title={room.issues.map((i) => i.name).join(", ")}><TriangleAlert size={16} /></span>{/if}
      {#if arranging}<span class="grab" aria-hidden="true"><GripVertical size={18} /></span>{/if}
    </span>
  </span>
  <span class="name">{room.name}</span>
  {#if t !== null}
    <span class="temp num">{deg(t)}</span>
    <span class="meta">
      {#if room.setpoint !== null}{tr("consigne {setpoint}", { setpoint: deg(room.setpoint) })}{/if}
      {#if room.humidity !== null}{room.setpoint !== null ? " · " : ""}{tr("{humidity} % d'humidité", { humidity: room.humidity })}{/if}
      {#if room.stale}<span class="old" title={tr("Dernier relevé {temperatureAt}", { temperatureAt: ago(room.temperatureAt) })}><Clock size={12} /> {age(room.temperatureAt)}</span>{/if}
    </span>
  {:else if !room.devices}
    <span class="headline quiet">{tr("Aucun appareil")}</span>
  {:else}
    <span class="headline" class:on={lit}>{headline}</span>
  {/if}
  {#if glyphs.length || toggles.length}
    <span class="foot">
      {#if glyphs.length}
        <span class="glyphs">
          {#each glyphs.slice(0, 6) as g (g.id)}
            {@const G = glanceIcon(g)}
            <span class="gl {g.icon}" class:on={g.on === true} class:off={g.offline} title="{g.name} : {g.text}"><G size={15} /></span>
          {/each}
          {#if glyphs.length > 6}<span class="more">+{glyphs.length - 6}</span>{/if}
        </span>
      {/if}
      {#if toggles.length}
        <span class="plugs">
          {#each toggles.slice(0, 4) as g (g.id)}
            <button class="plug {g.icon}" class:on={g.on === true} disabled={arranging || busy !== null} onclick={() => toggle(g)} title={g.on ? (g.icon === "light" ? tr("{name} : {text} — appuyer pour éteindre", { name: g.name, text: g.text }) : tr("{name} : {text} — appuyer pour couper", { name: g.name, text: g.text })) : tr("{name} : {text} — appuyer pour allumer", { name: g.name, text: g.text })} aria-pressed={g.on === true}>
              {#if g.icon === "light"}<Lightbulb size={13} />{:else}<Power size={13} />{/if}
              {shortName(g.name)}
            </button>
          {/each}
          {#if toggles.length > 4}<span class="more">+{toggles.length - 4}</span>{/if}
        </span>
      {/if}
    </span>
  {/if}
</div>

<style>
  .tile {
    /* Une lumière allumée réchauffe la carte, même sans thermomètre dans la pièce. */
    --glow: #f0a020;
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 2px;
    height: 100%;
    padding: 14px 16px 14px 26px;
    min-height: 150px;
    border-radius: var(--r-l);
    text-decoration: none;
    color: var(--ink);
    background: linear-gradient(155deg, color-mix(in srgb, var(--c) 22%, transparent), color-mix(in srgb, var(--c) 6%, transparent) 70%), var(--panel);
    border: 1px solid color-mix(in srgb, var(--c) 30%, var(--line));
    overflow: hidden;
    transition: transform 0.15s, box-shadow 0.15s, background 0.4s, border-color 0.4s;
  }
  .tile:not(:has(.mercury)) {
    padding-left: 16px;
  }
  .tile:hover {
    transform: translateY(-2px);
    box-shadow: var(--shadow-2);
  }
  .tile.stale {
    filter: saturate(0.4);
  }
  .tile.lit {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--glow) 25%, transparent), 0 6px 22px -10px color-mix(in srgb, var(--glow) 60%, transparent);
  }
  .mercury {
    position: absolute;
    left: 10px;
    top: 14px;
    bottom: 14px;
    width: 6px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    display: flex;
    align-items: flex-end;
  }
  .mercury span {
    width: 100%;
    border-radius: 6px;
    background: var(--c);
    transition: height 0.6s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 46px;
    margin-bottom: 4px;
  }
  .flags {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }
  /* Présence : un voyant vert qui respire quand il y a quelqu'un, gris sinon. */
  .who {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    font-weight: 700;
    color: var(--ink-3);
  }
  .who i {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--ink-3);
    opacity: 0.5;
  }
  .who.on {
    color: var(--moss);
  }
  .who.on i {
    background: var(--moss);
    opacity: 1;
    animation: breathe 2s ease-out infinite;
  }
  @keyframes breathe {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--moss) 60%, transparent);
    }
    100% {
      box-shadow: 0 0 0 9px transparent;
    }
  }
  .pill.mini {
    padding-inline: 6px;
  }
  .warn {
    color: var(--amber);
    display: grid;
  }
  .grab {
    display: grid;
    color: var(--ink-2);
  }
  /* Le nom et l'état en haut, les boutons en bas : sur une même ligne, les cartes se lisent d'un trait. */
  /* Comme les tuiles de l'appli Maison : l'objet en haut, le nom et la température posés en bas.
     Toutes les cartes d'une ligne ont la même hauteur, sans vide au milieu ni en bas. */
  .name {
    font-weight: 700;
    margin-top: auto;
    padding-top: 10px;
  }
  .foot {
    display: grid;
    margin-top: 10px;
  }
  .temp {
    font-size: 2.3rem;
    font-weight: 700;
    line-height: 1;
  }
  .headline {
    font-size: 1.02rem;
    font-weight: 600;
    line-height: 1.25;
    color: var(--ink-2);
    min-height: 2.3rem;
  }
  .headline.on {
    color: var(--ink);
  }
  .headline.quiet {
    color: var(--ink-3);
    font-weight: 500;
  }
  .meta {
    font-size: 0.84rem;
    color: var(--ink-2);
    min-height: 1.2em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .old {
    vertical-align: 1px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--amber-soft);
    color: var(--amber);
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .cover {
    position: absolute;
    inset: 0;
    z-index: 0;
    border-radius: inherit;
  }
  /* Les autres appareils de la pièce, en petites icônes qui vivent : caméra, volet, porte… */
  .glyphs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    margin-top: 8px;
  }
  .gl {
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 9px;
    background: color-mix(in srgb, var(--ink-3) 14%, var(--panel));
    color: var(--ink-2);
    transition: background 0.3s, color 0.3s;
  }
  .gl.on {
    background: color-mix(in srgb, var(--moss) 22%, var(--panel));
    color: var(--moss);
  }
  .gl.light.on {
    background: var(--glow);
    color: #2a1a00;
    box-shadow: 0 0 10px color-mix(in srgb, var(--glow) 70%, transparent);
  }
  /* La chaudière qui brûle : la flamme, dans sa couleur. */
  .gl.boiler.on {
    color: var(--ember);
    background: var(--ember-soft);
    border-color: color-mix(in srgb, var(--ember) 45%, transparent);
  }
  .gl.camera.on {
    background: color-mix(in srgb, var(--glacier) 22%, var(--panel));
    color: var(--glacier);
  }
  .gl.camera.on::after {
    content: "";
    position: absolute;
    top: 3px;
    right: 3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--alert);
    animation: blink 1.6s ease-in-out infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0.25;
    }
  }
  .gl.door.on,
  .gl.cover.on {
    background: var(--amber-soft);
    color: var(--amber);
  }
  .gl.leak.on {
    background: var(--alert);
    color: #fff;
  }
  .gl.off {
    background: var(--alert-soft);
    color: var(--alert);
  }
  .more {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
  }
  .plugs {
    position: relative;
    z-index: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
  }
  .plug {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 5px 11px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink-2);
    font: inherit;
    font-size: 0.8rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s, box-shadow 0.3s;
  }
  .plug :global(svg) {
    flex: none;
  }
  .plug.on {
    background: color-mix(in srgb, var(--moss) 20%, var(--panel));
    border-color: color-mix(in srgb, var(--moss) 55%, var(--line));
    color: var(--ink);
  }
  .plug.light.on {
    background: var(--glow);
    border-color: var(--glow);
    color: #2a1a00;
    box-shadow: 0 0 12px -2px color-mix(in srgb, var(--glow) 80%, transparent);
  }
  .plug:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .tile.arranging .plug:disabled {
    opacity: 1;
  }

  /* Rangement de l'accueil : la carte se saisit, elle ne s'ouvre plus. */
  .tile.arranging {
    cursor: grab;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    border-style: dashed;
    border-color: var(--line-2);
  }
  .tile.arranging :global(*) {
    pointer-events: none;
  }
  .tile.arranging:hover {
    transform: none;
  }
  .tile.vacant {
    opacity: 0.55;
    background: var(--panel);
  }
  @media (prefers-reduced-motion: reduce) {
    .who.on i,
    .gl.camera.on::after {
      animation: none;
    }
  }
</style>
