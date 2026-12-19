<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Flame, LogOut, Minus, Plus, RotateCcw, Snowflake, Sun } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { del, get, post } from "../lib/api";
  import { deg, num, thermal, time } from "../lib/format";
  import { roomIcon } from "../lib/icons";
  import { app, toast } from "../lib/state.svelte";
  import type { GuestHomeData } from "../lib/types";
  import { wxIcon, wxLabel } from "../lib/weather";

  /** Accueil d'un invité (ou d'une tablette « invité ») : ses pièces en grand, la température et la consigne. */
  let { tablet = false }: { tablet?: boolean } = $props();
  let h = $state<GuestHomeData | null>(null);
  let now = $state(Date.now());
  /** Consigne en cours de réglage (avant envoi), par pièce. */
  let pending = $state<Record<string, number>>({});
  let busy = $state<Record<string, boolean>>({});
  const timers: Record<string, ReturnType<typeof setTimeout>> = {};

  async function load() {
    try {
      h = await get<GuestHomeData>("/api/home");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  onMount(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    const c = setInterval(() => (now = Date.now()), 15_000);
    const vis = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", vis);
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const keep = () => tablet && void nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    keep();
    document.addEventListener("visibilitychange", keep);
    return () => {
      clearInterval(t);
      clearInterval(c);
      document.removeEventListener("visibilitychange", vis);
      document.removeEventListener("visibilitychange", keep);
      void lock?.release();
    };
  });

  async function send(roomId: string, body: { setpoint?: number; preset?: "comfort" | "eco" }) {
    busy[roomId] = true;
    try {
      await post(`/api/heating/rooms/${roomId}/override`, body);
      delete pending[roomId];
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy[roomId] = false;
    }
  }

  function step(roomId: string, current: number | null, delta: number) {
    if (!h) return;
    const base = pending[roomId] ?? current ?? h.presets?.eco ?? h.bounds.min;
    const v = Math.min(h.bounds.max, Math.max(h.bounds.min, Math.round((base + delta) * 2) / 2));
    pending[roomId] = v;
    clearTimeout(timers[roomId]);
    timers[roomId] = setTimeout(() => void send(roomId, { setpoint: v }), 900);
  }

  async function backToProgram(roomId: string) {
    busy[roomId] = true;
    try {
      await del(`/api/heating/rooms/${roomId}/override`);
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy[roomId] = false;
    }
  }

  async function logout() {
    await post("/api/auth/logout").catch(() => {});
    location.reload();
  }

  const until = (t: number | null) => (t ? new Date(t).toLocaleString(locale, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "");
  const clock = $derived(new Date(now).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }));
</script>

<div class="guest" class:tablet>
  <header>
    <div class="title">
      {#if tablet}<div class="clock num">{clock}</div>{/if}
      <h1>{h?.site.name ?? app.auth?.site ?? "NeoHome"}</h1>
      {#if !tablet && app.auth?.user}
        <p class="muted">{tr("Bonjour {name}", { name: app.auth.user.name })}{#if h?.validTo} {tr("· ton accès est ouvert jusqu'au {validTo}", { validTo: until(h.validTo) })}{/if}</p>
      {/if}
    </div>
    {#if h?.outside && h.outside.temperature !== null}
      {@const W = wxIcon(h.outside.code ?? 0, h.outside.isDay !== false)}
      <div class="outside" style:--c={thermal(h.outside.temperature)}>
        <span class="lbl"><W size={20} /> {tr("Dehors")}</span>
        <span class="big num">{deg(h.outside.temperature)}</span>
        <span class="faint">{wxLabel(h.outside.code ?? 0)}</span>
      </div>
    {/if}
    {#if !tablet}<button class="btn ghost small" onclick={logout}><LogOut /> {tr("Se déconnecter")}</button>{/if}
  </header>

  {#if h && !h.control}<p class="note">{tr("Le pilotage du chauffage est en pause : tes réglages seront appliqués dès qu'il reprendra.")}</p>{/if}

  {#if !h}
    <p class="muted">{tr("Chargement…")}</p>
  {:else if !h.rooms.length}
    <p class="muted">{tr("Aucune pièce ne t'est encore ouverte. Demande à ton hôte.")}</p>
  {:else}
    <div class="grid">
      {#each h.rooms as r (r.id)}
        {@const Icon = roomIcon(r.name, r.icon)}
        {@const sp = pending[r.id] ?? r.setpoint}
        <section class="room panel" style:--c={thermal(r.temperature)} style:--c-soft={thermal(r.temperature, 0.18)}>
          <div class="head">
            <span class="ic"><Icon size={20} /></span>
            <h2>{r.name}</h2>
            {#if r.heating}<span class="pill heat"><Flame size={14} /> {tr("chauffe")}</span>{/if}
          </div>
          <div class="now">
            <span class="temp num">{deg(r.temperature)}</span>
            {#if r.humidity !== null}<span class="faint">{tr("{humidity} % d'humidité", { humidity: num(r.humidity, 0) })}</span>{/if}
          </div>
          <div class="setpoint">
            <button class="round" aria-label={tr("Baisser la consigne de {name}", { name: r.name })} disabled={busy[r.id] || (sp ?? 99) <= h.bounds.min} onclick={() => step(r.id, r.setpoint, -0.5)}><Minus size={26} /></button>
            <div class="sp">
              <span class="lbl">{tr("Consigne")}</span>
              <span class="val num">{deg(sp)}</span>
            </div>
            <button class="round" aria-label={tr("Monter la consigne de {name}", { name: r.name })} disabled={busy[r.id] || (sp ?? -99) >= h.bounds.max} onclick={() => step(r.id, r.setpoint, 0.5)}><Plus size={26} /></button>
          </div>
          {#if h.presets}
            <div class="presets">
              <button class="btn" class:on={r.override?.preset === "comfort"} disabled={busy[r.id]} onclick={() => send(r.id, { preset: "comfort" })}><Sun /> {tr("Confort {comfort}", { comfort: deg(h.presets.comfort) })}</button>
              <button class="btn" class:on={r.override?.preset === "eco"} disabled={busy[r.id]} onclick={() => send(r.id, { preset: "eco" })}><Snowflake /> {tr("Éco {eco}", { eco: deg(h.presets.eco) })}</button>
            </div>
          {/if}
          {#if r.override}
            <p class="override">
              {tr("Réglé à la main jusqu'à {until}, puis retour au programme.", { until: time(r.override.until) })}
              <button class="btn ghost small" disabled={busy[r.id]} onclick={() => backToProgram(r.id)}><RotateCcw /> {tr("Revenir au programme")}</button>
            </p>
          {/if}
        </section>
      {/each}
    </div>
    <p class="help">{tr("Températures possibles : de {min} à {max}. Un réglage dure jusqu'au prochain changement du programme, 3 heures au plus.", { min: deg(h.bounds.min), max: deg(h.bounds.max) })}</p>
  {/if}
</div>

<style>
  .guest {
    min-height: 100dvh;
    padding: 24px clamp(16px, 3vw, 40px) 40px;
    background: var(--bg);
    color: var(--ink);
    max-width: 1200px;
    margin: 0 auto;
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: 20px;
    flex-wrap: wrap;
    margin-bottom: 20px;
  }
  .title {
    flex: 1;
    min-width: 200px;
  }
  h1 {
    margin: 0;
  }
  .clock {
    font: 700 clamp(3rem, 8vw, 5.5rem) / 1 var(--display);
    letter-spacing: -0.03em;
  }
  .outside {
    display: grid;
  }
  .lbl {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    color: var(--ink-2);
    font-weight: 700;
  }
  .big {
    font: 700 2.4rem / 1.05 var(--display);
    color: var(--c);
  }
  .note {
    padding: 10px 14px;
    border-radius: 12px;
    background: var(--amber-soft);
    color: var(--amber);
    font-weight: 600;
    margin-bottom: 16px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
    gap: 16px;
  }
  .room {
    padding: 20px;
    display: grid;
    gap: 16px;
    background: linear-gradient(160deg, var(--c-soft), transparent 60%), var(--panel);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .head h2 {
    margin: 0;
    flex: 1;
    font-size: 1.3rem;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--bg-2);
  }
  .now {
    display: flex;
    align-items: baseline;
    gap: 12px;
    flex-wrap: wrap;
  }
  .temp {
    font: 700 clamp(3rem, 9vw, 4.2rem) / 1 var(--display);
    color: var(--c);
    letter-spacing: -0.03em;
  }
  .setpoint {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 12px;
  }
  .round {
    width: 60px;
    height: 60px;
    border-radius: 50%;
    border: 1px solid var(--line-2);
    background: var(--panel-2);
    color: var(--ink);
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .round:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .sp {
    display: grid;
    justify-items: center;
  }
  .sp .lbl {
    font-size: 0.85rem;
  }
  .val {
    font: 700 2rem / 1.1 var(--display);
  }
  .presets {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .presets .on {
    border-color: var(--accent);
    color: var(--accent);
  }
  .override {
    margin: 0;
    font-size: 0.9rem;
    color: var(--ink-2);
    display: grid;
    gap: 6px;
    justify-items: start;
  }
  .help {
    margin-top: 16px;
  }
  .tablet .temp {
    font-size: clamp(3.4rem, 8vw, 5rem);
  }
</style>
