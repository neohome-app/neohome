<script lang="ts">
  /**
   * Barre d'avancement par étapes (« Étape 2 sur 4 : … »), pour les opérations longues : sauvegarde,
   * mise à jour. Elle avance d'étape en étape, pas en continu : c'est ce que le serveur sait dire.
   */
  let { pct, label, name }: { pct: number; label: string; name: string } = $props();
</script>

<div class="progress" role="progressbar" aria-label={name} aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct}>
  <div class="track"><span style:width="{pct}%"></span></div>
  <small>{label}</small>
</div>

<style>
  .progress {
    display: grid;
    gap: 6px;
    margin-top: 10px;
  }
  .track {
    height: 8px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--ink) 12%, transparent);
    overflow: hidden;
  }
  .track span {
    display: block;
    height: 100%;
    border-radius: 999px;
    background: var(--ember, #ff6b2c);
    transition: width 0.5s ease;
  }
  small {
    color: var(--ink-3);
  }
  @media (prefers-reduced-motion: reduce) {
    .track span {
      transition: none;
    }
  }
</style>
