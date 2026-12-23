<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { put } from "../lib/api";
  import { isAdmin, toast } from "../lib/state.svelte";

  export type Law = {
    room: string;
    comfort: number;
    standby: { minPerHour: number; ignitionsPerHour: number; hours: number; measured: boolean };
    perDegree: number;
    flameMin: number;
    hours: number;
    outsideSeen: [number, number];
    table: Array<{ outside: number; minPerHour: number; ignitionsPerHour: number; hoursPerDay: number; extrapolated: boolean }>;
  };
  export type Aquastat = { value: number | null; since: number | null; log: Array<{ at: number; value: number }> };

  let { law, aquastat, onchange }: { law: Law | null; aquastat: Aquastat; onchange?: () => void } = $props();

  const n = (x: number, d = 1) => x.toLocaleString(locale, { maximumFractionDigits: d });
  const day = (t: number) => new Date(t).toLocaleString(locale, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const local = (t: number) => {
    const d = new Date(t - new Date(t).getTimezoneOffset() * 60e3);
    return d.toISOString().slice(0, 16);
  };

  let editing = $state(false);
  let value = $state(6);
  let since = $state(local(Date.now()));
  let saving = $state(false);

  function edit() {
    value = aquastat.value ?? 6;
    since = local(aquastat.since ?? Date.now());
    editing = true;
  }

  async function save() {
    saving = true;
    try {
      await put("/api/boiler/aquastat", { value: Number(value), since: new Date(since).getTime() });
      toast(tr("Thermostat de la chaudière : {Number}. NeoHome réapprend depuis cette date.", { Number: n(Number(value)) }), "ok");
      editing = false;
      onchange?.();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      saving = false;
    }
  }
</script>

<section class="panel pad law">
  <div class="section-head"><h2>{tr("Combien de brûleur selon la météo")}</h2></div>

  <p class="setting">
    {#if aquastat.value !== null && aquastat.since}
      {tr("Thermostat de la chaudière sur")} <b>{n(aquastat.value)}</b> {tr("depuis le {since}", { since: day(aquastat.since) })}
    {:else}
      {tr("Réglage du thermostat de la chaudière non renseigné")}
    {/if}
    {#if isAdmin() && !editing}<button class="btn ghost small" onclick={edit}>{tr("Modifier")}</button>{/if}
  </p>

  {#if editing}
    <div class="form">
      <label class="field"><span>{tr("Thermostat (molette)")}</span><input class="input" type="number" min="0" max="10" step="0.5" bind:value /></label>
      <label class="field"><span>{tr("Depuis")}</span><input class="input" type="datetime-local" bind:value={since} /></label>
      <div class="actions">
        <button class="btn ghost small" onclick={() => (editing = false)} disabled={saving}>{tr("Annuler")}</button>
        <button class="btn primary small" onclick={save} disabled={saving}>{tr("Enregistrer")}</button>
      </div>
    </div>
  {/if}

  {#if law}
    <p class="lead">{tr("Pour tenir")} <b>{n(law.comfort)} °C</b> {tr("({room}) :", { room: tr(law.room) })}</p>
    <table>
      <thead><tr><th>{tr("Dehors")}</th><th>{tr("Brûleur")}</th><th>{tr("Allumages")}</th><th>{tr("Par jour")}</th></tr></thead>
      <tbody>
        {#each law.table as r (r.outside)}
          <tr class:extra={r.extrapolated}>
            <td class="num">{r.outside > 0 ? "+" : ""}{r.outside} °C{r.extrapolated ? " *" : ""}</td>
            <td class="num">{n(r.minPerHour, 0)} min/h</td>
            <td class="num">{n(r.ignitionsPerHour, 0)} /h</td>
            <td class="num">{n(r.hoursPerDay)} h</td>
          </tr>
        {/each}
      </tbody>
    </table>
    <p class="standby">
      {tr("Vannes fermées, la chaudière brûle quand même")} <b>{n(law.standby.minPerHour)} min/h</b> {tr("({ignitionsPerHour} allumages) pour rester chaude, soit", { ignitionsPerHour: n(law.standby.ignitionsPerHour) })}
      <b>{tr("{v} h par jour", { v: n((law.standby.minPerHour * 24) / 60) })}</b>.
    </p>
    <p class="faint small">
      {tr("Une flamme dure {flameMin} min. Chaque degré de moins dehors ajoute {perDegree} min de brûleur par heure. Appris sur {hours} h au chaud, avec {outsideSeen} à {outsideSeen2} °C dehors", { flameMin: n(law.flameMin), perDegree: n(law.perDegree, 2), hours: law.hours, outsideSeen: n(law.outsideSeen[0]), outsideSeen2: n(law.outsideSeen[1]) })}{law.table.some((r) => r.extrapolated) ? tr(" ; * pas encore observé, à confirmer par temps froid") : ""}.
    </p>
  {:else}
    <p class="faint">{tr("Pas encore assez de mesures depuis le dernier réglage du thermostat : il faut au moins une journée au chaud et une nuit.")}</p>
  {/if}
</section>

<style>
  .law {
    display: grid;
    gap: 10px;
  }
  .setting {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin: 0;
  }
  .form {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    align-items: end;
  }
  .actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .lead,
  .standby {
    margin: 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    text-align: left;
    font-weight: 500;
    color: var(--ink-3);
    font-size: 0.85rem;
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
  }
  td {
    padding: 8px;
    border-bottom: 1px solid var(--line);
    font-size: 1.05rem;
  }
  tr.extra td {
    color: var(--ink-3);
  }
</style>
