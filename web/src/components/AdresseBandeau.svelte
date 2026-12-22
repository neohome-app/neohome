<script lang="ts">
  import { lang, tr } from "../lib/i18n";
  import { MailCheck, RefreshCw } from "@lucide/svelte";
  import { get, post } from "../lib/api";
  import { toast } from "../lib/state.svelte";

  /**
   * Adresse e-mail pas encore confirmée : avant d'allumer l'accès à distance ou de s'abonner, un clic dans
   * l'e-mail de confirmation. Rien ne s'affiche quand elle l'est (ou quand la maison n'a pas de service).
   */
  let { onConfirmed }: { onConfirmed?: () => void } = $props();
  type A = { email: string | null; statut: "confirme" | "attente" | "aucun" | "inconnu" };
  let a = $state<A | null>(null);
  let busy = $state(false);

  async function load() {
    try {
      const was = a?.statut;
      a = await get<A>("/api/abonnement/adresse");
      if (was && was !== "confirme" && a.statut === "confirme") onConfirmed?.();
    } catch {
      /* réservé à l'administrateur */
    }
  }
  $effect(() => {
    void load();
    // En attente du clic : on relit toutes les 20 s, l'adresse passe confirmée sans recharger la page.
    const t = setInterval(() => a?.statut === "attente" && void load(), 20_000);
    return () => clearInterval(t);
  });

  async function send() {
    busy = true;
    try {
      a = await post<A>("/api/abonnement/adresse", { langue: lang });
      toast(a.statut === "confirme" ? tr("Ton adresse est déjà confirmée") : tr("E-mail envoyé : clique sur le lien qu'il contient"), "ok", 6000);
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
</script>

{#if a && (a.statut === "aucun" || a.statut === "attente")}
  <div class="adresse">
    <MailCheck size={22} />
    <div class="grow">
      {#if !a.email}
        <b>{tr("Ton compte n'a pas d'adresse e-mail")}</b>
        <p class="help">{tr("Ajoute-la dans Réglages → Mon compte : il en faut une confirmée pour l'accès à distance et l'abonnement.")}</p>
      {:else if a.statut === "attente"}
        <b>{tr("Confirme ton adresse : regarde tes e-mails")}</b>
        <p class="help">{tr("Un e-mail est parti à {email}. Clique sur le lien qu'il contient (pense aux indésirables), puis reviens ici.", { email: a.email })}</p>
      {:else}
        <b>{tr("Confirme ton adresse e-mail")}</b>
        <p class="help">{tr("Avant d'allumer l'accès à distance ou de t'abonner, NeoHome vérifie que {email} est bien à toi. Elle servira aussi si tu oublies ton mot de passe.", { email: a.email })}</p>
      {/if}
      {#if a.email}
        <div class="btns">
          <button class="btn primary small" disabled={busy} onclick={send}>{a.statut === "attente" ? tr("Renvoyer l'e-mail") : tr("Envoyer l'e-mail de confirmation")}</button>
          {#if a.statut === "attente"}<button class="btn small" disabled={busy} onclick={load}><RefreshCw size={16} /> {tr("J'ai cliqué")}</button>{/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .adresse {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 12px 14px;
    border-radius: var(--radius-m, 14px);
    background: color-mix(in srgb, var(--accent, #ff7a3c) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent, #ff7a3c) 35%, transparent);
  }
  .grow {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 6px;
  }
  .help {
    margin: 0;
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
</style>
