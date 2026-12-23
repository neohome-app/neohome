<script lang="ts">
  /**
   * Choix de la langue, avec un petit drapeau par langue : sur la page de connexion et dès la première page
   * de l'installation (vu en essai le 18/12 : un Raspberry Pi réglé en anglais ouvrait NeoHome en anglais,
   * sans rien pour changer). Les drapeaux sont dessinés ici : un Linux n'a pas toujours de police d'emojis.
   * Changer de langue recharge la page (voir setLang).
   */
  import { LANGS, lang, setLang, tr, type Lang } from "../lib/i18n";

  let { onBeforeChange }: { onBeforeChange?: () => void } = $props();

  function pick(id: Lang) {
    if (id === lang) return;
    onBeforeChange?.();
    setLang(id);
  }
</script>

<nav class="langs" aria-label={tr("Langue")}>
  {#each LANGS as l (l.id)}
    <button type="button" class:on={l.id === lang} aria-pressed={l.id === lang} lang={l.id} onclick={() => pick(l.id)}>
      <svg class="flag" viewBox="0 0 30 20" aria-hidden="true">
        {#if l.id === "fr"}
          <rect width="10" height="20" fill="#0055a4" /><rect x="10" width="10" height="20" fill="#fff" /><rect x="20" width="10" height="20" fill="#ef4135" />
        {:else if l.id === "de"}
          <rect width="30" height="6.67" fill="#000" /><rect y="6.67" width="30" height="6.67" fill="#dd0000" /><rect y="13.33" width="30" height="6.67" fill="#ffce00" />
        {:else if l.id === "es"}
          <rect width="30" height="20" fill="#aa151b" /><rect y="5" width="30" height="10" fill="#f1bf00" />
        {:else}
          <rect width="30" height="20" fill="#012169" />
          <path d="M0 0L30 20M30 0L0 20" stroke="#fff" stroke-width="4" />
          <path d="M0 0L30 20M30 0L0 20" stroke="#c8102e" stroke-width="1.6" />
          <path d="M15 0V20M0 10H30" stroke="#fff" stroke-width="6" />
          <path d="M15 0V20M0 10H30" stroke="#c8102e" stroke-width="3.4" />
        {/if}
      </svg>
      <span>{l.name}</span>
    </button>
  {/each}
</nav>

<style>
  .langs {
    display: flex;
    justify-content: center;
    flex-wrap: wrap;
    gap: 4px;
  }
  .langs button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid transparent;
    background: none;
    color: var(--ink-3);
    font: inherit;
    font-size: 0.82rem;
    padding: 4px 10px;
    border-radius: 999px;
    cursor: pointer;
  }
  .langs button:hover {
    color: var(--ink-2);
  }
  .langs button.on {
    color: var(--ink);
    background: var(--bg-2);
    border-color: var(--line, transparent);
  }
  .flag {
    width: 18px;
    height: 12px;
    border-radius: 2px;
    box-shadow: 0 0 0 1px rgb(0 0 0 / 15%);
    flex: none;
  }
</style>
