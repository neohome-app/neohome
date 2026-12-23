<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Bell, Trash2 } from "@lucide/svelte";
  import { del, get, post } from "../lib/api";
  import { dateTime } from "../lib/format";
  import { loadHome, toast } from "../lib/state.svelte";
  import type { Notification } from "../lib/types";

  let list = $state<Notification[]>([]);
  $effect(() => {
    get<Notification[]>("/api/notifications").then((l) => (list = l));
    post("/api/notifications/read").then(loadHome);
  });
  async function test() {
    const r = await post<{ delivered: boolean; error?: string; push?: { sent: number }; webhook?: { delivered: boolean } }>("/api/notifications/test");
    const to = [r.push?.sent ? tr("{sent} téléphone{v}", { sent: r.push.sent, v: r.push.sent > 1 ? "s" : "" }) : "", r.webhook?.delivered ? tr("le workflow") : ""].filter(Boolean).join(tr(" et "));
    toast(r.delivered ? tr("Alerte de test envoyée à {to}", { to }) : r.error ? tr("Envoi impossible : {error}", { error: r.error }) : tr("Alerte de test enregistrée (aucun téléphone abonné, aucun workflow réglé)"), r.error && !r.delivered ? "error" : "ok");
    list = await get<Notification[]>("/api/notifications");
  }

  /** « Envoyée à 2 téléphones », « Aucun téléphone abonné »… : où l'alerte est vraiment partie. */
  function sentTo(d: NonNullable<Notification["delivery"]>): string {
    const phones = d.phones
      ? tr("Envoyée à {sent} téléphone{v}", { sent: d.phones, v: d.phones > 1 ? "s" : "" })
      : d.subscribed
        ? tr("Aucun téléphone joint")
        : tr("Aucun téléphone abonné");
    return d.webhook ? `${phones} · ${tr("workflow prévenu")}` : phones;
  }

  // Corbeille : efface toutes les alertes, après confirmation
  let confirmPurge = $state(false);
  let busy = $state(false);
  async function purge() {
    busy = true;
    try {
      const r = await del<{ removed: number }>("/api/notifications");
      list = [];
      confirmPurge = false;
      toast(tr("{removed} alerte{v} effacée{v2}", { removed: r.removed, v: r.removed > 1 ? "s" : "", v2: r.removed > 1 ? "s" : "" }), "ok");
      void loadHome();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = false;
    }
  }
</script>

<header class="head">
  <h1>{tr("Alertes")}</h1>
  <div class="actions">
    <button class="btn small" onclick={test}><Bell /> {tr("Envoyer une alerte de test")}</button>
    {#if list.length}
      <button class="btn small ghost trash" onclick={() => (confirmPurge = true)} aria-label={tr("Effacer toutes les alertes")} title={tr("Effacer toutes les alertes")}><Trash2 size={18} /></button>
    {/if}
  </div>
</header>
{#if confirmPurge && list.length}
  <div class="panel confirm" role="alertdialog" aria-label={tr("Confirmer l'effacement")}>
    <span>{tr("Effacer")} {list.length > 1 ? tr("les {length} alertes", { length: list.length }) : tr("l'alerte")} {tr("? C'est définitif.")}</span>
    <button class="btn small danger" disabled={busy} onclick={purge}><Trash2 size={16} /> {tr("Oui, tout effacer")}</button>
    <button class="btn small ghost" disabled={busy} onclick={() => (confirmPurge = false)}>{tr("Annuler")}</button>
  </div>
{/if}
{#if list.length}
  <div class="list">
    {#each list as n (n.at + n.title + n.message)}
      <div class="row"><div class="grow"><div class="title">{n.title}</div><div class="sub">{n.message}</div>{#if n.delivery}<div class="faint sent">{sentTo(n.delivery)}</div>{/if}</div><span class="faint t">{dateTime(n.at)}</span></div>
    {/each}
  </div>
{:else}
  <p class="muted">{tr("Aucune alerte pour l'instant. Les scénarios qui contiennent « M'alerter » écrivent ici, et sur les téléphones abonnés (Réglages → Sur ce téléphone).")}</p>
{/if}

<style>
  .sent {
    font-size: 12px;
    margin-top: 4px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 18px;
    flex-wrap: wrap;
  }
  .actions {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .trash {
    padding: 6px 9px;
  }
  .trash:hover {
    color: var(--alert);
    border-color: var(--alert);
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    margin-bottom: 14px;
    border-color: var(--alert);
  }
  .confirm span {
    flex: 1;
    min-width: 200px;
    font-weight: 600;
  }
  .t {
    font-size: 0.84rem;
    white-space: nowrap;
  }
</style>
