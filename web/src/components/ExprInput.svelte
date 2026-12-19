<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { post } from "../lib/api";
  import type { Catalog } from "../lib/automation";

  let { value = $bindable(""), cat }: { value: string; cat: Catalog | null } = $props();
  let result = $state<{ ok: boolean; value?: unknown; error?: string } | null>(null);
  let pick = $state("");
  let area: HTMLTextAreaElement;
  let timer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    const v = value;
    if (timer) clearTimeout(timer);
    if (!v.trim()) return void (result = null);
    timer = setTimeout(async () => {
      try {
        result = await post<{ ok: boolean; value?: unknown; error?: string }>("/api/expr/test", { expr: v });
      } catch (e) {
        result = { ok: false, error: (e as Error).message };
      }
    }, 400);
  });

  function insert(ref: string) {
    if (!ref) return;
    const s = area?.selectionStart ?? value.length;
    const e = area?.selectionEnd ?? value.length;
    value = `${value.slice(0, s)}{${ref}}${value.slice(e)}`;
    pick = "";
    queueMicrotask(() => area?.focus());
  }
  const show = (v: unknown) => (v === null || v === undefined ? tr("inconnu (une valeur manque)") : typeof v === "boolean" ? (v ? "vrai" : tr("faux")) : typeof v === "number" ? v.toLocaleString(locale, { maximumFractionDigits: 2 }) : String(v));
</script>

<div class="expr">
  <textarea class="input code" rows="2" bind:this={area} bind:value placeholder={"ex. moyenne({trv-salon.temperature}, {trv-cuisine.temperature}) < 18"} spellcheck="false"></textarea>
  <div class="tools">
    <select class="input" bind:value={pick} onchange={() => insert(pick)} aria-label={tr("Insérer une valeur d'appareil")}>
      <option value="">{tr("+ Insérer une valeur…")}</option>
      {#each cat?.sources ?? [] as s (s.deviceId)}
        <optgroup label="{s.name} · {s.room}">
          {#each s.keys as k (k.key)}<option value="{s.deviceId}.{k.key}">{k.label}</option>{/each}
        </optgroup>
      {/each}
    </select>
    {#if result}
      <span class="res" class:bad={!result.ok}>{result.ok ? `= ${show(result.value)}` : `⚠ ${result.error}`}</span>
    {/if}
  </div>
  <details class="help">
    <summary>{tr("Ce qu'on peut écrire")}</summary>
    <p>{tr("Valeurs :")} <code>{tr("{appareil.clé}")}</code>{tr(", nombres (")}<code>21.5</code>), <code>"texte"</code>, <code>vrai</code>/<code>{tr("faux")}</code>{tr(". Calculs :")} <code>+ - * /</code>{tr(". Comparaisons :")} <code>&lt; &lt;= &gt; &gt;= == !=</code>{tr(". Logique :")} <code>et</code>, <code>ou</code>, <code>{tr("non")}</code>.</p>
    <p>{tr("Fonctions :")} <code>moyenne(…)</code>, <code>min(…)</code>, <code>max(…)</code>, <code>somme(…)</code>, <code>{tr("arrondi(x, 1)")}</code>, <code>abs(x)</code>, <code>{tr("si(condition, a, b)")}</code>, <code>{tr("entre(x, 18, 20)")}</code>, <code>tendance({"{…}"}, 60)</code> {tr("(évolution sur 60 min),")} <code>age({"{…}"})</code> {tr("(minutes depuis la dernière valeur).")}</p>
  </details>
</div>

<style>
  .expr {
    display: grid;
    gap: 8px;
    width: 100%;
  }
  .code {
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
    font-size: 0.9rem;
    resize: vertical;
  }
  .tools {
    display: flex;
    gap: 10px;
    align-items: center;
    flex-wrap: wrap;
  }
  .tools select {
    width: auto;
    max-width: 320px;
  }
  .res {
    font-weight: 700;
    color: var(--moss);
  }
  .res.bad {
    color: var(--alert);
    font-weight: 600;
  }
  .help summary {
    cursor: pointer;
  }
  .help code {
    background: var(--bg-2);
    padding: 1px 5px;
    border-radius: 5px;
  }
</style>
