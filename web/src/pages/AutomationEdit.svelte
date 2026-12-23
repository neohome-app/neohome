<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ArrowLeft, Plus, Trash, X } from "@lucide/svelte";
  import ActionsEditor from "../components/ActionsEditor.svelte";
  import ConditionsEditor from "../components/ConditionsEditor.svelte";
  import AutoFlow from "../components/AutoFlow.svelte";
  import Toggle from "../components/Toggle.svelte";
  import TriggerEditor from "../components/TriggerEditor.svelte";
  import { del, get, post, put } from "../lib/api";
  import { type Automation, type Catalog } from "../lib/automation";
  import { go } from "../lib/router.svelte";
  import { toast } from "../lib/state.svelte";

  let { id }: { id: string } = $props();
  const isNew = $derived(id === "nouveau");
  let cat = $state<Catalog | null>(null);
  let draft = $state<Omit<Automation, "id" | "lastRunAt" | "lastStatus">>({
    name: "",
    description: "",
    enabled: true,
    trigger: { type: "threshold", deviceId: "outside", key: "temperature", op: "below", value: 5, hysteresis: 0.5 },
    extraTriggers: [],
    conditions: [],
    match: "all",
    actions: [],
    elseActions: [],
    cooldownMinutes: 5,
  });
  let saving = $state(false);
  let confirmDelete = $state(false);
  let showElse = $state(false);
  let expert = $state(false);
  let jsonText = $state("");
  let jsonError = $state<string | null>(null);
  function openExpert() {
    jsonText = JSON.stringify({ ...draft, elseActions: showElse ? draft.elseActions : [] }, null, 2);
    jsonError = null;
    expert = true;
  }
  function applyJson() {
    try {
      const v = JSON.parse(jsonText);
      if (!v || typeof v !== "object" || !v.trigger || !Array.isArray(v.actions)) throw new Error(tr("Il faut au moins « trigger » et « actions »"));
      draft = { ...draft, ...v, extraTriggers: v.extraTriggers ?? [], conditions: v.conditions ?? [], elseActions: v.elseActions ?? [], match: v.match ?? "all" };
      showElse = draft.elseActions.length > 0;
      expert = false;
      toast(tr("Texte appliqué : vérifie puis enregistre"), "ok");
    } catch (e) {
      jsonError = (e as Error).message;
    }
  }

  $effect(() => {
    get<Catalog>("/api/automations/catalog").then((c) => (cat = c));
    if (id !== "nouveau")
      get<Automation[]>("/api/automations").then((all) => {
        const a = all.find((x) => x.id === id);
        if (a) {
          draft = { name: a.name, description: a.description, enabled: a.enabled, trigger: a.trigger, extraTriggers: a.extraTriggers ?? [], conditions: a.conditions, match: a.match ?? "all", actions: a.actions, elseActions: a.elseActions ?? [], cooldownMinutes: a.cooldownMinutes };
          showElse = (a.elseActions ?? []).length > 0;
        }
      });
  });

  async function save() {
    if (!draft.name.trim()) return toast(tr("Donne un nom au scénario"), "error");
    if (!draft.actions.length) return toast(tr("Ajoute au moins une action"), "error");
    saving = true;
    try {
      const body = { ...draft, elseActions: showElse ? draft.elseActions : [] };
      if (isNew) await post("/api/automations", body);
      else await put(`/api/automations/${id}`, body);
      toast(tr("Scénario enregistré"), "ok");
      go("/automatismes");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      saving = false;
    }
  }
  async function remove() {
    if (!confirmDelete) return (confirmDelete = true);
    await del(`/api/automations/${id}`);
    toast(tr("Scénario supprimé"), "ok");
    go("/automatismes");
  }
</script>

<a class="back" href="#/automatismes"><ArrowLeft size={18} /> {tr("Automatismes")}</a>
<header class="head">
  <input class="title-input" bind:value={draft.name} placeholder={tr("Nom du scénario")} aria-label={tr("Nom du scénario")} maxlength="80" />
  <Toggle label={tr("Scénario actif")} checked={draft.enabled} onchange={(v) => (draft.enabled = v)} />
</header>
<div class="preview"><AutoFlow a={draft} {cat} {showElse} /></div>

<section class="block when">
  <h2><span class="k">{tr("Quand")}</span> {tr("le déclencheur")}</h2>
  <TriggerEditor bind:trigger={draft.trigger} {cat} />
  {#each draft.extraTriggers as _, i (i)}
    <div class="item col">
      <div class="or"><b>{tr("ou quand")}</b><button class="btn ghost small" onclick={() => draft.extraTriggers.splice(i, 1)} aria-label={tr("Retirer ce déclencheur")}><X /></button></div>
      <TriggerEditor bind:trigger={draft.extraTriggers[i]!} {cat} />
    </div>
  {/each}
  {#if draft.extraTriggers.length < 5}
    <div class="adds"><button class="btn small" onclick={() => draft.extraTriggers.push({ type: "time", at: "07:00", days: [1, 2, 3, 4, 5, 6, 7] })}><Plus /> {tr("Ou quand…")}</button></div>
  {/if}
</section>

<section class="block if">
  <h2><span class="k">{tr("Si")}</span> {tr("les conditions")} <small>{tr("facultatif")}</small></h2>
  <ConditionsEditor bind:conditions={draft.conditions} bind:match={draft.match} {cat} />
</section>

<section class="block then">
  <h2><span class="k">{tr("Alors")}</span> {tr("les actions, dans l'ordre")}</h2>
  <ActionsEditor bind:actions={draft.actions} {cat} />
  {#if [...draft.actions, ...draft.elseActions].some((a) => a.type === "notify")}<p class="help">{tr("Dans un message,")} {"{value}"} {tr("est remplacé par la valeur qui a déclenché le scénario.")}</p>{/if}
</section>

{#if draft.conditions.length}
  <section class="block else">
    <h2><span class="k">{tr("Sinon")}</span> {tr("si les conditions ne sont pas remplies")} <small>{tr("facultatif")}</small></h2>
    {#if showElse}
      <ActionsEditor bind:actions={draft.elseActions} {cat} />
      <div class="adds"><button class="btn ghost small" onclick={() => ((showElse = false), (draft.elseActions = []))}><X /> {tr("Retirer le « sinon »")}</button></div>
    {:else}
      <div class="adds"><button class="btn small" onclick={() => (showElse = true)}><Plus /> {tr("Ajouter un « sinon »")}</button></div>
    {/if}
  </section>
{/if}

<section class="block opts">
  <div class="expert">
    {#if expert}
      <p class="help">{tr("Mode expert : le scénario complet en texte (JSON). NeoHome vérifie tout à l'enregistrement.")}</p>
      <textarea class="input code" rows="16" bind:value={jsonText} spellcheck="false"></textarea>
      {#if jsonError}<p class="err">⚠ {jsonError}</p>{/if}
      <div class="adds"><button class="btn small" onclick={() => (expert = false)}>{tr("Fermer")}</button><button class="btn small primary" onclick={applyJson}>{tr("Appliquer le texte")}</button></div>
    {:else}
      <button class="btn ghost small" onclick={openExpert}>{"{ }"} {tr("Voir et modifier en texte (mode expert)")}</button>
    {/if}
  </div>
  <label class="field small"><span>{tr("Pause minimale entre deux déclenchements (minutes)")}</span><input class="input" type="number" min="0" max="1440" bind:value={draft.cooldownMinutes} /></label>
  <label class="field"><span>{tr("Description (facultatif)")}</span><input class="input" bind:value={draft.description} maxlength="300" /></label>
</section>

<div class="bar">
  {#if !isNew}<button class="btn danger" class:confirm={confirmDelete} onclick={remove}><Trash /> {confirmDelete ? tr("Confirmer la suppression") : tr("Supprimer")}</button>{/if}
  <span class="sp"></span>
  <a class="btn" href="#/automatismes">{tr("Annuler")}</a>
  <button class="btn primary" disabled={saving} onclick={save}>{isNew ? tr("Créer le scénario") : tr("Enregistrer")}</button>
</div>

<style>
  .back {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    text-decoration: none;
    color: var(--ink-2);
    font-weight: 700;
    margin-bottom: 14px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 8px;
  }
  .title-input {
    flex: 1;
    font: 700 clamp(1.5rem, 3vw, 2rem) var(--display);
    letter-spacing: -0.02em;
    border: 0;
    border-bottom: 2px dashed var(--line-2);
    background: transparent;
    color: var(--ink);
    padding: 4px 0;
    min-width: 0;
  }
  .title-input:focus {
    outline: none;
    border-bottom-color: var(--focus);
  }
  .preview {
    max-width: 1100px;
    margin: 10px 0 22px;
  }
  .block {
    border-left: 4px solid var(--kc);
    background: var(--panel);
    border-radius: 0 var(--r-m) var(--r-m) 0;
    padding: 16px 18px;
    margin-bottom: 14px;
    display: grid;
    gap: 12px;
  }
  .when {
    --kc: var(--glacier);
  }
  .if {
    --kc: var(--amber);
  }
  .then {
    --kc: var(--moss);
  }
  .else {
    --kc: var(--ember);
  }
  .item.col {
    flex-direction: column;
    align-items: stretch;
  }
  .or {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: var(--glacier);
  }
  .code {
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
    font-size: 0.85rem;
  }
  .err {
    color: var(--alert);
  }
  .expert {
    display: grid;
    gap: 8px;
  }
  .opts {
    --kc: var(--line-2);
  }
  .block h2 {
    display: flex;
    gap: 10px;
    align-items: center;
    font-size: 1.05rem;
  }
  .block h2 small {
    color: var(--ink-3);
    font: 400 0.88rem var(--body);
  }
  .k {
    font: 700 0.82rem var(--body);
    padding: 3px 10px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--kc) 16%, transparent);
    color: var(--kc);
  }
  .adds {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .item {
    display: flex;
    gap: 8px;
    align-items: flex-end;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    background: var(--panel-2);
  }
  .small {
    max-width: 360px;
  }
  .bar {
    position: sticky;
    bottom: 0;
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 14px 0;
    background: linear-gradient(transparent, var(--bg) 30%);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    flex-wrap: wrap;
  }
  .sp {
    flex: 1;
  }
  @media (max-width: 899px) {
    .bar {
      bottom: calc(64px + env(safe-area-inset-bottom));
    }
  }
</style>
