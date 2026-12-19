<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ArrowLeft, Copy, Radio, RefreshCw } from "@lucide/svelte";
  import { get, post } from "../lib/api";
  import { ago, dateTime } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";
  import type { AdvancedRow, AdvancedView } from "../lib/types";

  /**
   * Page « Avancé » d'un appareil : tout ce que NeoHome sait de lui, en lecture seule.
   * Le serveur compose les blocs ; ici on les affiche tels quels, sans rien interpréter.
   */
  let { id }: { id: string } = $props();
  const d = $derived(app.devices.find((x) => x.id === id) ?? null);
  let view = $state<AdvancedView | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let busy = $state(false);

  async function load(manual = false) {
    loading = true;
    try {
      view = await get<AdvancedView>(`/api/devices/${id}/advanced`);
      error = null;
      if (manual) toast(tr("Fiche relue"), "ok");
    } catch (e) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void id;
    void load();
  });

  async function copy() {
    if (!view) return;
    try {
      await navigator.clipboard.writeText(view.text);
      toast(tr("Fiche copiée"), "ok");
    } catch {
      toast(tr("Copie impossible : sélectionne le texte à la main."), "error");
    }
  }

  /** Une ligne dont la valeur est un moment (le serveur l'envoie en ISO, avec son heure) : affichée dans la langue de l'appli. */
  const isMoment = (r: AdvancedRow): r is AdvancedRow & { time: number } => r.time !== undefined && /^\d{4}-\d\d-\d\dT/.test(r.value);

  // Outils Z-Wave (ils étaient sous « Avancé » dans la fiche de l'appareil).
  async function action(path: string, ok: string) {
    busy = true;
    try {
      const r = await post<{ alive?: boolean }>(path);
      toast(r.alive === false ? tr("Pas de réponse au ping") : ok, r.alive === false ? "error" : "ok");
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      busy = false;
    }
  }
</script>

<a class="back" href={`#/appareils/${id}`}><ArrowLeft size={18} /> {d?.name ?? tr("Appareil")}</a>

<header class="head">
  <div>
    <h1>{tr("Avancé")}</h1>
    <p class="faint">{tr("Tout ce que NeoHome sait de cet appareil, en lecture seule.")}</p>
  </div>
  <div class="actions">
    <button class="btn small" onclick={() => load(true)} disabled={loading}><RefreshCw /> {tr("Relire")}</button>
    <button class="btn small" onclick={copy} disabled={!view}><Copy /> {tr("Copier pour le support")}</button>
  </div>
</header>

{#if error}
  <p class="muted">{error}</p>
{:else if !view}
  <p class="muted">{tr("Lecture…")}</p>
{:else}
  {#if d?.integration === "zwave" && d.nodeId !== null}
    <div class="tools">
      <button class="btn small" disabled={busy} onclick={() => action(`/api/zwave/nodes/${d.nodeId}/ping`, tr("L'appareil répond ✓"))}><Radio /> {tr("Tester la liaison")}</button>
      <button class="btn small" disabled={busy} onclick={() => action(`/api/devices/${d.id}/refresh`, tr("Valeurs relues"))}><RefreshCw /> {tr("Relire les valeurs")}</button>
      <button class="btn small" disabled={busy} onclick={() => action(`/api/zwave/nodes/${d.nodeId}/reinterview`, tr("Redécouverte lancée"))}>{tr("Redécouvrir l'appareil")}</button>
    </div>
  {/if}

  {#each view.sections as s (s.id)}
    <section>
      <h2 class="section-head">{tr(s.title)}</h2>
      {#if s.note}<p class="faint note">{tr(s.note)}</p>{/if}
      {#if s.rows.length}
        <div class="list">
          {#each s.rows as r, i (s.id + i)}
            <div class="row">
              <div class="grow label" class:mono={s.raw}>{s.raw ? r.label : tr(r.label)}</div>
              <div class="val">
                <b class:mono={r.mono}>{isMoment(r) ? dateTime(r.time) : tr(r.value)}</b>
                {#if r.time || r.detail}<span class="faint sub">{[r.time ? ago(r.time) : "", r.detail ? tr(r.detail) : ""].filter(Boolean).join(" · ")}</span>{/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </section>
  {/each}

  <p class="faint foot">{tr("Avant de coller cette fiche sur un forum public, relis-la : on y trouve le nom de tes pièces et des adresses de ton réseau local. Aucun mot de passe ni clé n'y figure.")}</p>
{/if}

<style>
  .back {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    text-decoration: none;
    color: var(--ink-2);
    font-weight: 600;
    margin-bottom: 14px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 18px;
    flex-wrap: wrap;
  }
  .actions,
  .tools {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .tools {
    margin-bottom: 18px;
  }
  section {
    margin-bottom: 22px;
  }
  .note {
    margin: -4px 0 10px;
    font-size: 13px;
  }
  .row {
    align-items: flex-start;
    gap: 16px;
  }
  .label {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .val {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    text-align: right;
    max-width: 62%;
    min-width: 0;
  }
  .val b {
    overflow-wrap: anywhere;
    font-weight: 600;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
  }
  .sub {
    font-size: 12px;
    margin-top: 2px;
  }
  .foot {
    font-size: 12px;
    max-width: 70ch;
  }
</style>
