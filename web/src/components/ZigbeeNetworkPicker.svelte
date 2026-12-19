<script lang="ts">
  import { tr } from "../lib/i18n";
  import { netName, netOnline, type ZigbeeNet } from "../lib/zigbee";

  /**
   * Choix du réseau Zigbee sur lequel ouvrir l'appairage, quand la maison a plusieurs clés.
   * `value` : le nom du réseau, ou "" pour les ouvrir tous (l'appareil rejoint alors celui qu'il entend le mieux).
   * Avec une seule clé, rien ne s'affiche : il n'y a rien à choisir.
   */
  let { networks, value = $bindable(""), disabled = false }: { networks: ZigbeeNet[]; value?: string; disabled?: boolean } = $props();
</script>

{#if networks.length > 1}
  <fieldset class="nets" {disabled}>
    <legend>{tr("Sur quel réseau Zigbee ?")}</legend>
    <div class="choices">
      {#each networks as n (n.id)}
        <label class="choice" class:on={value === n.id} class:off={!netOnline(n)}>
          <input type="radio" name="zigbee-network" value={n.id} bind:group={value} disabled={!netOnline(n)} />
          <span class="name">{netName(n)}</span>
          <span class="sub">{netOnline(n) ? tr("{n} appareil{v}", { n: n.devices, v: n.devices > 1 ? "s" : "" }) : tr("ne répond pas")}</span>
        </label>
      {/each}
      <label class="choice" class:on={value === ""}>
        <input type="radio" name="zigbee-network" value="" bind:group={value} />
        <span class="name">{tr("Tous")}</span>
        <span class="sub">{tr("l'appareil choisit")}</span>
      </label>
    </div>
    <p class="help">{tr("Choisis la clé la plus proche de l'appareil. Avec « Tous », il rejoint le réseau qu'il entend le mieux, pas forcément celui que tu attends.")}</p>
  </fieldset>
{/if}

<style>
  .nets {
    border: 0;
    padding: 0;
    margin: 14px 0;
    min-width: 0;
  }
  legend {
    font-weight: 700;
    padding: 0;
    margin-bottom: 8px;
  }
  .choices {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .choice {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 120px;
    padding: 10px 14px;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
    cursor: pointer;
    text-align: left;
  }
  .choice.on {
    border-color: var(--accent, #4f8cff);
    box-shadow: 0 0 0 1px var(--accent, #4f8cff) inset;
  }
  .choice.off {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .choice:focus-within {
    outline: 2px solid var(--accent, #4f8cff);
    outline-offset: 2px;
  }
  input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .name {
    font-weight: 700;
  }
  .sub {
    font-size: 12px;
    opacity: 0.7;
  }
  .help {
    font-size: 13px;
    opacity: 0.75;
    margin: 8px 0 0;
    max-width: 62ch;
  }
</style>
