<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Check } from "@lucide/svelte";
  import { ACCENTS, AMBIANCES, THEMES, accentById, ambianceById } from "../lib/palettes";
  import { isDark, setAccent, setAmbiance, setGlass, setPalette, setTheme, theme } from "../lib/theme.svelte";
  import Segmented from "./Segmented.svelte";
  import Toggle from "./Toggle.svelte";

  /** Apparence : clair ou sombre (par écran), puis le thème et la couleur d'accentuation (suivent le compte). */
  const dark = $derived((void theme.mode, isDark()));
  const accent = $derived(accentById(theme.accent));
</script>

<!-- Bloc large : les réglages à gauche, les thèmes en une rangée à droite. Bloc étroit : tout l'un sous l'autre. -->
<div class="apw">
<div class="ap">
  <div class="set">
    <div class="row">
      <span class="lbl">{tr("Mode de couleur")}</span>
      <Segmented label={tr("Mode de couleur")} value={theme.mode} onchange={(v) => setTheme(v)} options={[{ value: "auto", label: tr("Automatique") }, { value: "light", label: tr("Clair") }, { value: "dark", label: tr("Sombre") }]} />
    </div>
    <div class="row">
      <span class="lbl">{tr("Effet verre")} <small>{tr("cartes transparentes sur une aurore, façon iPhone")}</small></span>
      <Toggle label={tr("Effet verre")} checked={theme.glass} onchange={(v) => setGlass(v)} />
    </div>
    {#if theme.glass}
      <div class="row">
        <span class="lbl">{tr("Ambiance")} <small>{ambianceById(theme.ambiance).label}</small></span>
        <div class="accents" role="group" aria-label={tr("Ambiance")}>
          {#each AMBIANCES as a (a.id)}
            <button class="swatch aura" class:on={theme.ambiance === a.id} style:background="radial-gradient(circle at 28% 28%, rgb({a.aura[0]} / 95%), transparent 62%), radial-gradient(circle at 78% 70%, rgb({a.aura[1]} / 85%), transparent 60%), radial-gradient(circle at 40% 90%, rgb({a.aura[2]} / 80%), transparent 55%), {a.dark}" style:--g={a.glow} title={a.label} aria-label={a.label} aria-pressed={theme.ambiance === a.id} onclick={() => setAmbiance(a.id)}>
              {#if theme.ambiance === a.id}<Check size={18} />{/if}
            </button>
          {/each}
        </div>
      </div>
    {/if}
    <div class="row">
      <span class="lbl">{tr("Couleur d'accentuation")} <small>{accent.label}</small></span>
      <div class="accents" role="group" aria-label={tr("Couleur d'accentuation")}>
        {#each ACCENTS as a (a.id)}
          <button class="swatch" class:on={theme.accent === a.id} style:--c={a.color} title={a.label} aria-label={a.label} aria-pressed={theme.accent === a.id} onclick={() => setAccent(a.id)}>
            {#if theme.accent === a.id}<Check size={18} />{/if}
          </button>
        {/each}
      </div>
    </div>
    <p class="help">{tr("Le vert, l'ambre et le rouge ne sont pas proposés : ils disent déjà « tout va bien », « attention » et « alerte ». Le thème et la couleur suivent ton compte sur tes autres écrans ; clair ou sombre se règle écran par écran.")}</p>
    <p class="help">{tr("Tablette au mur ? Le")} <a href="#/tablette">{tr("mode tablette")}</a> {tr("affiche l'heure, les températures et les pièces en grand, et garde l'écran allumé.")}</p>
  </div>
  <div class="themes" role="group" aria-label={tr("Thème")}>
    {#each THEMES as t (t.id)}
      {@const p = dark ? t.dark : t.light}
      <button class="theme" class:on={theme.palette === t.id} aria-pressed={theme.palette === t.id} onclick={() => setPalette(t.id)}>
        <span class="preview" style:background={p.bg} style:border-color={p.line2}>
          <span class="pcard" style:background={p.panel} style:border-color={p.line}>
            <span class="bar" style:background={p.ink} style:width="62%"></span>
            <span class="bar" style:background={p.ink3} style:width="40%"></span>
            <span class="dots"><span class="pillc" style:background={accent.color}></span><span class="dot"></span></span>
          </span>
          {#if theme.palette === t.id}<span class="tick"><Check size={14} /></span>{/if}
        </span>
        <span class="name">{t.label}</span>
      </button>
    {/each}
  </div>
</div>
</div>

<style>
  .apw {
    container-type: inline-size;
  }
  .ap {
    display: grid;
    gap: 18px;
  }
  .set {
    display: grid;
    align-content: start;
  }
  .set .help {
    margin: 0 0 8px;
  }
  @container (min-width: 900px) {
    .ap {
      grid-template-columns: minmax(300px, 1fr) minmax(0, 2.2fr);
      gap: 32px;
    }
    .themes {
      grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
      align-content: start;
      margin-bottom: 0;
    }
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 16px;
  }
  .lbl {
    font-weight: 700;
  }
  .lbl small {
    display: block;
    font-weight: 400;
    color: var(--ink-3);
  }
  .themes {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
    gap: 12px;
    margin-bottom: 20px;
  }
  .theme {
    display: grid;
    gap: 6px;
    padding: 0;
    border: 0;
    background: none;
    text-align: left;
    cursor: pointer;
    color: var(--ink-2);
  }
  .theme.on {
    color: var(--ink);
  }
  .preview {
    position: relative;
    display: block;
    padding: 10px;
    border-radius: var(--r-m);
    border: 1px solid;
    transition: box-shadow 0.15s;
  }
  .theme.on .preview {
    box-shadow:
      0 0 0 2px var(--panel),
      0 0 0 4px var(--ink);
  }
  .pcard {
    display: grid;
    gap: 5px;
    padding: 9px 10px;
    border-radius: 9px;
    border: 1px solid;
  }
  .bar {
    display: block;
    height: 4px;
    border-radius: 2px;
  }
  .dots {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 6px;
  }
  .pillc {
    width: 22px;
    height: 9px;
    border-radius: 5px;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--moss);
  }
  .tick {
    position: absolute;
    top: 6px;
    right: 6px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--ink);
    color: var(--bg);
  }
  .name {
    font-weight: 700;
    font-size: 0.92rem;
  }
  .accents {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .swatch {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: 0;
    background: var(--c);
    color: #fff;
    cursor: pointer;
    transition: transform 0.12s;
  }
  .swatch.aura {
    box-shadow: inset 0 1px 0 rgb(255 255 255 / 30%), 0 0 14px color-mix(in srgb, var(--g) 35%, transparent);
  }
  .swatch.aura.on {
    box-shadow:
      0 0 0 3px var(--panel-solid, var(--panel)),
      0 0 0 5px var(--ink),
      0 0 18px var(--g);
  }
  .swatch:hover {
    transform: scale(1.08);
  }
  .swatch.on {
    box-shadow:
      0 0 0 3px var(--panel),
      0 0 0 5px var(--ink);
  }
  .theme:focus-visible .preview,
  .swatch:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 3px;
  }
  @media (prefers-reduced-motion: reduce) {
    .swatch,
    .preview {
      transition: none;
    }
  }
</style>
