<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Pause, Play } from "@lucide/svelte";
  import { onMount } from "svelte";

  let { id, name }: { id: string; name: string } = $props();
  let src = $state("");
  let error = $state<string | null>(null);
  let at = $state<number | null>(null);
  let paused = $state(false);
  let busy = false;

  async function grab() {
    if (busy || paused || document.visibilityState !== "visible") return;
    busy = true;
    try {
      const r = await fetch(`/api/cameras/${id}/snapshot`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? tr("Erreur {status}", { status: r.status }));
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      if (src) URL.revokeObjectURL(src);
      src = url;
      at = Number(r.headers.get("x-snapshot-at")) || Date.now();
      error = null;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void grab();
    const t = setInterval(grab, 2500);
    return () => {
      clearInterval(t);
      if (src) URL.revokeObjectURL(src);
    };
  });
</script>

<figure class="cam">
  {#if src}<img {src} alt={tr("Image de la caméra {name}", { name })} />{:else}<div class="ph">{error ?? tr("Connexion à la caméra…")}</div>{/if}
  <figcaption>
    <b>{name}</b>
    <span class="faint">{error ? `⚠ ${error}` : at ? new Date(at).toLocaleTimeString(locale) : ""}</span>
    <button class="btn ghost small" onclick={() => ((paused = !paused), !paused && void grab())} aria-label={paused ? tr("Reprendre") : tr("Mettre en pause")}>{#if paused}<Play />{:else}<Pause />{/if}</button>
  </figcaption>
</figure>

<style>
  .cam {
    margin: 0;
    border-radius: var(--r-l);
    overflow: hidden;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  img,
  .ph {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
    object-fit: cover;
    background: #000;
  }
  .ph {
    display: grid;
    place-items: center;
    color: var(--ink-3);
    padding: 16px;
    text-align: center;
  }
  figcaption {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
  }
  figcaption .faint {
    flex: 1;
    font-size: 0.82rem;
  }
</style>
