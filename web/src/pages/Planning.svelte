<script lang="ts">
  import { tr } from "../lib/i18n";
  import { CalendarClock, Copy, Plus, Trash2 } from "@lucide/svelte";
  import HouseModeCard from "../components/HouseMode.svelte";
  import Sheet from "../components/Sheet.svelte";
  import WeekBars from "../components/WeekBars.svelte";
  import { del, get, post, put } from "../lib/api";
  import { COLORS, DAY_NAMES, DAY_SHORT, LABELS, PRESETS, sortSlots, when, type Days, type Overview, type Preset, type Program, type Slot } from "../lib/heating";
  import { app, toast } from "../lib/state.svelte";

  let data = $state<Overview | null>(null);
  let temps = $state<Record<Preset, number>>({ comfort: 20, eco: 17, night: 16, frost: 8 });

  async function load() {
    try {
      data = await get<Overview>("/api/heating");
      temps = { ...data.temps };
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  $effect(() => {
    void app.tick;
    void load();
  });

  async function saveTemps() {
    try {
      await put("/api/heating/presets", temps);
      toast(tr("Températures enregistrées"), "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }

  async function assign(room: string, programId: string) {
    try {
      await put(`/api/heating/rooms/${room}`, { programId: programId || null });
      toast(programId ? tr("Programme appliqué à la pièce") : tr("Pièce en réglage manuel"), "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }

  /* ----- Édition d'un programme ----- */
  let editing = $state<{ id: string | null; name: string; days: Days } | null>(null);
  let day = $state<number | null>(null);
  let slots = $state<Slot[]>([]);
  let copyTo = $state<number[]>([]);
  let editOpen = $state(false);
  let dayOpen = $state(false);
  $effect(() => {
    if (!editOpen) editing = null;
  });
  $effect(() => {
    if (!dayOpen) day = null;
  });

  const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
  function newProgram() {
    const base = data?.programs.find((p) => p.id === "chambre") ?? data?.programs[0];
    editing = { id: null, name: tr("Nouveau programme"), days: base ? clone(base.days) : ({ 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] } as Days) };
    editOpen = true;
  }
  function editProgram(p: Program) {
    editing = { id: p.id, name: p.name, days: clone(p.days) };
    editOpen = true;
  }
  function openDay(d: number) {
    if (!editing) return;
    day = d;
    slots = sortSlots(clone(editing.days[d as 1]));
    copyTo = [];
    dayOpen = true;
  }
  function applyDay() {
    if (!editing || day === null) return;
    const clean = sortSlots(slots.filter((s) => /^\d{2}:\d{2}$/.test(s.at)));
    const seen = new Set<string>();
    const unique = clean.filter((s) => (seen.has(s.at) ? false : (seen.add(s.at), true)));
    for (const d of [day, ...copyTo]) editing.days[d as 1] = clone(unique);
    dayOpen = false;
  }
  async function saveProgram() {
    if (!editing) return;
    try {
      const body = { name: editing.name, days: editing.days };
      if (editing.id) await put(`/api/heating/programs/${editing.id}`, body);
      else await post("/api/heating/programs", body);
      toast(tr("Programme enregistré"), "ok");
      editOpen = false;
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }
  async function removeProgram() {
    if (!editing?.id) return;
    try {
      await del(`/api/heating/programs/${editing.id}`);
      toast(tr("Programme supprimé"), "ok");
      editOpen = false;
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }
  const usedBy = (id: string) => data?.rooms.filter((r) => r.programId === id).map((r) => r.name) ?? [];
  const heatedRooms = $derived(data?.rooms.filter((r) => (r.heaters ?? 0) > 0) ?? []);
</script>

<header class="page-head">
  <h1><CalendarClock size={26} /> {tr("Planning")}</h1>
</header>

{#if !data}
  <p class="muted">{tr("Chargement…")}</p>
{:else}
  <HouseModeCard />
  <section class="panel pad">
    <div class="section-head"><h2>{tr("Les quatre températures")}</h2><span class="faint">{tr("communes à toute la maison")}</span></div>
    <div class="temps">
      {#each PRESETS as p (p)}
        <label class="t" style:--c={COLORS[p]}>
          <span class="dot"></span><span class="tl">{LABELS[p]}</span>
          <input class="input num" type="number" step="0.5" min={p === "frost" ? 5 : 8} max={p === "comfort" ? 26 : 24} bind:value={temps[p]} onchange={saveTemps} />
          <span class="u">°C</span>
        </label>
      {/each}
    </div>
  </section>

  <section class="panel pad">
    <div class="section-head"><h2>{tr("Pièces")}</h2><span class="faint">{tr("quel programme suit chaque pièce")}</span></div>
    <div class="list rooms">
      {#each heatedRooms as r (r.room)}
        <div class="row">
          <div class="grow">
            <a class="title" href="#/pieces/{r.room}">{r.name}</a>
            <div class="sub">
              {#if r.target}
                {r.target.source === "override" ? tr("Réglage temporaire") : r.target.source === "mode" ? tr("Mode {v}", { v: r.target.preset === "eco" ? tr("Absent") : tr("Hors-gel") }) : r.target.source === "arrival" ? tr("Arrivée") : r.target.preset ? LABELS[r.target.preset] : ""} · {r.target.frost ? tr("hors-gel") : `${r.target.setpoint} °C`}
                {#if r.target.next} {tr("· puis {v} {at}", { v: LABELS[r.target.next.preset], at: when(r.target.next.at) })}{/if}
              {:else}
                {tr("Réglage manuel")}
              {/if}
              {#if r.followHouseMode === false} {tr("· Ne suit pas les modes de la maison")}{/if}
              {#if r.lastError}<span class="err"> · ⚠ {r.lastError}</span>{/if}
            </div>
          </div>
          <select class="input sel" value={r.programId ?? ""} onchange={(e) => assign(r.room, (e.currentTarget as HTMLSelectElement).value)} aria-label={tr("Programme de {name}", { name: r.name })}>
            <option value="">{tr("Manuel (pas de planning)")}</option>
            {#each data.programs as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
          </select>
        </div>
      {/each}
    </div>
  </section>

  <section>
    <div class="section-head"><h2>{tr("Programmes")}</h2><button class="btn small" onclick={newProgram}><Plus /> {tr("Nouveau programme")}</button></div>
    <div class="progs">
      {#each data.programs as p (p.id)}
        <button class="panel prog" onclick={() => editProgram(p)}>
          <div class="ph"><b>{p.name}</b><span class="faint">{usedBy(p.id).join(", ") || tr("Aucune pièce")}</span></div>
          <WeekBars program={p} />
        </button>
      {/each}
    </div>
    <div class="legend">{#each PRESETS as p (p)}<span style:--c={COLORS[p]}><i></i>{LABELS[p]}</span>{/each}</div>
  </section>
{/if}

<Sheet bind:open={editOpen} title={editing?.id ? tr("Modifier le programme") : tr("Nouveau programme")} wide>
  {#if editing}
    <div class="form">
      <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={editing.name} maxlength="60" /></label>
      <p class="help">{tr("Touche un jour pour régler ses horaires.")}</p>
      <WeekBars program={{ id: editing.id ?? "", name: editing.name, days: editing.days }} onday={openDay} />
      <div class="actions">
        {#if editing.id}<button class="btn danger small" onclick={removeProgram}><Trash2 /> {tr("Supprimer")}</button>{/if}
        <span class="grow"></span>
        <button class="btn" onclick={() => (editOpen = false)}>{tr("Annuler")}</button>
        <button class="btn primary" onclick={saveProgram}>{tr("Enregistrer")}</button>
      </div>
    </div>
  {/if}
</Sheet>

<Sheet bind:open={dayOpen} title={day ? DAY_NAMES[day - 1] : ""}>
  <div class="form">
    {#each slots as s, i (i)}
      <div class="slot">
        <input class="input" type="time" bind:value={s.at} aria-label={tr("Heure")} />
        <div class="chips">
          {#each PRESETS as p (p)}
            <button class="chip" style:--c={COLORS[p]} aria-pressed={s.preset === p} onclick={() => (s.preset = p)}>{LABELS[p]}</button>
          {/each}
        </div>
        <button class="btn ghost small" onclick={() => slots.splice(i, 1)} aria-label={tr("Retirer")}><Trash2 /></button>
      </div>
    {/each}
    <button class="btn small" onclick={() => slots.push({ at: "12:00", preset: "comfort" })}><Plus /> {tr("Ajouter un horaire")}</button>
    <div class="copy">
      <span class="faint"><Copy size={14} /> {tr("Copier aussi vers")}</span>
      {#each [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== day) as d (d)}
        <label class="ck"><input type="checkbox" checked={copyTo.includes(d)} onchange={(e) => ((e.currentTarget as HTMLInputElement).checked ? copyTo.push(d) : (copyTo = copyTo.filter((x) => x !== d)))} /> {DAY_SHORT[d - 1]}</label>
      {/each}
    </div>
    <div class="actions"><span class="grow"></span><button class="btn" onclick={() => (dayOpen = false)}>{tr("Annuler")}</button><button class="btn primary" onclick={applyDay}>{tr("Valider")}</button></div>
  </div>
</Sheet>

<style>
  .page-head h1 {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .pad {
    padding: 18px;
    margin-bottom: 18px;
  }
  .temps {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px;
  }
  .t {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--r-m);
    background: var(--bg-2);
  }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--c);
    flex: none;
  }
  .tl {
    font-weight: 700;
    flex: 1;
  }
  .t .input {
    width: 72px;
    text-align: right;
  }
  .u {
    color: var(--ink-3);
  }
  .rooms .row {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .rooms .title {
    text-decoration: none;
    font-weight: 700;
  }
  .sel {
    min-width: 200px;
    width: auto;
  }
  .err {
    color: var(--alert);
  }
  .progs {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
    gap: 14px;
  }
  .prog {
    padding: 16px;
    text-align: left;
    color: inherit;
    font: inherit;
    cursor: pointer;
    border: 1px solid var(--line);
    display: grid;
    gap: 12px;
  }
  .prog:hover {
    border-color: var(--line-2);
  }
  .ph {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .ph .faint {
    font-size: 0.82rem;
  }
  .legend {
    display: flex;
    gap: 16px;
    flex-wrap: wrap;
    margin-top: 12px;
    font-size: 0.85rem;
    color: var(--ink-2);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .legend i {
    width: 12px;
    height: 12px;
    border-radius: 4px;
    background: var(--c);
  }
  .form {
    display: grid;
    gap: 14px;
  }
  .actions {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .grow {
    flex: 1;
  }
  .slot {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .slot .input {
    width: 120px;
  }
  .chips {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    flex: 1;
  }
  .chip {
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink-2);
    font: inherit;
    font-size: 0.85rem;
    font-weight: 700;
    cursor: pointer;
  }
  .chip[aria-pressed="true"] {
    background: color-mix(in srgb, var(--c) 22%, var(--panel));
    border-color: var(--c);
    color: var(--ink);
  }
  .copy {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: center;
  }
  .copy .faint {
    display: inline-flex;
    gap: 5px;
    align-items: center;
  }
  .ck {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    font-size: 0.9rem;
  }
  @media (max-width: 640px) {
    .progs {
      grid-template-columns: 1fr;
    }
    .sel {
      width: 100%;
    }
  }
</style>
