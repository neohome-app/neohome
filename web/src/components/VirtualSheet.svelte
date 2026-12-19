<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Calculator, ToggleLeft } from "@lucide/svelte";
  import ExprInput from "./ExprInput.svelte";
  import Sheet from "./Sheet.svelte";
  import { get, post } from "../lib/api";
  import type { Catalog } from "../lib/automation";
  import { app, loadAll, toast } from "../lib/state.svelte";

  let { open = $bindable(false) }: { open?: boolean } = $props();
  let cat = $state<Catalog | null>(null);
  let form = $state({ type: "calc" as "calc" | "switch", name: "", room: "", expr: "", unit: "°C", label: tr("Valeur") });
  let busy = $state(false);

  $effect(() => {
    if (!open) return;
    void get<Catalog>("/api/automations/catalog").then((c) => {
      cat = c;
      if (!form.room) form.room = c.rooms[0]?.id ?? "";
    });
  });

  async function save() {
    busy = true;
    try {
      const body = form.type === "switch" ? { type: "switch", name: form.name, room: form.room } : { type: "calc", name: form.name, room: form.room, expr: form.expr, unit: form.unit, label: form.label };
      await post("/api/virtual", body);
      toast(tr("Appareil virtuel créé"), "ok");
      open = false;
      form = { type: "calc", name: "", room: form.room, expr: "", unit: "°C", label: tr("Valeur") };
      await loadAll();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
  void app;
</script>

<Sheet bind:open title={tr("Appareil virtuel")} wide>
  <form class="form" onsubmit={(e) => (e.preventDefault(), void save())}>
    <p class="help">{tr("Un appareil sans matériel : une valeur calculée à partir d'autres appareils, ou un interrupteur à basculer à la main ou par scénario (mode invités, vacances…).")}</p>
    <div class="types">
      <button type="button" class="type" aria-pressed={form.type === "calc"} onclick={() => (form.type = "calc")}><Calculator size={18} /> {tr("Calcul")}</button>
      <button type="button" class="type" aria-pressed={form.type === "switch"} onclick={() => (form.type = "switch")}><ToggleLeft size={18} /> {tr("Interrupteur")}</button>
    </div>
    <div class="grid">
      <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={form.name} required maxlength="60" placeholder={form.type === "calc" ? tr("ex. Moyenne de l'étage") : tr("ex. Mode invités")} /></label>
      <label class="field"><span>{tr("Pièce")}</span><select class="input" bind:value={form.room}>{#each cat?.rooms ?? [] as r (r.id)}<option value={r.id}>{r.name}</option>{/each}</select></label>
    </div>
    {#if form.type === "calc"}
      <div class="field"><span>{tr("Calcul")}</span><ExprInput bind:value={form.expr} {cat} /></div>
      <div class="grid">
        <label class="field"><span>{tr("Nom de la valeur")}</span><input class="input" bind:value={form.label} maxlength="40" /></label>
        <label class="field"><span>{tr("Unité")}</span><input class="input" bind:value={form.unit} maxlength="10" /></label>
      </div>
    {/if}
    <button class="btn primary" type="submit" disabled={busy || !form.name.trim() || (form.type === "calc" && !form.expr.trim())}>{tr("Créer")}</button>
  </form>
</Sheet>

<style>
  .form {
    display: grid;
    gap: 14px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px;
  }
  .types {
    display: flex;
    gap: 8px;
  }
  .type {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    padding: 8px 14px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink-2);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .type[aria-pressed="true"] {
    background: var(--ink);
    color: var(--panel-solid, var(--panel));
    border-color: var(--ink);
  }
</style>
