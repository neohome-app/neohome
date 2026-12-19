<script lang="ts">
  import { ChevronDown } from "@lucide/svelte";
  import { tr } from "../lib/i18n";
  import type { CatalogSource } from "../lib/automation";

  /**
   * Choix des volets d'une action, en menu déroulant : un champ qui résume le choix (« Tous les volets »,
   * « 3 volets : Salon, Cuisine… »), et, ouvert, les volets rangés par pièce avec une case par volet, une case
   * par pièce (tous ses volets d'un coup) et « Tous les volets » (y compris ceux ajoutés plus tard).
   */
  let {
    sources,
    all = false,
    ids = [],
    onchange,
  }: { sources: CatalogSource[]; all?: boolean; ids?: string[]; onchange: (all: boolean, ids: string[]) => void } = $props();

  let open = $state(false);
  let root: HTMLDivElement | undefined = $state();
  const chosen = $derived(new Set(ids));
  /** Pièce par pièce (identifiant de pièce, pour ne pas mélanger deux pièces au même nom). */
  const rooms = $derived.by(() => {
    const m = new Map<string, { label: string; list: CatalogSource[] }>();
    for (const s of sources) {
      const k = s.roomId ?? s.room;
      const g = m.get(k) ?? { label: s.room, list: [] };
      g.list.push(s);
      m.set(k, g);
    }
    return [...m.entries()].sort(([, a], [, b]) => a.label.localeCompare(b.label, "fr"));
  });
  const summary = $derived.by(() => {
    if (all) return tr("Tous les volets");
    const picked = sources.filter((s) => chosen.has(s.deviceId));
    if (!picked.length) return tr("Choisis les volets…");
    if (picked.length === 1) return `${picked[0]!.name} · ${picked[0]!.room}`;
    const places = [...new Set(picked.map((s) => s.room))];
    return tr("{n} volets : {rooms}", { n: picked.length, rooms: places.length > 3 ? `${places.slice(0, 3).join(", ")}…` : places.join(", ") });
  });

  function set(id: string, on: boolean) {
    const next = new Set(ids);
    if (on) next.add(id);
    else next.delete(id);
    onchange(false, [...next]);
  }
  function setRoom(list: CatalogSource[], on: boolean) {
    const next = new Set(ids);
    for (const s of list) {
      if (on) next.add(s.deviceId);
      else next.delete(s.deviceId);
    }
    onchange(false, [...next]);
  }
  function setAll(on: boolean) {
    // Décocher « Tous » laisse tous les volets cochés un par un : on retire ensuite ceux qu'on ne veut pas.
    onchange(on, on ? [] : sources.map((s) => s.deviceId));
  }

  $effect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (root && !root.contains(e.target as Node)) open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") open = false;
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  });
</script>

<div class="picker" bind:this={root}>
  <button type="button" class="input trigger" class:empty={!all && !chosen.size} aria-haspopup="true" aria-expanded={open} onclick={() => (open = !open)}>
    <span class="sum">{summary}</span>
    <ChevronDown size={18} />
  </button>
  {#if open}
    <div class="panel" role="group" aria-label={tr("Volets")}>
      <label class="chk all"><input type="checkbox" checked={all} onchange={(e) => setAll(e.currentTarget.checked)} /> <b>{tr("Tous les volets")}</b> <small class="muted">{tr("y compris ceux ajoutés plus tard")}</small></label>
      <div class="rooms" class:dim={all}>
        {#each rooms as [key, g] (key)}
          {@const n = g.list.filter((s) => all || chosen.has(s.deviceId)).length}
          <div class="cp-room">
            <label class="chk head">
              <input type="checkbox" disabled={all} checked={n === g.list.length} indeterminate={n > 0 && n < g.list.length} onchange={(e) => setRoom(g.list, e.currentTarget.checked)} />
              <span>{g.label}</span>
            </label>
            {#each g.list as s (s.deviceId)}
              <label class="chk"><input type="checkbox" disabled={all} checked={all || chosen.has(s.deviceId)} onchange={(e) => set(s.deviceId, e.currentTarget.checked)} /> {s.name}</label>
            {/each}
          </div>
        {/each}
      </div>
      <div class="foot"><button type="button" class="btn small" onclick={() => (open = false)}>{tr("OK")}</button></div>
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
  }
  .trigger {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    cursor: pointer;
  }
  .trigger.empty .sum {
    color: var(--warn, #e8a33d);
  }
  .sum {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .panel {
    position: absolute;
    z-index: 30;
    top: calc(100% + 6px);
    left: 0;
    right: 0;
    max-height: min(60vh, 460px);
    overflow: auto;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    background: var(--panel, #1b2230);
    box-shadow: 0 16px 40px rgb(0 0 0 / 35%);
    display: grid;
    gap: 12px;
  }
  .rooms {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: 12px 18px;
  }
  .rooms.dim {
    opacity: 0.5;
  }
  .cp-room {
    display: grid;
    gap: 6px;
    align-content: start;
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }
  .chk.head {
    font-size: 0.82rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-2);
  }
  .cp-room .chk:not(.head) {
    padding-left: 22px;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
  }
</style>
