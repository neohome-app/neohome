<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Car, Trophy } from "@lucide/svelte";
  import Segmented from "./Segmented.svelte";
  import Toggle from "./Toggle.svelte";
  import { get, put } from "../lib/api";
  import { app, toast } from "../lib/state.svelte";

  type Opt = { energyCost: number; subscription: number; total: number };
  type Pair = { hc: number; hp: number };
  type Settings = {
    kva: number;
    hc: Array<[string, string]>;
    hcWinter?: Array<[string, string]> | null;
    option?: K | null;
    prices: { base: number; hp: number; hc: number; tempo: { 1: Pair; 2: Pair; 3: Pair }; subBase: number; subHc: number; subTempo: number };
    ev: { enabled: boolean; kmPerYear: number; kWhPer100: number };
    source: string;
  };
  type Sim = {
    ready: boolean;
    reason?: string;
    basis: { days: number; from: string | null; to: string | null; kWh: number; annualized: boolean; curveDays: number };
    shares: { hc: number; tempoHc: number };
    tempoDays: { 1: number; 2: number; 3: number; unknown: number };
    now: { base: Opt; hc: Opt; tempo: Opt };
    withEv: { kWh: number; base: Opt; hc: Opt; tempo: Opt } | null;
    settings: Settings;
  };

  let sim = $state<Sim | null>(null);
  let st = $state<Settings | null>(null);
  let hcText = $state("");
  let hcWinterText = $state("");
  let kmText = $state("");
  const slotsText = (x: Array<[string, string]> | null | undefined) => (x ?? []).map(([a, b]) => `${a}-${b}`).join(", ");
  let saving = $state(false);

  async function load() {
    const x = await get<Sim>("/api/tariffs");
    sim = x;
    st = JSON.parse(JSON.stringify(x.settings)) as Settings;
    hcText = slotsText(st.hc);
    hcWinterText = slotsText(st.hcWinter);
    if (!kmTimer) kmText = String(st.ev.kmPerYear);
  }
  $effect(() => {
    void app.tick;
    void load().catch((e) => toast((e as Error).message, "error"));
  });

  async function save(next: Settings) {
    saving = true;
    try {
      const x = await put<Sim>("/api/tariffs/settings", JSON.parse(JSON.stringify(next)));
      sim = x;
      st = JSON.parse(JSON.stringify(x.settings)) as Settings;
      hcText = slotsText(st.hc);
      hcWinterText = slotsText(st.hcWinter);
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      saving = false;
    }
  }
  async function setKva(v: string) {
    const d = await get<Settings>(`/api/tariffs/defaults?kva=${v}`);
    await save({ ...st!, kva: Number(v), prices: d.prices, source: d.source });
    if (!/Tarif Bleu/.test(d.source)) toast(tr("Pas de prix de référence pour cette puissance : renseigne ceux de ta facture plus bas."), "info", 8000);
  }
  // Kilométrage : recalcul pendant la frappe, une demande au serveur une fois la saisie posée
  // (la case garde ce que tu tapes : le résultat du serveur ne la réécrit pas)
  let kmTimer: ReturnType<typeof setTimeout> | undefined;
  function typeKm() {
    clearTimeout(kmTimer);
    kmTimer = setTimeout(() => {
      kmTimer = undefined;
      const km = Math.max(0, Math.round(Number(kmText) || 0));
      if (st && km !== st.ev.kmPerYear) void save({ ...st, ev: { ...st.ev, kmPerYear: km } });
    }, 700);
  }
  /** « 00:34-06:34, 13h34-15h34 » → [["00:34","06:34"],["13:34","15:34"]] ; null si illisible. */
  function parseSlots(text: string): Array<[string, string]> | null {
    const parts = text.split(/[,;]|\bet\b/).map((x) => x.trim()).filter(Boolean);
    const slots = parts
      .map((x) => x.match(/^(\d{1,2})\s*[:h]?\s*(\d{2})?\s*[-–àa]+\s*(\d{1,2})\s*[:h]?\s*(\d{2})?$/))
      .filter((m): m is RegExpMatchArray => Boolean(m))
      .map((m) => [`${m[1]!.padStart(2, "0")}:${m[2] ?? "00"}`, `${m[3]!.padStart(2, "0")}:${m[4] ?? "00"}`] as [string, string]);
    return slots.length && slots.length === parts.length ? slots : null;
  }
  function saveHc() {
    const summer = parseSlots(hcText);
    if (!summer) return toast(tr("Format attendu : 23:34-04:34, 14:34-17:34 (plages séparées par des virgules)"), "error", 6000);
    const winter = hcWinterText.trim() ? parseSlots(hcWinterText) : null;
    if (hcWinterText.trim() && !winter) return toast(tr("Saison haute : format attendu 00:34-06:34, 13:34-15:34"), "error", 6000);
    void save({ ...st!, hc: summer, hcWinter: winter });
  }


  const eur = (v: number) => `${Math.round(v).toLocaleString(locale)} €`;
  const NAMES = { base: tr("Base"), hc: tr("Heures creuses"), tempo: "Tempo" } as const;
  type K = keyof typeof NAMES;
  const KEYS: K[] = ["base", "hc", "tempo"];
  const best = (o: Record<K, Opt>) => KEYS.reduce((a, b) => (o[b].total < o[a].total ? b : a));
</script>

<section class="panel pad sim">
  <div class="section-head"><h2>{tr("Quel contrat te coûte le moins ?")}</h2><span class="faint">{tr("sur ta consommation réelle")}</span></div>

  {#if !sim || !st}
    <p class="muted">{tr("Calcul…")}</p>
  {:else}
    <div class="settings">
      <div class="set">
        <span class="l">{tr("Puissance souscrite")}</span>
        <Segmented label={tr("Puissance")} value={String(st.kva)} onchange={setKva} options={[{ value: "6", label: "6 kVA" }, { value: "9", label: "9 kVA" }, { value: "12", label: "12 kVA" }]} />
      </div>
      <div class="set">
        <span class="l">{tr("Ton contrat")}</span>
        <Segmented label={tr("Option souscrite")} value={st.option ?? ""} onchange={(v) => save({ ...st!, option: (v || null) as K | null })} options={[{ value: "base", label: tr("Base") }, { value: "hc", label: tr("Heures creuses") }, { value: "tempo", label: "Tempo" }]} />
      </div>
      <div class="set">
        <span class="l"><Car size={15} /> {tr("Avec la Tesla")}</span>
        <div class="ev">
          <Toggle label={tr("Simuler la recharge de la voiture")} checked={st.ev.enabled} disabled={saving} onchange={(v) => save({ ...st!, ev: { ...st!.ev, enabled: v } })} />
          {#if st.ev.enabled}
            <input class="input km" type="number" min="0" step="1000" bind:value={kmText} oninput={typeKm} />
            <span class="hint">{tr("km/an, rechargés la nuit")}</span>
          {/if}
        </div>
      </div>
      <div class="set hcs">
        <span class="l">{tr("Heures creuses de ton compteur")}</span>
        <label class="season"><span>{tr("Saison haute")} <em>{tr("1er nov. → 31 mars")}</em></span><input class="input" bind:value={hcWinterText} onchange={saveHc} placeholder={tr("même plages toute l'année")} /></label>
        <label class="season"><span>{hcWinterText.trim() ? tr("Saison basse") : tr("Toute l'année")} <em>{hcWinterText.trim() ? tr("1er avril → 31 oct.") : ""}</em></span><input class="input" bind:value={hcText} onchange={saveHc} placeholder="23:34-04:34, 14:34-17:34" /></label>
        <span class="hint">{tr("Sur ta facture ou ton espace Enedis (« plages heures creuses »). Plusieurs plages : sépare-les par une virgule.")}</span>
      </div>
    </div>

    {#if !sim.ready}
      <p class="muted">{sim.reason}</p>
    {:else}
      {#each [[tr("Aujourd'hui"), sim.now, sim.basis.kWh], ...(sim.withEv ? [[tr("Avec la Tesla"), sim.withEv, sim.basis.kWh + sim.withEv.kWh]] : [])] as [title, o, kwh] (title)}
        {@const opts = o as Record<K, Opt>}
        {@const win = best(opts)}
        <h3 class="row-title">{title} <span class="faint">· {tr("{n} kWh/an", { n: (kwh as number).toLocaleString(locale) })}</span></h3>
        <div class="cards">
          {#each KEYS as k (k)}
            {@const diff = opts[k].total - opts.base.total}
            <div class="card" class:win={k === win} class:mine={st.option === k}>
              <span class="name">{#if k === win}<Trophy size={15} />{/if} {NAMES[k]}{#if st.option === k}<span class="mine-tag">{tr("ton contrat")}</span>{/if}</span>
              <span class="total num">{eur(opts[k].total)}<small>{tr("/an")}</small></span>
              <span class="detail">{tr("{opts} d'énergie + {opts2} d'abonnement", { opts: eur(opts[k].energyCost), opts2: eur(opts[k].subscription) })}</span>
              {#if k !== "base"}<span class="diff" class:save={diff < 0} class:more={diff > 0}>{diff < 0 ? "−" : "+"}{tr("{abs} par rapport à Base", { abs: eur(Math.abs(diff)) })}</span>{/if}
            </div>
          {/each}
        </div>
      {/each}

      <p class="faint small basis">
        {tr("Calcul sur {days} jours relevés ({from} → {to})", { days: sim.basis.days, from: sim.basis.from, to: sim.basis.to })}{sim.basis.annualized ? tr(", ramenés à une année : les saisons absentes ne sont pas représentées, à refaire quand tu auras un an d'historique") : ""}{tr(". {hc} % de ta consommation tombe dans tes heures creuses", { hc: Math.round(sim.shares.hc * 100) })}{st.hcWinter?.length ? tr(", plages de chaque saison appliquées à leurs dates") : ""} {tr("({tempoHc} % entre 22 h et 6 h pour Tempo), mesuré sur {curveDays} jours de courbe. Jours Tempo sur la période : {v} bleus, {v2} blancs, {v3} rouges", { tempoHc: Math.round(sim.shares.tempoHc * 100), curveDays: sim.basis.curveDays, v: sim.tempoDays[1], v2: sim.tempoDays[2], v3: sim.tempoDays[3] })}{sim.tempoDays.unknown ? tr(", {unknown} inconnus (comptés bleus)", { unknown: sim.tempoDays.unknown }) : ""}{tr(". Prix : {source}.", { source: st.source })}
      </p>

      <details class="prices">
        <summary>{tr("Modifier les prix (ceux de ta facture)")}</summary>
        <div class="pgrid">
          {#each [[tr("Base"), "base"], [tr("Heures pleines"), "hp"], [tr("Heures creuses"), "hc"]] as [l, key] (key)}
            <label class="field"><span>{l} (€/kWh)</span><input class="input" type="number" step="0.0001" value={st.prices[key as "base"]} onchange={(e) => save({ ...st!, source: tr("Prix saisis"), prices: { ...st!.prices, [key]: Number((e.currentTarget as HTMLInputElement).value) } })} /></label>
          {/each}
          {#each [[1, tr("Tempo bleu")], [2, tr("Tempo blanc")], [3, tr("Tempo rouge")]] as [c, l] (c)}
            {#each ["hc", "hp"] as h (h)}
              <label class="field"><span>{l} {h === "hc" ? tr("creuses") : tr("pleines")}</span><input class="input" type="number" step="0.0001" value={st.prices.tempo[c as 1][h as "hc"]} onchange={(e) => { const t = JSON.parse(JSON.stringify(st!.prices.tempo)); t[c as 1][h as "hc"] = Number((e.currentTarget as HTMLInputElement).value); void save({ ...st!, source: tr("Prix saisis"), prices: { ...st!.prices, tempo: t } }); }} /></label>
            {/each}
          {/each}
          {#each [[tr("Abonnement Base (€/an)"), "subBase"], [tr("Abonnement HP/HC (€/an)"), "subHc"], [tr("Abonnement Tempo (€/an)"), "subTempo"]] as [l, key] (key)}
            <label class="field"><span>{l}</span><input class="input" type="number" step="0.01" value={st.prices[key as "subBase"]} onchange={(e) => save({ ...st!, source: tr("Prix saisis"), prices: { ...st!.prices, [key]: Number((e.currentTarget as HTMLInputElement).value) } })} /></label>
          {/each}
        </div>
      </details>
    {/if}
  {/if}
</section>

<style>
  .pad {
    padding: 18px;
    margin-bottom: 16px;
  }
  .settings {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
    gap: 14px;
    margin-bottom: 16px;
  }
  .set {
    display: grid;
    gap: 6px;
    align-content: start;
  }
  .l {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .hint {
    font-size: 0.8rem;
    color: var(--ink-3);
  }
  .ev {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .km {
    width: 110px;
  }
  .hcs {
    grid-column: 1 / -1;
  }
  .hcs .season {
    max-width: 640px;
  }
  .season {
    display: grid;
    grid-template-columns: 170px 1fr;
    align-items: center;
    gap: 10px;
    font-size: 0.85rem;
    color: var(--ink-2);
  }
  .season span {
    display: grid;
  }
  .season em {
    font-style: normal;
    font-size: 0.75rem;
    color: var(--ink-3);
  }
  .card.mine {
    outline: 2px dashed var(--line-2);
    outline-offset: -2px;
  }
  .mine-tag {
    margin-left: 8px;
    font-size: 0.7rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 99px;
    background: var(--bg-2);
    color: var(--ink-2);
  }
  @media (max-width: 720px) {
    .hcs {
      grid-column: auto;
    }
    .season {
      grid-template-columns: 1fr;
      gap: 4px;
    }
  }
  .row-title {
    margin: 6px 0 10px;
    font-size: 1rem;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 12px;
    margin-bottom: 14px;
  }
  .card {
    display: grid;
    gap: 4px;
    padding: 14px 16px;
    border-radius: var(--r-l);
    border: 1px solid var(--line);
    background: var(--bg-2);
  }
  .card.win {
    border-color: var(--moss);
    background: linear-gradient(160deg, var(--moss-soft), var(--panel));
  }
  .name {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    font-weight: 800;
  }
  .card.win .name {
    color: var(--moss);
  }
  .total {
    font-size: 1.7rem;
    font-weight: 800;
  }
  .total small {
    font-size: 0.5em;
    color: var(--ink-2);
    margin-left: 2px;
  }
  .detail {
    font-size: 0.82rem;
    color: var(--ink-2);
  }
  .diff {
    font-size: 0.88rem;
    font-weight: 700;
  }
  .diff.save {
    color: var(--moss);
  }
  .diff.more {
    color: var(--alert);
  }
  .small {
    font-size: 0.84rem;
    line-height: 1.5;
  }
  .prices summary {
    cursor: pointer;
    font-weight: 700;
    color: var(--ink-2);
    margin-top: 6px;
  }
  .pgrid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 10px;
    margin-top: 10px;
  }
</style>
