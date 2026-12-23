<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ImagePlus, Trash } from "@lucide/svelte";
  import Toggle from "./Toggle.svelte";
  import { ApiError, del, get, put } from "../lib/api";
  import { toast } from "../lib/state.svelte";

  /** Photos de la télé : elles défilent en diaporama en fond d'écran de l'accueil de la box (à la place du ciel). */
  type Photo = { id: string; at: number; by: string | null; bytes: number; url: string };
  type Settings = { enabled: boolean; interval: number; shuffle: boolean };

  let photos = $state<Photo[]>([]);
  let settings = $state<Settings>({ enabled: true, interval: 20, shuffle: true });
  let sending = $state<{ done: number; total: number } | null>(null);
  let input: HTMLInputElement;
  const INTERVALS = [10, 20, 30, 60, 120, 300];

  async function load() {
    try {
      const r = await get<{ photos: Photo[]; settings: Settings }>("/api/photos");
      photos = r.photos;
      settings = r.settings;
    } catch {
      /* hors ligne : la liste reste vide */
    }
  }
  $effect(() => void load());

  /** En 4K (3840 px au plus sur le grand côté), JPEG de bonne qualité. */
  async function prepare(file: File): Promise<Blob> {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 3840 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * k);
    canvas.height = Math.round(bmp.height * k);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return await new Promise((ok, ko) => canvas.toBlob((b) => (b ? ok(b) : ko(new Error(tr("Image illisible")))), "image/jpeg", 0.92));
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const list = [...files];
    sending = { done: 0, total: list.length };
    let failed = 0;
    for (const f of list) {
      try {
        const body = await prepare(f);
        const res = await fetch("/api/photos", { method: "POST", headers: { "content-type": "image/jpeg" }, body, credentials: "same-origin" });
        if (!res.ok) throw new ApiError((await res.json().catch(() => null))?.error ?? tr("Erreur {status}", { status: res.status }), res.status);
      } catch (e) {
        failed++;
        toast(`${f.name} : ${(e as Error).message}`, "error", 6000);
      }
      sending = { done: sending!.done + 1, total: list.length };
    }
    sending = null;
    input.value = "";
    if (!failed) toast(list.length > 1 ? tr("{length} photos envoyées à la box", { length: list.length }) : tr("Photo envoyée à la box"), "ok");
    await load();
  }

  async function remove(p: Photo) {
    try {
      await del(`/api/photos/${p.id}`);
      photos = photos.filter((x) => x.id !== p.id);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function save(patch: Partial<Settings>) {
    try {
      settings = await put<Settings>("/api/photos/settings", { ...settings, ...patch });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  const label = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`);
</script>

<section class="panel pad">
  <h2>{tr("Photos de la télé")}</h2>
  <p class="muted">{tr("Elles défilent en fond d'écran de l'accueil de la box TV, à la place du ciel. Aussi depuis l'iPhone : Plus → Photos de la télé.")}</p>

  <div class="line">
    <div class="grow"><div class="title">{tr("Diaporama sur l'accueil de la box")}</div></div>
    <Toggle label={tr("Diaporama")} checked={settings.enabled} onchange={(v: boolean) => save({ enabled: v })} />
  </div>
  <div class="line">
    <div class="grow"><div class="title">{tr("Chaque photo")}</div></div>
    <select class="input small" value={settings.interval} onchange={(e) => save({ interval: Number(e.currentTarget.value) })}>
      {#each INTERVALS as s (s)}<option value={s}>{label(s)}</option>{/each}
    </select>
  </div>
  <div class="line">
    <div class="grow"><div class="title">{tr("Ordre au hasard")}</div></div>
    <Toggle label={tr("Ordre au hasard")} checked={settings.shuffle} onchange={(v: boolean) => save({ shuffle: v })} />
  </div>

  <input bind:this={input} type="file" accept="image/*" multiple hidden onchange={(e) => upload(e.currentTarget.files)} />
  <div class="btns">
    <button class="btn primary small" disabled={sending !== null} onclick={() => input.click()}>
      <ImagePlus size={16} /> {sending ? tr("Envoi {done}/{total}…", { done: sending.done, total: sending.total }) : tr("Ajouter des photos")}
    </button>
  </div>

  {#if photos.length}
    <div class="grid">
      {#each photos as p (p.id)}
        <figure>
          <img src={p.url} alt={p.by ? tr("Photo ajoutée par {by}", { by: p.by }) : tr("Photo")} loading="lazy" />
          <button class="rm" aria-label={tr("Retirer cette photo")} title={tr("Retirer du diaporama")} onclick={() => remove(p)}><Trash size={15} /></button>
        </figure>
      {/each}
    </div>
    <p class="help">{tr("{n} photo{v}", { n: photos.length, v: photos.length > 1 ? "s" : "" })}{tr(". Les nouvelles apparaissent sur la box d'ici quelques minutes.")}</p>
  {:else}
    <p class="note">{tr("Pas encore de photo : la box affiche le ciel du moment.")}</p>
  {/if}
</section>

<style>
  .pad {
    padding: 18px 20px;
    display: grid;
    gap: 12px;
    align-content: start;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 6px 0;
  }
  .line .grow {
    flex: 1;
    min-width: 0;
  }
  .line .title {
    font-weight: 700;
  }
  .note {
    font-size: 0.88rem;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--panel-2);
    color: var(--ink-2);
    font-weight: 600;
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
  }
  select.small {
    width: auto;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
    gap: 8px;
    margin-top: 12px;
  }
  figure {
    position: relative;
    margin: 0;
    aspect-ratio: 16 / 10;
    border-radius: var(--r-s, 10px);
    overflow: hidden;
    background: var(--panel-2, #1d2733);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .rm {
    position: absolute;
    top: 6px;
    right: 6px;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.55);
    color: #fff;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.15s;
  }
  figure:hover .rm,
  .rm:focus-visible {
    opacity: 1;
  }
  @media (hover: none) {
    .rm {
      opacity: 1;
    }
  }
</style>
