<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Copy } from "@lucide/svelte";
  import Toggle from "./Toggle.svelte";
  import AdresseBandeau from "./AdresseBandeau.svelte";
  import { get, post } from "../lib/api";
  import { toast } from "../lib/state.svelte";

  /** Accès à distance par le relais : un interrupteur, et l'adresse à ouvrir depuis l'extérieur. */
  type R = { available: boolean; enabled: boolean; connected: boolean; address: string | null; appAddress: string | null; error: string | null; blocked: string | null };
  let r = $state<R | null>(null);
  let busy = $state(false);

  async function load() {
    try {
      r = await get<R>("/api/remote");
    } catch {
      /* réservé à l'administrateur */
    }
  }
  $effect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  });

  async function set(on: boolean) {
    busy = true;
    try {
      r = await post<R>(`/api/remote/${on ? "enable" : "disable"}`);
      toast(on ? tr("Accès à distance allumé") : tr("Accès à distance éteint"), "ok");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(tr("Adresse copiée"), "ok");
    } catch {
      toast(tr("Copie impossible : sélectionne l'adresse à la main"), "error");
    }
  }
</script>

{#if r?.available}
  <section class="panel pad">
    <div class="head">
      <div class="grow">
        <h2>{tr("Accès à distance")}</h2>
        <p class="help">{tr("Ouvre cette maison depuis l'extérieur, sans rien régler sur la box. La connexion à NeoHome (compte et mot de passe) reste demandée.")}</p>
      </div>
      <Toggle label={tr("Accès à distance")} checked={r.enabled} disabled={busy || Boolean(r.blocked)} onchange={set} />
    </div>
    {#if !r.enabled}<AdresseBandeau />{/if}
    {#if r.blocked}
      <p class="muted">{r.blocked}</p>
    {:else if r.enabled}
      <p><span class="pill {r.connected ? 'ok' : 'bad'}">{r.connected ? tr("Connectée au relais") : tr("Connexion au relais en cours…")}</span>{#if !r.connected && r.error}<span class="muted"> {r.error}</span>{/if}</p>
      {#if r.address}
        <div class="addr"><a href={r.address} target="_blank" rel="noopener">{r.address}</a><button class="btn small" onclick={() => copy(r!.address!)}><Copy /> {tr("Copier")}</button></div>
        <p class="help">{tr("Pour l'appli iPhone : le QR code de « Sur ton iPhone » (rubrique Mon compte) contient déjà cette adresse.")}</p>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .pad {
    padding: 18px 20px;
    display: grid;
    gap: 12px;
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
  .help {
    margin: 0;
  }
  .addr {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--r-m);
    background: var(--bg-2);
    word-break: break-all;
  }
  .addr a {
    flex: 1;
    min-width: 0;
    font-weight: 700;
  }
  .pill.bad {
    background: var(--amber-soft);
    color: var(--amber);
  }
</style>
