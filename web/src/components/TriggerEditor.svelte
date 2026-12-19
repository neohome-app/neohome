<script lang="ts">
  import { tr } from "../lib/i18n";
  import { DAYS, HOUSE_MODES, TEMPO, pressLabel, type Catalog, type CatalogSource, type HouseModeId, type Trigger } from "../lib/automation";

  let { trigger = $bindable(), cat }: { trigger: Trigger; cat: Catalog | null } = $props();

  const src = (deviceId: string): CatalogSource | undefined => cat?.sources.find((s) => s.deviceId === deviceId);
  const numericSources = $derived((cat?.sources ?? []).filter((s) => s.keys.some((k) => k.type === "number")));
  const buttonSources = $derived((cat?.sources ?? []).filter((s) => s.buttons?.length));
  const toggleDay = (days: number[], d: number) => (days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort());
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  function setType(t: Trigger["type"]) {
    if (t === "threshold") trigger = { type: "threshold", deviceId: "outside", key: "temperature", op: "below", value: 5, hysteresis: 0.5 };
    else if (t === "state") trigger = { type: "state", deviceId: "boiler", key: "health", to: "no-heat" };
    else if (t === "sun") trigger = { type: "sun", event: "sunset", offset: 0, days: [1, 2, 3, 4, 5, 6, 7] };
    else if (t === "tempo") trigger = { type: "tempo", colors: [3], at: "20:00" };
    else if (t === "mode") trigger = { type: "mode", to: ["away"] };
    else if (t === "button") trigger = { type: "button", deviceId: buttonSources[0]?.deviceId ?? "", action: buttonSources[0]?.buttons?.includes("single") ? "single" : null };
    else trigger = { type: "time", at: "07:00", days: [1, 2, 3, 4, 5, 6, 7] };
  }
  function firstKey(deviceId: string, numeric = false) {
    const s = src(deviceId);
    return (numeric ? s?.keys.find((k) => k.type === "number") : s?.keys[0])?.key ?? "temperature";
  }
  function coerce(v: string, deviceId: string, key: string): string | number | boolean {
    const k = src(deviceId)?.keys.find((x) => x.key === key);
    if (k?.type === "boolean") return v === "true";
    if (k?.type === "number" && v !== "" && !Number.isNaN(Number(v))) return Number(v);
    return v;
  }
  const TYPES: Array<[Trigger["type"], string]> = [
    ["threshold", tr("Une valeur passe un seuil")],
    ["state", tr("Un état change")],
    ["time", tr("À heure fixe")],
    ["sun", tr("Soleil")],
    ["tempo", tr("Tempo du lendemain")],
    ["mode", tr("Mode de la maison")],
    ["button", tr("Appui sur un bouton")],
  ];
</script>

<div class="types">
  {#each TYPES as [t, l] (t)}
    <button class="chip" aria-pressed={trigger.type === t} onclick={() => setType(t)}>{l}</button>
  {/each}
</div>
{#if trigger.type === "threshold"}
  {@const t = trigger}
  <div class="fields">
    <label class="field"><span>{tr("Appareil")}</span><select class="input" bind:value={t.deviceId} onchange={() => (t.key = firstKey(t.deviceId, true))}>{#each numericSources as s (s.deviceId)}<option value={s.deviceId}>{s.name} · {s.room}</option>{/each}</select></label>
    <label class="field"><span>{tr("Valeur")}</span><select class="input" bind:value={t.key}>{#each src(t.deviceId)?.keys.filter((k) => k.type === "number") ?? [] as k (k.key)}<option value={k.key}>{k.label}</option>{/each}</select></label>
    <label class="field"><span>{tr("Passe")}</span><select class="input" bind:value={t.op}><option value="below">{tr("sous")}</option><option value="above">{tr("au-dessus de")}</option></select></label>
    <label class="field"><span>{tr("Seuil")} {src(t.deviceId)?.keys.find((k) => k.key === t.key)?.unit ?? ""}</span><input class="input" type="number" step="0.5" bind:value={t.value} /></label>
  </div>
  <p class="help">{tr("Se déclenche une fois au passage du seuil, puis attend que la valeur repasse de l'autre côté (à {hysteresis} près) avant de pouvoir recommencer.", { hysteresis: t.hysteresis })}</p>
{:else if trigger.type === "state"}
  {@const t = trigger}
  {@const k = src(t.deviceId)?.keys.find((x) => x.key === t.key)}
  <div class="fields">
    <label class="field"><span>{tr("Appareil")}</span><select class="input" bind:value={t.deviceId} onchange={() => (t.key = firstKey(t.deviceId))}>{#each cat?.sources ?? [] as s (s.deviceId)}<option value={s.deviceId}>{s.name} · {s.room}</option>{/each}</select></label>
    <label class="field"><span>{tr("Valeur")}</span><select class="input" bind:value={t.key}>{#each src(t.deviceId)?.keys ?? [] as kk (kk.key)}<option value={kk.key}>{kk.label}</option>{/each}</select></label>
    <label class="field"><span>{tr("Devient")}</span>
      {#if k?.states}
        <select class="input" value={String(Array.isArray(t.to) ? t.to[0] : t.to)} onchange={(e) => (t.to = coerce(e.currentTarget.value, t.deviceId, t.key))}>{#each Object.entries(k.states) as [v, l] (v)}<option value={v}>{l}</option>{/each}</select>
      {:else if k?.type === "boolean"}
        <select class="input" value={String(t.to)} onchange={(e) => (t.to = e.currentTarget.value === "true")}><option value="true">{tr("oui")}</option><option value="false">{tr("non")}</option></select>
      {:else}
        <input class="input" value={String(t.to)} onchange={(e) => (t.to = coerce(e.currentTarget.value, t.deviceId, t.key))} />
      {/if}
    </label>
  </div>
{:else if trigger.type === "sun"}
  {@const t = trigger}
  <div class="fields">
    <label class="field"><span>{tr("Moment")}</span><select class="input" bind:value={t.event}><option value="sunrise">{tr("Lever du soleil")}</option><option value="sunset">{tr("Coucher du soleil")}</option></select></label>
    <label class="field"><span>{tr("Décalage (minutes, négatif = avant)")}</span><input class="input" type="number" step="5" min="-240" max="240" bind:value={t.offset} /></label>
    <div class="field"><span>{tr("Jours")}</span><div class="days">{#each DAYS as d, i (d)}<button class="day" aria-pressed={t.days.includes(i + 1)} onclick={() => (t.days = toggleDay(t.days, i + 1))}>{d}</button>{/each}</div></div>
  </div>
{:else if trigger.type === "tempo"}
  {@const t = trigger}
  <div class="fields">
    <div class="field"><span>{tr("Si demain est un jour")}</span><div class="days">{#each [1, 2, 3] as c (c)}<button class="day tempo t{c}" aria-pressed={t.colors.includes(c as 1)} onclick={() => (t.colors = toggle(t.colors, c as 1 | 2 | 3))}>{TEMPO[c as 1]}</button>{/each}</div></div>
    <label class="field"><span>{tr("Vérifié chaque jour à")}</span><input class="input" type="time" bind:value={t.at} /></label>
  </div>
  <p class="help">{tr("EDF annonce la couleur du lendemain vers 11 h : choisis une heure dans l'après-midi ou le soir.")}</p>
{:else if trigger.type === "button"}
  {@const t = trigger}
  {#if buttonSources.length}
    <div class="fields">
      <label class="field"><span>{tr("Bouton")}</span><select class="input" bind:value={t.deviceId} onchange={() => (t.action = null)}>{#each buttonSources as s (s.deviceId)}<option value={s.deviceId}>{s.name} · {s.room}</option>{/each}</select></label>
      <label class="field"><span>{tr("Appui")}</span><select class="input" value={t.action ?? ""} onchange={(e) => (t.action = e.currentTarget.value || null)}><option value="">{pressLabel(null)}</option>{#each src(t.deviceId)?.buttons ?? [] as b (b)}<option value={b}>{pressLabel(b)}</option>{/each}</select></label>
    </div>
    <p class="help">{tr("Chaque appui lance le scénario, sans attendre la pause minimale. Le bouton passe par NeoHome : si le serveur est arrêté, il ne fait rien.")}</p>
  {:else}
    <p class="help">{tr("Aucun bouton sans fil dans la maison pour l'instant. Ajoute-en un (Ajouter un appareil), puis reviens ici.")}</p>
  {/if}
{:else if trigger.type === "mode"}
  {@const t = trigger}
  <div class="field"><span>{tr("Quand la maison passe en")}</span><div class="days">{#each Object.entries(HOUSE_MODES) as [m, l] (m)}<button class="day" aria-pressed={t.to.includes(m as HouseModeId)} onclick={() => (t.to = toggle(t.to, m as HouseModeId))}>{l}</button>{/each}</div></div>
{:else}
  {@const t = trigger}
  <div class="fields">
    <label class="field"><span>{tr("Heure")}</span><input class="input" type="time" bind:value={t.at} /></label>
    <div class="field"><span>{tr("Jours")}</span><div class="days">{#each DAYS as d, i (d)}<button class="day" aria-pressed={t.days.includes(i + 1)} onclick={() => (t.days = toggleDay(t.days, i + 1))}>{d}</button>{/each}</div></div>
  </div>
{/if}

<style>
  .types,
  .days {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip,
  .day {
    border: 1px solid var(--line-2);
    background: var(--panel);
    color: var(--ink);
    border-radius: 999px;
    padding: 6px 13px;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .chip[aria-pressed="true"],
  .day[aria-pressed="true"] {
    background: var(--kc, var(--glacier));
    border-color: var(--kc, var(--glacier));
    color: #fff;
  }
  .day {
    min-width: 48px;
  }
  .tempo.t1[aria-pressed="true"] {
    background: #2f6fea;
    border-color: #2f6fea;
  }
  .tempo.t2[aria-pressed="true"] {
    background: #e9edf2;
    border-color: #c9d1db;
    color: #1b2430;
  }
  .tempo.t3[aria-pressed="true"] {
    background: var(--alert);
    border-color: var(--alert);
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 10px;
    margin-top: 10px;
  }
</style>
