<script lang="ts">
  import { tr } from "../lib/i18n";
  import { House, RefreshCw, Search, Trash } from "@lucide/svelte";
  import { del, get, post } from "../lib/api";
  import { kindIcon } from "../lib/icons";
  import { app, toast } from "../lib/state.svelte";

  /**
   * Accessoires HomeKit (passerelle de volets, ponts d'éclairage…) : recherche sur le réseau,
   * appairage par le code à 8 chiffres, puis choix des appareils à suivre. Le code ne sert qu'une
   * fois et n'est pas gardé ; les clés échangées restent sur le serveur.
   */
  type Added = { id: string; name: string; model: string | null; owner: { id: string; name: string } | null };
  let { onadded, onchanged }: { onadded: (w: Added) => void | Promise<void>; onchanged: () => void | Promise<void> } = $props();

  type Found = { id: string; name: string; host: string; port: number; model: string | null; bridge: boolean; taken: boolean; known: boolean };
  type Acc = { aid: number; name: string; model: string | null; kind: string | null; added: boolean };
  type Bridge = { id: string; name: string; host: string; model: string | null; online: boolean | null; error: string | null; accessories: Acc[] };
  type HState = { enabled: boolean; scanning: boolean; mdns: boolean; found: Found[]; bridges: Bridge[] };

  const KIND: Record<string, string> = { cover: tr("Volet"), plug: tr("Prise"), switch: tr("Interrupteur"), light: tr("Lumière"), sensor: tr("Sonde") };

  let st = $state<HState | null>(null);
  let busy = $state(false);
  let pairing = $state<{ id: string; pin: string } | null>(null);
  let confirmRm = $state<string | null>(null);

  async function load() {
    try {
      st = await get<HState>("/api/wifi/homekit");
    } catch {
      /* gardé tel quel */
    }
  }
  $effect(() => {
    // Une session qui s'ouvre, un pont qui tombe, un appareil ajouté : le serveur le signale.
    void app.tick;
    void load();
  });

  const fresh = $derived((st?.found ?? []).filter((f) => !f.known));
  const digits = (s: string) => s.replace(/\D/g, "").length;

  async function call(run: () => Promise<HState>, done?: string) {
    busy = true;
    try {
      st = await run();
      if (done) toast(done, "ok");
      return true;
    } catch (e) {
      toast((e as Error).message, "error", 8000);
      return false;
    } finally {
      busy = false;
    }
  }
  async function scan() {
    if (!(await call(() => post<HState>("/api/wifi/homekit/scan")))) return;
    const n = fresh.length;
    toast(n ? tr("{n} accessoire{v} HomeKit trouvé{v2}", { n, v: n > 1 ? "s" : "", v2: n > 1 ? "s" : "" }) : tr("Aucun nouvel accessoire HomeKit trouvé"), n ? "ok" : "info");
  }
  async function pair() {
    if (!pairing) return;
    const p = pairing;
    if (await call(() => post<HState>("/api/wifi/homekit/pair", p), tr("Appairé 👍 Choisis maintenant les appareils à suivre."))) pairing = null;
  }
  async function add(b: Bridge, a: Acc) {
    busy = true;
    try {
      const w = await post<Added>("/api/wifi/homekit/add", { bridge: b.id, aid: a.aid });
      toast(tr("{name} répond 👍 Choisis sa pièce pour l'ajouter à la maison.", { name: a.name }), "ok", 6000);
      await load();
      await onadded({ ...w, name: a.name });
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
  async function remove(b: Bridge) {
    if (confirmRm !== b.id) {
      confirmRm = b.id;
      setTimeout(() => confirmRm === b.id && (confirmRm = null), 6000);
      return;
    }
    confirmRm = null;
    if (await call(() => del<HState>(`/api/wifi/homekit/bridges/${b.id}`), tr("{name} n'est plus relié à NeoHome", { name: b.name }))) await onchanged();
  }
</script>

{#if st?.enabled}
  <div class="panel pad card">
    <h3><House size={20} /> HomeKit <small class="muted">{tr("volets Bubendorff iDiamant, ponts « compatibles Apple Home »")}</small></h3>
    <p class="muted">{tr("NeoHome se relie à l'accessoire avec le code à 8 chiffres de son étiquette, puis lui parle en direct : pas de compte Apple, rien ne passe par Internet.")}</p>
    <p class="help">{tr("Accessoire neuf : ajoute-le d'abord dans l'appli Maison de l'iPhone (c'est elle qui lui donne le Wi-Fi), retire-le aussitôt de Maison, puis « Chercher » ici et tape son code.")}</p>
    {#if st.mdns}
      <button class="btn" disabled={busy || st.scanning} onclick={scan}><Search size={18} /> {st.scanning ? tr("Recherche en cours…") : tr("Chercher les accessoires HomeKit")}</button>
    {:else}
      <p class="help warn">{tr("La recherche automatique n'est pas disponible sur ce serveur : HomeKit en a besoin pour trouver les accessoires.")}</p>
    {/if}

    {#if fresh.length}
      <div class="list">
        {#each fresh as f (f.id)}
          <div class="row node">
            <House size={20} />
            <div class="grow">
              <div class="title">{f.name}</div>
              <div class="sub">{[f.model, f.bridge ? tr("pont") : tr("accessoire"), f.host].filter(Boolean).join(" · ")}</div>
            </div>
            {#if f.taken}
              <span class="pill warn">{tr("déjà relié ailleurs")}</span>
            {:else if pairing?.id !== f.id}
              <button class="btn primary small" disabled={busy} onclick={() => (pairing = { id: f.id, pin: "" })}>{tr("Relier")}</button>
            {/if}
          </div>
          {#if f.taken}
            <p class="help">{tr("Un accessoire HomeKit n'accepte qu'un seul contrôleur. Retire-le de l'appli Maison d'Apple (ou de l'autre box), ou remets-le à zéro, puis relance la recherche. L'appli de son fabricant peut rester.")}</p>
          {:else if pairing?.id === f.id}
            <form class="row pair" onsubmit={(e) => (e.preventDefault(), pair())}>
              <label class="field grow"><span>{tr("Code HomeKit à 8 chiffres (sur l'étiquette ou dans la boîte)")}</span><input class="input code" bind:value={pairing.pin} placeholder="123-45-678" inputmode="numeric" autocomplete="off" maxlength="12" /></label>
              <div class="bar"><button type="button" class="btn" onclick={() => (pairing = null)}>{tr("Annuler")}</button><button class="btn primary" type="submit" disabled={busy || digits(pairing.pin) !== 8}>{busy ? tr("Liaison en cours…") : tr("Relier")}</button></div>
            </form>
          {/if}
        {/each}
      </div>
    {/if}

    {#each st.bridges as b (b.id)}
      <div class="bridge">
        <div class="bhead">
          <House size={20} />
          <div class="grow">
            <div class="title">{b.name}</div>
            <div class="sub">{[b.model, b.host].filter(Boolean).join(" · ")}{#if b.online === false && b.error} · {b.error}{/if}</div>
          </div>
          <span class="pill {b.online === true ? 'ok' : b.online === false ? 'bad' : ''}">{b.online === true ? tr("relié") : b.online === false ? tr("ne répond plus") : "…"}</span>
          <span class="tools">
            <button class="btn ghost small" disabled={busy} onclick={() => call(() => post<HState>(`/api/wifi/homekit/bridges/${b.id}/refresh`), tr("Liste relue"))} aria-label={tr("Relire les appareils de {name}", { name: b.name })}><RefreshCw /> {tr("Relire")}</button>
            <button class="btn danger small" class:confirm={confirmRm === b.id} disabled={busy} onclick={() => remove(b)}><Trash /> {confirmRm === b.id ? tr("Confirmer") : tr("Délier")}</button>
          </span>
        </div>
        {#if confirmRm === b.id}<p class="help warn">{tr("Ses appareils ne seront plus suivis ni pilotés par NeoHome. Ils restent dans la maison avec leur historique.")}</p>{/if}
        <div class="list sublist">
          {#each b.accessories.filter((a) => a.kind || a.aid !== 1) as a (a.aid)}
            {@const K = kindIcon(a.kind ?? "other")}
            <div class="row node">
              <K size={20} />
              <div class="grow">
                <div class="title">{a.name}</div>
                <div class="sub">{[a.kind ? (KIND[a.kind] ?? a.kind) : tr("pas encore pris en charge"), a.model].filter(Boolean).join(" · ")}</div>
              </div>
              {#if a.added}
                <span class="pill ok">{tr("suivi")}</span>
              {:else if a.kind}
                <button class="btn primary small" disabled={busy} onclick={() => add(b, a)}>{tr("Ajouter")}</button>
              {/if}
            </div>
          {:else}
            <p class="muted">{b.online === false ? tr("Le pont ne répond pas pour l'instant.") : b.online === null ? tr("Lecture du pont…") : tr("Aucun appareil derrière ce pont pour l'instant : ajoute-les dans l'appli du fabricant, puis « Relire ».")}</p>
            {#if /bubendorff|idiamant/i.test(`${b.name} ${b.model ?? ""}`)}<p class="help">{tr("Volets Bubendorff (iDiamant) : 5 s sur le bouton de la passerelle (clignotement lent), 4 s sur ↓ de la télécommande du volet, puis un appui bref sur Monter et Descendre ensemble. Le volet s'acquitte puis se ferme. Un appui sur le bouton de la passerelle pour finir, puis débranche-la quelques secondes : NeoHome la retrouve et lit le nouveau volet tout seul.")}</p>{/if}
          {/each}
        </div>
      </div>
    {/each}
  </div>
{/if}

<style>
  .pad {
    padding: 18px;
  }
  .card {
    display: grid;
    gap: 12px;
  }
  .card h3 {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .card h3 small {
    font-weight: 400;
    font-size: 0.85rem;
  }
  .card > .btn {
    justify-self: start;
  }
  .help.warn {
    color: var(--amber);
  }
  .pair {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 10px;
    align-items: end;
    background: var(--panel-2);
  }
  .code {
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.08em;
  }
  .bar {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .tools {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .bridge {
    display: grid;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .bhead {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .bhead .grow {
    flex: 1 1 180px;
    min-width: 0;
  }
  .bhead .title {
    font-weight: 700;
  }
  .bhead .sub {
    color: var(--ink-2);
    font-size: 0.88rem;
  }
  .sublist {
    margin-left: 14px;
  }
  @media (max-width: 640px) {
    .node {
      flex-wrap: wrap;
    }
    .pair {
      grid-template-columns: 1fr;
    }
    .sublist {
      margin-left: 0;
    }
  }
</style>
