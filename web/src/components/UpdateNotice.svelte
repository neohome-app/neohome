<script lang="ts">
  import { onMount } from "svelte";
  import { Download, X } from "@lucide/svelte";
  import { get } from "../lib/api";
  import { tr } from "../lib/i18n";
  import { route } from "../lib/router.svelte";

  /**
   * « Une mise à jour est disponible » : un message à l'administrateur, où qu'il soit dans l'appli.
   * Sans lui, il faut penser à ouvrir Réglages → Système pour le savoir.
   *
   * - seulement en mode « à la main » : en automatique, NeoHome s'en occupe la nuit et le dit après ;
   * - « Plus tard » le fait taire pour cette version-là, sur cet appareil ; la suivante s'annoncera ;
   * - pas sur la page Réglages, qui le dit déjà.
   */
  type Upd = { latest: string | null; updateAvailable: boolean; canApply: boolean; mode?: "manual" | "auto"; status: { phase: string } };
  const KEY = "neohome.maj.plus-tard";
  const HOUR = 60 * 60 * 1000;

  let upd = $state<Upd | null>(null);
  let later = $state<string | null>(null);

  const short = (v: string) => v.split(".").pop() ?? v;
  const busy = $derived(upd?.status.phase === "updating" || upd?.status.phase === "checking");
  const show = $derived(Boolean(upd?.updateAvailable && upd.latest && upd.mode !== "auto" && !busy && later !== upd.latest && route.parts[0] !== "reglages"));

  async function check() {
    try {
      upd = await get<Upd>("/api/update");
    } catch {
      /* lecture seule : on réessaiera */
    }
  }

  function dismiss() {
    later = upd?.latest ?? null;
    try {
      if (later) localStorage.setItem(KEY, later);
    } catch {
      /* stockage indisponible : le message reviendra au prochain chargement, sans gravité */
    }
  }

  onMount(() => {
    try {
      later = localStorage.getItem(KEY);
    } catch {
      later = null;
    }
    void check();
    const timer = setInterval(check, HOUR);
    return () => clearInterval(timer);
  });
</script>

{#if show && upd?.latest}
  <aside class="notice popover" role="status" aria-live="polite">
    <div class="icon" aria-hidden="true"><Download size={20} /></div>
    <div class="text">
      <b>{tr("Mise à jour disponible")}</b>
      <span>{upd.canApply ? tr("NeoHome {v} est prête. L'installation prend deux à trois minutes.", { v: short(upd.latest) }) : tr("NeoHome {v} est prête. Elle s'installe depuis la machine.", { v: short(upd.latest) })}</span>
      <div class="btns">
        <a class="btn small primary" href="#/reglages?onglet=systeme">{upd.canApply ? tr("Mettre à jour") : tr("Voir comment")}</a>
        <button class="btn small" onclick={dismiss}>{tr("Plus tard")}</button>
      </div>
    </div>
    <button class="close" aria-label={tr("Fermer")} onclick={dismiss}><X size={18} /></button>
  </aside>
{/if}

<style>
  .notice {
    position: fixed;
    z-index: 90;
    top: calc(16px + env(safe-area-inset-top));
    right: 16px;
    width: min(380px, calc(100vw - 32px));
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px 14px 14px 16px;
    border-radius: 16px;
    /* Plein, pour rester lisible par-dessus la page (le thème « verre » traite .popover de la même façon). */
    background: var(--panel-solid, var(--panel));
    color: var(--ink);
    border: 1px solid color-mix(in srgb, var(--ember) 45%, transparent);
    box-shadow: var(--shadow-2);
    animation: in 0.25s ease;
  }
  .icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--ember-soft);
    color: var(--ember);
  }
  .text {
    display: grid;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }
  .text span {
    color: var(--ink-2);
    font-size: 0.92rem;
    line-height: 1.35;
  }
  .btns {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .close {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }
  .close:hover {
    background: color-mix(in srgb, currentColor 12%, transparent);
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(-8px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .notice {
      animation: none;
    }
  }
  /* Téléphone : en bas, au-dessus de la barre d'onglets, pour ne pas cacher le titre de la page. */
  @media (max-width: 640px) {
    .notice {
      top: auto;
      bottom: calc(84px + env(safe-area-inset-bottom));
      left: 12px;
      right: 12px;
      width: auto;
    }
  }
</style>
