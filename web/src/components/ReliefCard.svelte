<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Waves } from "@lucide/svelte";
  import { get, put } from "../lib/api";
  import { app, isAdmin, toast } from "../lib/state.svelte";

  /** Radiateur de décharge : la tête qui s'ouvre quand toutes les autres sont fermées, chaudière allumée. */
  type Relief = {
    deviceId: string | null;
    phase: "idle" | "opening" | "open" | "blocked";
    active: string | null;
    parked: string | null;
    boilerOn: boolean | null;
    text: string;
    candidates: Array<{ id: string; name: string; room: string; battery: number | null }>;
  };
  let r = $state<Relief | null>(null);
  let saving = $state(false);

  $effect(() => {
    void app.tick;
    get<Relief | null>("/api/heating/relief")
      .then((x) => (r = x))
      .catch(() => {});
  });

  async function choose(id: string) {
    saving = true;
    try {
      r = await put<Relief>("/api/heating/relief", { deviceId: id || null });
      const name = r.candidates.find((c) => c.id === r!.deviceId)?.name;
      toast(name ? tr("Radiateur de décharge : {name}", { name }) : tr("Radiateur de décharge désactivé"), "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      saving = false;
    }
  }
</script>

{#if r && r.candidates.length}
  <section class="panel relief">
    <h2><Waves size={18} /> {tr("Radiateur de décharge")}</h2>
    <label class="field">
      <span>{tr("S'ouvre quand toutes les autres vannes sont fermées")}</span>
      <select class="input" value={r.deviceId ?? ""} disabled={saving || !isAdmin()} onchange={(e) => choose(e.currentTarget.value)}>
        <option value="">{tr("Aucun")}</option>
        {#each r.candidates as c (c.id)}
          <option value={c.id}>{c.name}{c.room ? ` · ${c.room}` : ""}{c.battery !== null ? tr(" · pile {battery} %", { battery: Math.round(c.battery) }) : ""}</option>
        {/each}
      </select>
    </label>
    <p class="state" class:on={r.phase === "open" || r.phase === "opening"} class:bad={r.phase === "blocked"}>{r.text}</p>
  </section>
{/if}

<style>
  .relief {
    display: grid;
    gap: 12px;
    align-content: start;
    padding: 18px;
    margin-bottom: 16px;
  }
  h2 {
    display: inline-flex;
    gap: 8px;
    align-items: center;
  }
  .state {
    margin: 0;
    color: var(--ink-2);
    font-size: 0.92rem;
  }
  .state.on {
    color: var(--ink);
    font-weight: 600;
  }
  .state.bad {
    color: var(--alert);
    font-weight: 600;
  }
</style>
