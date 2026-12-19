<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Flame, Unplug } from "@lucide/svelte";
  import { get, put } from "../lib/api";
  import { ago } from "../lib/format";
  import { loadDevices, loadHome, toast } from "../lib/state.svelte";

  /** Relier la chaudière Viessmann lue par son port de service (Optolink), ou couper la liaison. */
  type State = { configured: boolean; address: string | null; connected: boolean; ident: string | null; model: string | null; known: boolean; lastOk: number | null; lastError: string | null };

  let st = $state<State | null>(null);
  let address = $state("");
  let busy = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function load() {
    try {
      st = await get<State>("/api/viessmann");
    } catch {
      /* serveur plus ancien : la section reste vide */
    }
    clearTimeout(timer);
    // Tant que la liaison se cherche, on regarde souvent ; une fois établie, rarement.
    if (st?.configured) timer = setTimeout(load, st.connected ? 30_000 : 3_000);
  }
  $effect(() => {
    void load();
    return () => clearTimeout(timer);
  });

  async function save(value: string | null) {
    busy = true;
    try {
      st = await put<State>("/api/viessmann", { address: value });
      if (value) toast(tr("Liaison demandée : la chaudière répond en quelques secondes si le relais tourne."), "ok", 6000);
      else address = "";
      void load();
      // La chaudière rejoint les appareils à son premier relevé.
      setTimeout(() => void Promise.all([loadDevices(), loadHome()]), 8000);
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
</script>

{#if st}
  <section class="viessmann">
    <div class="section-head">
      <h2>{tr("Chaudière")} <small>{tr("Viessmann, par le port Optolink")}</small></h2>
      {#if st.configured}<span class="pill {st.connected ? 'ok' : 'bad'}">{st.connected ? tr("reliée") : tr("ne répond pas")}</span>{/if}
    </div>
    <div class="panel pad">
      {#if st.configured}
        <div class="row">
          <span class="ic" class:on={st.connected}><Flame size={20} /></span>
          <div class="grow">
            <div class="title">{st.model ?? tr("Chaudière")}{#if st.ident && !st.known}<span class="pill warn">{tr("famille non vérifiée")}</span>{/if}</div>
            <div class="sub">
              {tr("Relais {address}", { address: st.address })}{st.ident ? tr(" · identifiant {ident}", { ident: st.ident }) : ""}{st.lastOk ? tr(" · relevée {lastOk}", { lastOk: ago(st.lastOk) }) : ""}
            </div>
            {#if !st.connected && st.lastError}<div class="err">{st.lastError}</div>{/if}
          </div>
          <button class="btn small" disabled={busy} onclick={() => save(null)}><Unplug size={16} /> {tr("Délier")}</button>
        </div>
        <p class="hint">{tr("Lecture seule : NeoHome relève les températures, le brûleur, les réglages et les compteurs. Il ne change rien dans la chaudière.")}</p>
      {:else}
        <p>
          {tr("NeoHome lit une chaudière Viessmann par son port de service, avec le cordon USB Optolink : températures, brûleur, eau chaude, réglages, compteurs. Rien ne passe par Internet.")}
        </p>
        <ol>
          <li>{tr("Clipse la tête du cordon dans l'encoche en V du tableau de commande de la chaudière.")}</li>
          <li>{tr("Branche l'autre bout sur la machine posée à côté, où tourne le relais Optolink de NeoHome.")}</li>
          <li>{tr("Indique ici l'adresse de cette machine.")}</li>
        </ol>
        <form class="link" onsubmit={(e) => (e.preventDefault(), void save(address))}>
          <label class="field"><span>{tr("Adresse du relais")}</span><input class="input" bind:value={address} placeholder="192.168.1.50" inputmode="url" autocomplete="off" /></label>
          <button class="btn primary" disabled={busy || !address.trim()}>{tr("Relier")}</button>
        </form>
      {/if}
    </div>
  </section>
{/if}

<style>
  .viessmann {
    margin-top: 26px;
  }
  .section-head h2 small {
    font-family: var(--body);
    font-size: 0.8rem;
    font-weight: 500;
    color: var(--ink-3);
    margin-left: 6px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: 12px;
    background: var(--bg-2);
    color: var(--ink-3);
    flex: none;
  }
  .ic.on {
    background: var(--ember-soft);
    color: var(--ember);
  }
  .title {
    font-weight: 600;
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .sub,
  .hint {
    font-size: 0.82rem;
    color: var(--ink-3);
  }
  .hint {
    margin: 12px 0 0;
  }
  .err {
    font-size: 0.82rem;
    color: var(--alert);
    margin-top: 2px;
  }
  ol {
    margin: 10px 0 14px;
    padding-left: 20px;
    color: var(--ink-2);
    font-size: 0.9rem;
  }
  .link {
    display: flex;
    gap: 10px;
    align-items: flex-end;
    flex-wrap: wrap;
  }
  .link .field {
    flex: 1 1 220px;
  }
</style>
