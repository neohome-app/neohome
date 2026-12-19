<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Eye, EyeOff, Hand, Maximize, Square, Video } from "@lucide/svelte";
  import { onMount } from "svelte";
  import Toggle from "./Toggle.svelte";
  import { del, get, post } from "../lib/api";
  import { canPlayLive, playLive, type LiveVideoError } from "../lib/liveVideo";
  import { isAdmin, toast } from "../lib/state.svelte";

  /**
   * Caméra pilotée en local (Tuya, LSC Smart Connect) : rotation et réglages, comme dans l'appli
   * Smart Life. `compact` (dans une pièce) ne garde que la rotation et « Masquer la caméra ».
   */
  let { id, name, compact = false }: { id: string; name: string; compact?: boolean } = $props();

  type Setting = { key: string; label: string; group: string; type: "switch" | "select" | "number"; options?: Record<string, string>; min?: number; max?: number; help?: string; value: boolean | string | number };
  type Stream = { configured: boolean; user: string | null; codec: string | null; running: boolean; error: string | null; video?: Array<{ quality: "hd" | "sd"; codec: string | null }>; sources?: Array<{ path: string; codec: string | null; width: number | null; height: number | null; fps: number | null }>; paths?: { sd: string | null; hd: string | null } };
  type Cam = { online: boolean | null; error: string | null; ptz: boolean; settings: Setting[]; info: Array<{ key: string; label: string; value: string }>; groups: Record<string, string>; stream: Stream | null; drag?: { scale: number } };
  type Direction = "up" | "down" | "left" | "right";

  let cam = $state<Cam | null>(null);
  let error = $state<string | null>(null);
  let saving = $state<string | null>(null);
  let moving = $state<Direction | null>(null);

  const offline = $derived(cam?.online === false);
  const grouped = $derived(
    cam ? Object.entries(cam.groups).map(([g, label]) => ({ g, label, items: cam!.settings.filter((s) => s.group === g) })).filter((x) => x.items.length) : [],
  );
  const privacy = $derived(cam?.settings.find((s) => s.key === "private"));

  /* ---- Image en direct : la vidéo de la caméra telle quelle ; à défaut, deux images par seconde ---- */
  const onvif = $derived(cam?.settings.find((s) => s.key === "onvif"));
  const live = $derived(Boolean(cam?.stream?.configured));
  const admin = $derived(isAdmin());
  let src = $state("");
  let frameError = $state<string | null>(null);
  let form = $state({ user: "admin", password: "" });
  let editing = $state(false);
  let linking = $state(false);
  let grabbing = false;
  const isPrivate = $derived(privacy?.value === true);
  // Vidéo : la meilleure définition que ce navigateur sait lire ; sinon, des images fixes rafraîchies.
  let failed = $state<string[]>([]);
  const quality = $derived(live ? ((cam?.stream?.video ?? []).find((v) => !failed.includes(v.quality) && canPlayLive(v.codec))?.quality ?? null) : null);
  let videoEl = $state<HTMLVideoElement>();
  let videoOn = $state(false);
  let visible = $state(document.visibilityState === "visible");

  $effect(() => {
    const q = quality;
    const el = videoEl;
    if (!q || !el || !visible || isPrivate) return;
    const ctl = new AbortController();
    let tries = 0;
    void (async () => {
      while (!ctl.signal.aborted) {
        try {
          await playLive(el, `/api/devices/${id}/camera/video?q=${q}`, ctl.signal, () => ((videoOn = true), (frameError = null), (tries = 0)));
        } catch (e) {
          if (ctl.signal.aborted) return;
          videoOn = false;
          // Format illisible ici, ou trois échecs de suite : on passe à la définition suivante, puis aux images.
          if ((e as LiveVideoError).unsupported || ++tries >= 3) return void (failed = [...failed, q]);
          frameError = (e as Error).message;
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
    })();
    return () => {
      ctl.abort();
      videoOn = false;
    };
  });
  function fullscreen() {
    const el = videoEl as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | undefined;
    if (el?.requestFullscreen) void el.requestFullscreen().catch(() => {});
    else el?.webkitEnterFullscreen?.();
  }

  async function grab() {
    if (grabbing || !live || quality || document.visibilityState !== "visible" || isPrivate) return;
    grabbing = true;
    try {
      const r = await fetch(`/api/devices/${id}/camera/frame`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? tr("Erreur {status}", { status: r.status }));
      const url = URL.createObjectURL(await r.blob());
      if (src) URL.revokeObjectURL(src);
      src = url;
      frameError = null;
    } catch (e) {
      frameError = (e as Error).message;
    } finally {
      grabbing = false;
    }
  }
  async function link() {
    linking = true;
    try {
      cam = await post<Cam>(`/api/devices/${id}/camera/stream`, form);
      form.password = "";
      editing = false;
      frameError = null;
      toast(tr("Flux trouvé : l'image arrive 👍"), "ok");
      void grab();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      linking = false;
    }
  }
  async function unlink() {
    cam = await del<Cam>(`/api/devices/${id}/camera/stream`);
    if (src) URL.revokeObjectURL(src);
    src = "";
  }

  async function load() {
    if (document.visibilityState !== "visible" || saving) return;
    try {
      cam = await get<Cam>(`/api/devices/${id}/camera`);
      error = null;
    } catch (e) {
      error = (e as Error).message;
    }
  }
  onMount(() => {
    void load();
    const t = setInterval(load, 6000);
    const f = setInterval(grab, 600);
    const seen = () => (visible = document.visibilityState === "visible");
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      clearInterval(f);
      document.removeEventListener("visibilitychange", seen);
      if (src) URL.revokeObjectURL(src);
      clearTimeout(holdTimer);
      clearTimeout(stepTimer);
      clearTimeout(turnTimer);
      if (moving) void post(`/api/devices/${id}/camera/move`, { direction: "stop" }).catch(() => {});
    };
  });

  async function set(s: Setting, value: boolean | string | number) {
    if (saving) return;
    saving = s.key;
    try {
      cam = await post<Cam>(`/api/devices/${id}/camera/settings`, { key: s.key, value });
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      saving = null;
    }
  }

  /* ---- Rotation : un appui bref fait un petit pas, un appui gardé fait tourner jusqu'au relâchement ---- */
  /** Durée d'un pas : la caméra tourne ce temps-là, puis c'est le serveur qui l'arrête. */
  const STEP_MS = 500;
  /** Au-delà, l'appui est « gardé » : rotation continue. */
  const HOLD_MS = 350;
  // Chaque ordre part tout de suite, avec un numéro croissant : l'arrêt n'attend pas la réponse du départ,
  // et le serveur écarte un ordre qui arriverait après un plus récent.
  let seq = Date.now();
  const order = (direction: Direction | "stop", ms?: number) => post(`/api/devices/${id}/camera/move`, { direction, seq: ++seq, ...(ms ? { ms } : {}) }).catch((e) => toast((e as Error).message, "error", 5000));
  /** Flèche sous le doigt, pas en cours (elle reste allumée le temps du pas), rotation continue. */
  let pressed: Direction | null = null;
  let stepping = $state<Direction | null>(null);
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let stepTimer: ReturnType<typeof setTimeout> | undefined;
  function press(d: Direction) {
    if (pressed || offline || isPrivate) return;
    pressed = d;
    // Le pas part à l'instant où l'on touche : la caméra réagit tout de suite, la flèche s'allume.
    stepping = d;
    void order(d, STEP_MS);
    try {
      navigator.vibrate?.(8);
    } catch {
      /* pas de vibreur */
    }
    clearTimeout(stepTimer);
    stepTimer = setTimeout(() => (stepping = null), STEP_MS + 150);
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      if (pressed !== d) return;
      // Toujours appuyé : la rotation continue prend le relais du pas.
      moving = d;
      void order(d);
    }, HOLD_MS);
  }
  /** On lâche cette flèche-là (une autre qui perd le focus ne doit pas arrêter celle qu'on tient). */
  function release(d: Direction) {
    if (pressed !== d) return;
    clearTimeout(holdTimer);
    pressed = null;
    if (!moving) return;
    moving = null;
    stepping = null;
    void order("stop");
  }
  function halt() {
    clearTimeout(holdTimer);
    pressed = null;
    moving = null;
    stepping = null;
    void order("stop");
  }
  const WAY: Record<Direction, string> = { up: tr("vers le haut"), down: tr("vers le bas"), left: tr("vers la gauche"), right: tr("vers la droite") };

  /* ---- Glisser l'image pour tourner la caméra, comme dans Smart Life ---- */
  // La caméra tourne PENDANT le geste : au fil du glissement, l'écran envoie la distance parcourue depuis son
  // début, et le serveur fait tourner la caméra d'autant (il la lance dès le début, la prolonge, puis l'arrête).
  // L'image n'est pas décalée à la main : c'est la vraie image de la caméra qu'on voit glisser.
  const canDrag = $derived(Boolean(cam?.ptz) && live && !isPrivate && !offline && (videoOn || Boolean(src)));
  /** Les flèches ne restent que s'il n'y a pas d'image sur laquelle glisser. */
  const showPad = $derived(Boolean(cam?.ptz) && !live);
  let viewEl = $state<HTMLElement>();
  let dragging = $state(false);
  let turning = $state(false);
  let held: { x: number; y: number; id: number; gesture: number; moved: boolean; dead: boolean } | null = null;
  let gestureNo = Date.now();
  let turnTimer: ReturnType<typeof setTimeout> | undefined;
  /** `pan`, `tilt` : en largeurs et hauteurs d'image ; positif = la caméra tourne à droite, monte. */
  async function nudge(pan: number, tilt: number) {
    try {
      return await post<{ panMs: number; tiltMs: number }>(`/api/devices/${id}/camera/nudge`, { pan, tilt, seq: ++seq });
    } catch (e) {
      toast((e as Error).message, "error", 5000);
      return { panMs: 0, tiltMs: 0 };
    }
  }
  /** « La caméra tourne… » reste affiché le temps de rotation qu'il reste, plus le délai de l'image. */
  function showTurning(leftMs: number) {
    turning = dragging || leftMs > 120;
    clearTimeout(turnTimer);
    turnTimer = setTimeout(() => (turning = dragging), leftMs + 350);
  }
  // Une seule demande en route à la fois : la suivante part dès que la réponse revient, avec la dernière
  // position du doigt. Le rythme suit ainsi tout seul la rapidité du réseau.
  let want: { gesture: number; pan: number; tilt: number; hold?: boolean } | null = null;
  let flying = false;
  async function pump() {
    if (flying) return;
    flying = true;
    try {
      while (want) {
        const w = want;
        want = null;
        try {
          showTurning((await post<{ leftMs: number }>(`/api/devices/${id}/camera/glide`, { ...w, seq: ++seq })).leftMs);
        } catch (e) {
          // Une seule alerte par geste : la suite du même geste ne réessaie pas.
          if (held?.gesture === w.gesture) held.dead = true;
          want = null;
          showTurning(0);
          toast((e as Error).message, "error", 5000);
        }
      }
    } finally {
      flying = false;
    }
  }
  function dragStart(e: PointerEvent) {
    if (!canDrag || e.button !== 0 || (e.target as Element).closest("button, a")) return;
    held = { x: e.clientX, y: e.clientY, id: e.pointerId, gesture: ++gestureNo, moved: false, dead: false };
    viewEl?.setPointerCapture(e.pointerId);
  }
  /** La cible du geste, d'après la position du doigt : glisser d'une largeur d'image = tourner d'une largeur d'image. */
  function aimAt(e: PointerEvent, hold = false) {
    if (!held || held.dead || !viewEl) return;
    const box = viewEl.getBoundingClientRect();
    const lim = (v: number) => Math.max(-1, Math.min(1, v));
    // L'image glisse à droite : ce qu'on voit part à droite, donc la caméra tourne à gauche. Vers le bas : elle monte.
    want = { gesture: held.gesture, pan: lim(-(e.clientX - held.x) / box.width), tilt: lim((e.clientY - held.y) / box.height), ...(hold ? { hold } : {}) };
    void pump();
  }
  function dragMove(e: PointerEvent) {
    if (!held || e.pointerId !== held.id) return;
    // Un clic qui tremble n'est pas un glissement.
    if (!held.moved && Math.hypot(e.clientX - held.x, e.clientY - held.y) < 8) return;
    held.moved = true;
    dragging = true;
    aimAt(e);
  }
  function dragEnd(e: PointerEvent, commit: boolean) {
    if (!held || e.pointerId !== held.id) return;
    // Lâcher : la caméra finit la distance demandée. Geste interrompu (appel, autre fenêtre) : elle s'arrête où elle est.
    if (held.moved) aimAt(e, !commit);
    held = null;
    dragging = false;
  }
  /** Au clavier : les flèches tournent la caméra d'un sixième d'image. */
  async function dragKey(e: KeyboardEvent) {
    if (!canDrag) return;
    const step: Record<string, [number, number]> = { ArrowLeft: [-1 / 6, 0], ArrowRight: [1 / 6, 0], ArrowUp: [0, 1 / 6], ArrowDown: [0, -1 / 6] };
    const m = step[e.key];
    if (!m) return;
    e.preventDefault();
    const r = await nudge(m[0], m[1]);
    turning = r.panMs + r.tiltMs > 0;
    clearTimeout(turnTimer);
    turnTimer = setTimeout(() => (turning = false), r.panMs + r.tiltMs + 350);
  }
  async function setDragScale(scale: number) {
    try {
      cam = await post<Cam>(`/api/devices/${id}/camera/drag`, { scale });
    } catch (e) {
      toast((e as Error).message, "error", 5000);
    }
  }

  const PAD: Array<{ d: Direction; label: string; Icon: typeof ChevronUp }> = [
    { d: "up", label: tr("Monter"), Icon: ChevronUp },
    { d: "left", label: tr("Tourner à gauche"), Icon: ChevronLeft },
    { d: "right", label: tr("Tourner à droite"), Icon: ChevronRight },
    { d: "down", label: tr("Descendre"), Icon: ChevronDown },
  ];
</script>

<div class="tcam" class:compact>
  {#if !cam}
    <p class="muted">{error ?? tr("Connexion à la caméra…")}</p>
  {:else}
    {#if compact}
      <div class="head">
        <span class="kchip" class:masked={isPrivate}>{#if isPrivate}<EyeOff size={17} />{:else}<Video size={17} />{/if}</span>
        <a class="grow" href="#/appareils/{id}"><b>{name}</b></a>
        {#if offline}<span class="pill bad">{tr("Ne répond pas")}</span>{:else if isPrivate}<span class="pill warn">{tr("Masquée")}</span>{:else if live}<span class="pill live"><i aria-hidden="true"></i> {tr("En direct")}</span>{/if}
      </div>
    {/if}
    {#if offline && !compact}<p class="pill bad">{tr("La caméra ne répond pas")}{cam.error ? ` (${cam.error})` : ""}</p>{/if}

    {#if live}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <figure
        class="view"
        class:drag={canDrag}
        class:pulling={dragging}
        bind:this={viewEl}
        tabindex={canDrag ? 0 : undefined}
        aria-label={canDrag ? tr("Caméra {name} : fais glisser l'image pour la tourner, ou utilise les flèches du clavier", { name }) : undefined}
        onpointerdown={dragStart}
        onpointermove={dragMove}
        onpointerup={(e) => dragEnd(e, true)}
        onpointercancel={(e) => dragEnd(e, false)}
        onkeydown={dragKey}
      >
        {#if isPrivate}
          <div class="ph masked">
            <EyeOff size={30} />
            <b>{tr("Caméra masquée")}</b>
            <span>{tr("Elle ne filme plus et n'enregistre plus.")}</span>
            {#if privacy}<button class="btn small show" disabled={offline || saving !== null} onclick={() => set(privacy, false)}><Eye /> {tr("Réafficher")}</button>{/if}
          </div>
        {:else if quality}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video bind:this={videoEl} muted autoplay playsinline aria-label={tr("Vidéo en direct de la caméra {name}", { name })}></video>
          {#if !videoOn}<div class="ph over"><span>{frameError ?? tr("Connexion à la caméra…")}</span></div>{/if}
          {#if videoOn}<span class="badge">{quality === "hd" ? "HD" : "SD"}</span>{/if}
          {#if videoOn}<button class="full" aria-label={tr("Plein écran")} onclick={fullscreen}><Maximize size={18} /></button>{/if}
          {#if turning}<span class="turn" aria-live="polite">{tr("La caméra tourne…")}</span>{/if}
        {:else if src}
          <img {src} alt={tr("Image en direct de la caméra {name}", { name })} draggable="false" />
          {#if turning}<span class="turn" aria-live="polite">{tr("La caméra tourne…")}</span>{/if}
          {#if frameError}<figcaption>⚠ {frameError}</figcaption>{/if}
        {:else}
          <div class="ph"><span>{frameError ?? tr("Connexion à la caméra…")}</span></div>
        {/if}
      </figure>
    {/if}
    {#if !compact && admin && (editing || (!live && onvif))}
      {#if onvif?.value === true}
        <form class="link" onsubmit={(e) => (e.preventDefault(), void link())}>
          <b>{tr("Afficher l'image en direct")}</b>
          <p class="help">{tr("Donne le mot de passe du flux vidéo local, celui choisi dans l'appli Smart Life (réglage ONVIF de la caméra). Il reste sur ce serveur.")}</p>
          <div class="fields">
            <label class="field"><span>{tr("Identifiant")}</span><input class="input" bind:value={form.user} autocomplete="off" maxlength="60" /></label>
            <label class="field"><span>{tr("Mot de passe du flux")}</span><input class="input" type="password" bind:value={form.password} autocomplete="new-password" maxlength="120" required /></label>
          </div>
          <div class="actions">
            <button class="btn primary" type="submit" disabled={linking}>{linking ? tr("Recherche du flux…") : tr("Afficher l'image")}</button>
            {#if editing}<button class="btn" type="button" onclick={() => (editing = false)}>{tr("Annuler")}</button>{/if}
          </div>
        </form>
      {:else}
        <p class="help note">{tr("Pour voir l'image ici : active « Flux vidéo local (ONVIF) » plus bas, choisis son mot de passe dans l'appli Smart Life, puis reviens sur cette page.")}</p>
      {/if}
    {/if}

    {#if isPrivate && !live}
      <p class="masked-note"><EyeOff size={18} /> <span><b>{tr("Caméra masquée.")}</b> {tr("Elle ne filme plus et n'enregistre plus.")}</span></p>
    {/if}
    <div class="top">
      {#if showPad}
        <div class="pad" class:idle={isPrivate} role="group" aria-label={tr("Orientation de la caméra {name}", { name })} oncontextmenu={(e) => e.preventDefault()}>
          {#each PAD as p (p.d)}
            <button
              type="button"
              class="dir {p.d}"
              class:on={moving === p.d || stepping === p.d}
              class:hold={moving === p.d}
              aria-label={p.label}
              disabled={offline || isPrivate}
              onpointerdown={(e) => ((e.currentTarget as HTMLElement).setPointerCapture(e.pointerId), press(p.d))}
              onpointerup={() => release(p.d)}
              onpointercancel={() => release(p.d)}
              onlostpointercapture={() => release(p.d)}
              onkeydown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && (e.preventDefault(), press(p.d))}
              onkeyup={(e) => (e.key === " " || e.key === "Enter") && release(p.d)}
              onblur={() => release(p.d)}><p.Icon size={26} /></button>
          {/each}
          <button type="button" class="dir stop" aria-label={tr("Arrêter la rotation")} disabled={offline || isPrivate} onclick={halt}><Square size={18} /></button>
        </div>
      {/if}
      <div class="side">
        {#if showPad}
          <p class="help way" class:busy={moving !== null || stepping !== null} aria-live="polite">
            {#if isPrivate}{tr("Réaffiche la caméra pour l'orienter.")}{:else if moving}{tr("Rotation {v}… relâche pour arrêter.", { v: WAY[moving] })}{:else if stepping}{tr("Un pas {v}.", { v: WAY[stepping] })}{:else}{tr("Appui bref : un petit pas. Appui gardé : elle tourne jusqu'à ce que tu relâches.")}{/if}
          </p>
        {:else if cam.ptz}
          <p class="help way">{#if isPrivate}{tr("Réaffiche la caméra pour l'orienter.")}{:else}<Hand size={15} /> {tr("Fais glisser l'image pour tourner la caméra.")}{/if}</p>
          {#if !compact && admin}
            <label class="amp">
              <span>{tr("Amplitude du glissement")}</span>
              <input type="range" min="25" max="300" step="5" value={cam.drag?.scale ?? 100} aria-label={tr("Amplitude du glissement")} onchange={(e) => setDragScale(Number(e.currentTarget.value))} />
              <b>{cam.drag?.scale ?? 100} %</b>
            </label>
            <p class="help">{tr("Si la caméra ne tourne pas assez quand tu fais glisser l'image, monte ; si elle dépasse, baisse.")}</p>
          {/if}
        {/if}
        {#if privacy}
          <button class="btn mask" class:on={isPrivate} disabled={offline || saving !== null} aria-pressed={isPrivate} onclick={() => set(privacy, !isPrivate)}>
            {#if isPrivate}<Eye /> {tr("Réafficher la caméra")}{:else}<EyeOff /> {tr("Masquer la caméra")}{/if}
          </button>
          {#if !compact}<p class="help">{privacy.help ?? tr("La caméra se met en veille jusqu'à ce que tu la réaffiches.")}</p>{/if}
        {/if}
        {#if compact}<a class="more" href="#/appareils/{id}">{tr("Tous les réglages")}</a>{/if}
      </div>
    </div>

    {#if !compact}
      {#each grouped as grp (grp.g)}
        {@const items = grp.items.filter((s) => s.key !== "private")}
        {#if items.length}
          <h3 class="cat">{grp.label}</h3>
          <div class="list">
            {#each items as s (s.key)}
              <div class="row">
                <div class="grow"><div class="title">{s.label}</div>{#if s.help}<div class="help">{s.help}</div>{/if}</div>
                {#if s.type === "switch"}
                  <Toggle label={s.label} checked={s.value === true} disabled={offline || saving !== null} onchange={(v) => set(s, v)} />
                {:else if s.type === "select"}
                  <select class="input pick" aria-label={s.label} disabled={offline || saving !== null} value={String(s.value)} onchange={(e) => set(s, (e.currentTarget as HTMLSelectElement).value)}>
                    {#each Object.entries(s.options ?? {}) as [v, l] (v)}<option value={v}>{l}</option>{/each}
                  </select>
                {:else}
                  <label class="num"><input type="range" aria-label={s.label} min={s.min ?? 0} max={s.max ?? 100} step="1" value={Number(s.value)} disabled={offline || saving !== null} onchange={(e) => set(s, Number((e.currentTarget as HTMLInputElement).value))} /><b>{s.value}</b></label>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      {/each}
      {#if live && admin && !editing}
        <div class="actions"><button class="btn small" onclick={() => (editing = true)}>{tr("Changer le mot de passe du flux")}</button><button class="btn small" onclick={unlink}>{tr("Ne plus afficher l'image")}</button></div>
      {/if}
      {#if cam.info.length || (admin && cam.stream?.sources?.length)}
        <h3 class="cat">{tr("État")}</h3>
        <div class="list">
          {#each cam.info as i (i.key)}<div class="row"><div class="grow">{i.label}</div><b>{i.value}</b></div>{/each}
          {#if admin}
            {#each cam.stream?.sources ?? [] as f (f.path)}
              <div class="row"><div class="grow">{tr("Flux vidéo")}{f.path === cam.stream?.paths?.hd ? tr(" (pleine définition)") : f.path === cam.stream?.paths?.sd ? tr(" (léger)") : ""}</div><b>{f.width && f.height ? `${f.width} × ${f.height}` : tr("taille inconnue")}{f.codec ? ` · ${f.codec.replace("H26", "H.26")}` : ""}{f.fps ? tr(" · {fps} im/s", { fps: f.fps }) : ""}</b></div>
            {/each}
          {/if}
        </div>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .tcam {
    display: grid;
    gap: 14px;
  }
  .tcam.compact {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--r-l);
    padding: 14px 16px;
  }
  .view {
    margin: 0;
    border-radius: var(--r-m);
    overflow: hidden;
    background: #000;
    position: relative;
  }
  /* Glisser l'image : la caméra tourne pendant le geste, c'est la vraie image qui défile. */
  .view.drag {
    cursor: grab;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .view.drag:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 2px;
  }
  .view.pulling {
    cursor: grabbing;
  }
  .turn {
    position: absolute;
    left: 50%;
    top: 10px;
    transform: translateX(-50%);
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 700;
    color: #fff;
    background: rgb(0 0 0 / 55%);
    pointer-events: none;
  }
  .way :global(svg) {
    vertical-align: -2px;
  }
  .amp {
    display: grid;
    grid-template-columns: 1fr minmax(120px, 1.4fr) auto;
    align-items: center;
    gap: 10px;
    font-weight: 700;
  }
  .amp b {
    min-width: 5ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .view video {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
    object-fit: contain;
    background: #000;
  }
  .view .ph.over {
    position: absolute;
    inset: 0;
    aspect-ratio: auto;
    background: #000;
  }
  .badge {
    position: absolute;
    left: 10px;
    bottom: 10px;
    padding: 2px 8px;
    border-radius: 8px;
    font-size: 0.74rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #fff;
    background: rgb(0 0 0 / 45%);
  }
  .full {
    position: absolute;
    right: 10px;
    bottom: 10px;
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    color: #fff;
    background: rgb(0 0 0 / 45%);
    cursor: pointer;
  }
  .full:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 2px;
  }
  .view img,
  .view .ph {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
    object-fit: contain;
  }
  .view .ph {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 8px;
    padding: 16px;
    text-align: center;
    color: #aab4c1;
  }
  .view figcaption {
    position: absolute;
    inset: auto 0 0 0;
    padding: 6px 12px;
    font-size: 0.82rem;
    color: #fff;
    background: rgb(0 0 0 / 60%);
  }
  .link {
    display: grid;
    gap: 10px;
    padding: 14px 16px;
    border-radius: var(--r-m);
    border: 1px solid var(--line);
    background: var(--panel-2);
  }
  .link p,
  .note {
    margin: 0;
  }
  .fields {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: 10px;
  }
  @media (max-width: 480px) {
    .fields {
      grid-template-columns: 1fr;
    }
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .head a {
    text-decoration: none;
  }
  .kchip {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 11px;
    background: var(--glacier-soft);
    color: var(--glacier);
  }
  .kchip.masked {
    background: var(--amber-soft);
    color: var(--amber);
  }
  .pill.live {
    background: color-mix(in srgb, var(--alert) 14%, transparent);
    color: var(--alert);
  }
  .pill.live i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--alert);
    animation: blink 1.6s ease-in-out infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0.25;
    }
  }
  .view .ph.masked {
    gap: 4px;
    color: #cfd6df;
    background: repeating-linear-gradient(135deg, #171d26, #171d26 14px, #1c232e 14px, #1c232e 28px);
  }
  .ph.masked b {
    font-size: 1.05rem;
    color: #fff;
  }
  .ph.masked span {
    font-size: 0.86rem;
  }
  .ph.masked .show {
    margin-top: 8px;
  }
  .masked-note {
    display: flex;
    gap: 10px;
    align-items: center;
    margin: 0;
    padding: 10px 14px;
    border-radius: var(--r-m);
    background: var(--amber-soft);
    color: var(--amber);
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 18px;
  }
  .side {
    flex: 1;
    min-width: 200px;
    display: grid;
    gap: 10px;
  }
  .compact .side {
    justify-items: center;
    text-align: center;
  }
  .way {
    margin: 0;
    min-height: 2.6em;
    transition: color 0.2s;
  }
  .way.busy {
    color: var(--glacier);
    font-weight: 700;
  }
  /* « Masquer la caméra » : un vrai bouton, qui dit ce qu'il fait. */
  .mask {
    width: 100%;
  }
  .mask.on {
    background: var(--amber-soft);
    border-color: color-mix(in srgb, var(--amber) 45%, transparent);
    color: var(--amber);
  }
  .line {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .title {
    font-weight: 700;
  }
  .more {
    font-size: 0.9rem;
    font-weight: 700;
  }
  .pad {
    display: grid;
    grid-template-columns: repeat(3, 58px);
    grid-template-rows: repeat(3, 58px);
    gap: 6px;
    padding: 8px;
    border-radius: 50%;
    background: var(--bg-2);
    border: 1px solid var(--line);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .dir {
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-1);
    cursor: pointer;
    touch-action: none;
  }
  .dir:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .dir {
    transition: transform 0.08s, background 0.12s, color 0.12s;
  }
  .dir:active:not(:disabled) {
    transform: scale(0.92);
  }
  /* La flèche s'allume dès qu'on la touche ; tant que la caméra tourne, un halo bat autour. */
  .dir.on {
    background: var(--glacier);
    color: #fff;
    transform: scale(0.94);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--glacier) 30%, transparent);
  }
  .dir.hold {
    animation: turning 0.9s ease-out infinite;
  }
  @keyframes turning {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--glacier) 65%, transparent);
    }
    100% {
      box-shadow: 0 0 0 14px transparent;
    }
  }
  .pad.idle {
    opacity: 0.6;
  }
  @media (prefers-reduced-motion: reduce) {
    .dir.hold,
    .pill.live i {
      animation: none;
    }
  }
  .dir:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 2px;
  }
  .dir.up {
    grid-area: 1 / 2;
  }
  .dir.left {
    grid-area: 2 / 1;
  }
  .dir.right {
    grid-area: 2 / 3;
  }
  .dir.down {
    grid-area: 3 / 2;
  }
  .dir.stop {
    grid-area: 2 / 2;
    background: transparent;
    box-shadow: none;
    color: var(--ink-2);
  }
  .cat {
    margin: 6px 0 0;
    font-size: 0.86rem;
    font-weight: 700;
    color: var(--ink-2);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .pick {
    width: auto;
    max-width: 55%;
  }
  .num {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 150px;
  }
  .num input {
    flex: 1;
    min-width: 0;
  }
  .num b {
    min-width: 2ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .pill.bad {
    background: var(--alert-soft);
    color: var(--alert);
  }
</style>
