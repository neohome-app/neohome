<script lang="ts">
  import { lang, locale, tr } from "../lib/i18n";
  import { Bell, CloudUpload, ExternalLink, Globe, RefreshCw } from "@lucide/svelte";
  import { get, post } from "../lib/api";
  import { toast } from "../lib/state.svelte";
  import AdresseBandeau from "./AdresseBandeau.svelte";

  /**
   * Abonnement NeoHome Confort. La maison reste gratuite ; l'abonnement ajoute les services de Neovation.
   * Le paiement se fait sur le site (Stripe), jamais ici : on ne fait qu'ouvrir la bonne page.
   */
  type Etat = {
    disponible: boolean;
    beta: boolean;
    vente: boolean;
    offert?: boolean;
    statut: "aucun" | "actif" | "essai" | "impaye" | "suspendu" | "termine" | "en_attente" | "pause";
    formule: "mois" | "an" | null;
    jusqua: number | null;
    finPrevue: boolean;
    email: string | null;
    erreur: string | null;
    majLe: number | null;
    /** Fin du délai de rétractation (CGV, article 6), tant qu'il court. */
    retractation?: number | null;
  };
  let e = $state<Etat | null>(null);
  let busy = $state(false);
  /** Factures de la maison : copie gardée par NeoHome, chacune avec sa page sur neohome.fr (imprimable en PDF). */
  type Facture = { type?: "facture" | "avoir"; numero: string | null; emiseLe: number; ttc: number; tva: number; devise: string; rembourse: number; url: string; origine?: { numero: string | null } | null };
  let factures = $state<Facture[]>([]);
  async function loadFactures() {
    try {
      factures = (await get<{ factures: Facture[] }>(`/api/abonnement/factures?langue=${lang}`)).factures ?? [];
    } catch {
      factures = [];
    }
  }
  $effect(() => {
    if (e?.disponible && e.statut !== "aucun") void loadFactures();
  });
  const money = (c: number, cur: string) => (c / 100).toLocaleString(locale, { style: "currency", currency: (cur || "eur").toUpperCase() });

  async function load(force = false) {
    try {
      e = force ? await post<Etat>("/api/abonnement/rafraichir") : await get<Etat>("/api/abonnement");
    } catch {
      /* réservé à l'administrateur */
    }
  }
  $effect(() => {
    void load();
  });

  const abonne = $derived(e ? ["actif", "essai", "impaye"].includes(e.statut) : false);
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  const statut = $derived.by(() => {
    if (!e) return null;
    const s = e.statut;
    if (e.offert && !["actif", "essai", "impaye"].includes(s)) return { cls: "ok", label: tr("Offert") };
    if (s === "actif") return { cls: "ok", label: e.finPrevue ? tr("Actif jusqu'au {d}", { d: e.jusqua ? date(e.jusqua) : "…" }) : tr("Actif") };
    if (s === "essai") return { cls: "ok", label: tr("Essai gratuit") };
    if (s === "impaye") return { cls: "warn", label: tr("Paiement à régulariser") };
    if (s === "suspendu") return { cls: "bad", label: tr("Suspendu") };
    if (s === "termine") return { cls: "", label: tr("Terminé") };
    if (s === "en_attente") return { cls: "warn", label: tr("Paiement en cours") };
    if (s === "pause") return { cls: "", label: tr("En pause") };
    return e.beta ? { cls: "ok", label: tr("Bêta : tout est inclus") } : { cls: "", label: tr("Pas d'abonnement") };
  });

  /** Ouvre une page dans un nouvel onglet (préparé tout de suite, sinon le navigateur bloque la fenêtre). */
  async function open(what: "lien" | "portail") {
    const w = window.open("", "_blank");
    busy = true;
    try {
      const retour = `${location.href.split("#")[0]}#/reglages?onglet=abonnement`;
      const r = await post<{ url: string }>(`/api/abonnement/${what}`, what === "portail" ? { retour, langue: lang } : { langue: lang });
      if (w) {
        w.opener = null;
        w.location.href = r.url;
      } else location.href = r.url;
    } catch (err) {
      w?.close();
      toast((err as Error).message, "error", 8000);
    } finally {
      busy = false;
    }
  }
  async function refresh() {
    busy = true;
    await load(true);
    busy = false;
    if (e?.erreur) toast(e.erreur, "error", 7000);
  }
</script>

{#if e?.disponible}
  <section class="panel pad wide">
    <div class="head">
      <div class="grow">
        <h2>{tr("NeoHome Confort")}</h2>
        <p class="help">{tr("Ta maison reste gratuite, pour toujours : chauffage, hors-gel, scénarios, appareils et appli à la maison. L'abonnement ajoute les services de Neovation.")}</p>
      </div>
      {#if statut}<span class="pill {statut.cls}">{statut.label}</span>{/if}
    </div>

    <ul class="perks">
      <li><Bell size={18} /><span><b>{tr("Notifications partout")}</b><small>{tr("Les alertes arrivent sur ton iPhone, même loin de la maison.")}</small></span></li>
      <li><Globe size={18} /><span><b>{tr("Accès à distance")}</b><small>{tr("Ta maison depuis n'importe où, sans rien régler sur la box.")}</small></span></li>
      <li><CloudUpload size={18} /><span><b>{tr("Sauvegardes hors de la maison")}</b><small>{tr("Envoyées toutes seules vers ton Dropbox, Google Drive ou NAS : ta configuration à l'abri, même si la machine casse.")}</small></span></li>
    </ul>

    {#if e.offert && !abonne}
      <p class="note">{tr("Confort est offert à cette maison : notifications, accès à distance et sauvegardes automatiques sont inclus.")}</p>
      <div class="btns">
        <button class="btn" disabled={busy} onclick={refresh}><RefreshCw /> {tr("Actualiser")}</button>
      </div>
    {:else if abonne}
      <p>
        {e.formule === "an" ? tr("Formule annuelle") : e.formule === "mois" ? tr("Formule mensuelle") : tr("Abonnement Confort")}{#if e.jusqua}{" · "}{e.finPrevue
            ? tr("s'arrête le {d}", { d: date(e.jusqua) })
            : tr("renouvelé le {d}", { d: date(e.jusqua) })}{/if}{#if e.email}{" · "}<span class="muted">{e.email}</span>{/if}
      </p>
      {#if e.statut === "impaye"}<p class="note">{tr("Le dernier paiement n'est pas passé. Mets ta carte à jour : Stripe réessaie une fois par jour pendant 7 jours, et les services continuent en attendant.")}</p>{/if}
      <div class="btns">
        <button class="btn primary" disabled={busy} onclick={() => open("portail")}><ExternalLink /> {tr("Gérer mon abonnement")}</button>
        <button class="btn" disabled={busy} onclick={refresh}><RefreshCw /> {tr("Actualiser")}</button>
      </div>
      <p class="help">{tr("Carte bancaire, changement de formule ou résiliation : tout se fait sur la page sécurisée de Stripe.")}</p>
      {#if e.retractation}
        <!-- CGV, article 6 : la rétractation se fait sur la page Abonnement de neohome.fr, ouverte d'ici. -->
        <p class="help">
          {tr("Tu peux te rétracter jusqu'au {d} : l'abonnement s'arrête tout de suite et ce que tu as payé t'est remboursé, moins les jours déjà servis.", { d: date(e.retractation) })}
          <button class="link" disabled={busy} onclick={() => open("lien")}>{tr("Me rétracter")}</button>
        </p>
      {/if}
    {:else if e.vente}
      <AdresseBandeau />
      {#if e.beta}<p class="note">{tr("Pendant la bêta, tout est déjà inclus : t'abonner maintenant, c'est soutenir NeoHome un peu en avance.")}</p>{/if}
      <div class="btns">
        <button class="btn primary" disabled={busy} onclick={() => open("lien")}><ExternalLink /> {tr("S'abonner sur le site")}</button>
        {#if e.statut !== "aucun"}<button class="btn" disabled={busy} onclick={() => open("portail")}>{tr("Mes factures")}</button>{/if}
        <button class="btn" disabled={busy} onclick={refresh}><RefreshCw /> {tr("Actualiser")}</button>
      </div>
      <p class="help">{tr("Le paiement se fait sur neohome.fr, par Stripe. Une fois payé, reviens ici : l'abonnement apparaît tout seul.")}</p>
    {:else}
      <p class="note">{e.beta ? tr("Pendant la bêta, tous ces services sont inclus gratuitement. Rien à faire.") : tr("L'abonnement ouvre bientôt.")}</p>
    {/if}

    {#if factures.length}
      <div class="factures">
        <h3>{tr("Mes factures")}</h3>
        <ul>
          {#each factures as f (f.url)}
            <li>
              {#if f.type === "avoir"}
                <span class="grow">{tr("Avoir")} {f.numero ?? ""} · {date(f.emiseLe)}{#if f.origine?.numero}{" · "}<span class="muted">{tr("sur la facture {n}", { n: f.origine.numero })}</span>{/if}</span>
                <b>−{money(f.ttc, f.devise)}</b>
                <a href={f.url} target="_blank" rel="noopener">{tr("Voir l'avoir")}</a>
              {:else}
                <span class="grow">{f.numero ?? ""} · {date(f.emiseLe)}{#if f.rembourse > 0}{" · "}<span class="muted">{tr("remboursé : {p}", { p: money(f.rembourse, f.devise) })}</span>{/if}</span>
                <b>{money(f.ttc, f.devise)}</b>
                <a href={f.url} target="_blank" rel="noopener">{tr("Voir la facture")}</a>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if e.erreur}<p class="faint small">{tr("Service d'abonnement injoignable pour l'instant : dernier état connu affiché.")}</p>{/if}
    <p class="faint small">{tr("Un impayé ou une résiliation n'arrête jamais le chauffage ni le hors-gel : ils tournent dans ta maison.")}</p>
  </section>
{/if}

<style>
  .pad {
    padding: 18px 20px;
    display: grid;
    gap: 14px;
    align-content: start;
  }
  .head {
    display: flex;
    align-items: flex-start;
    gap: 16px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  h2 {
    margin: 0 0 4px;
  }
  .help,
  p {
    margin: 0;
  }
  .perks {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  @media (max-width: 760px) {
    .perks {
      grid-template-columns: 1fr;
    }
  }
  .perks li {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 12px;
    border-radius: var(--r-m);
    background: var(--bg-2);
  }
  .perks li :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--accent);
  }
  .perks span {
    display: grid;
    gap: 2px;
  }
  .perks small {
    color: var(--ink-2);
    line-height: 1.35;
  }
  .btns {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .pill {
    white-space: nowrap;
  }
  .note {
    padding: 10px 12px;
    border-radius: var(--r-m);
    background: var(--accent-soft);
  }
  .factures h3 {
    margin: 4px 0 6px;
    font-size: 1rem;
  }
  .factures ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .factures li {
    display: flex;
    gap: 12px;
    align-items: baseline;
    padding: 8px 0;
    border-top: 1px solid var(--line);
  }
  .link {
    background: none;
    border: 0;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
  .small {
    font-size: 0.85em;
  }
</style>
