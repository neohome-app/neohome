<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Battery, BatteryLow, Droplets, Moon, Sun, SunDim, Thermometer } from "@lucide/svelte";
  import { get } from "../lib/api";
  import { ago, thermal } from "../lib/format";
  import { app } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  /**
   * Capteur multifonction (présence, température, humidité, luminosité), en carte : la présence en
   * grand, avec le dernier passage, puis une tuile par mesure. Les mesures absentes ne s'affichent pas.
   */
  let { device }: { device: Device } = $props();

  const r = $derived((device.readings ?? {}) as Record<string, unknown>);
  const at = $derived((device.readingsAt ?? {}) as Record<string, number>);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  const temp = $derived(num(r.temperature));
  const hum = $derived(num(r.humidity));
  const lux = $derived(num(r.illuminance));
  const battery = $derived(num(r.battery));

  // Présence : Z-Wave (« motion » = 8 ou rapport simple « contact »), Zigbee (« occupancy »)
  const hasMotion = $derived("motion" in r || "occupancy" in r || device.kind === "motion");
  const present = $derived(r.motion === 8 || r.motion === true || r.occupancy === true || (device.kind === "motion" && r.contact === true));

  // Dernier passage : la dernière valeur « mouvement » des dernières 24 h
  let lastSeen = $state<number | null>(null);
  $effect(() => {
    void app.tick;
    const id = device.id;
    const key = "motion" in r ? "motion" : "occupancy" in r ? "occupancy" : null;
    if (!key) return;
    get<{ points: Array<[number, number | boolean]> }>(`/api/devices/${id}/history?key=${key}&range=24h`)
      .then(({ points }) => {
        const hit = [...points].reverse().find(([, v]) => v === true || (typeof v === "number" && v > 0));
        lastSeen = hit ? hit[0] : null;
      })
      .catch(() => {});
  });

  /** Ce que la luminosité veut dire, pour qui ne pense pas en lux. */
  const light = $derived(lux === null ? null : lux < 10 ? { word: tr("Nuit"), icon: Moon } : lux < 50 ? { word: tr("Pénombre"), icon: SunDim } : lux < 300 ? { word: tr("Éclairé"), icon: Sun } : { word: tr("Grand jour"), icon: Sun });
  /** Confort de l'humidité : sec sous 40 %, humide au-dessus de 60 %. */
  const humWord = $derived(hum === null ? null : hum < 40 ? tr("Sec") : hum > 60 ? tr("Humide") : tr("Confortable"));
  // L'âge des mesures, pas celui du dernier mouvement : un capteur à pile signale un passage tout de suite,
  // mais n'envoie température, humidité et lumière qu'à son réveil (une fois par heure, souvent).
  const lastAt = $derived(Math.max(0, ...["temperature", "humidity", "illuminance"].map((k) => at[k] ?? 0)) || Math.max(0, ...Object.values(at)));
  const wake = $derived(num(r.wakeUpInterval));
  const every = $derived(wake === null || wake < 600 ? null : wake % 3600 === 0 ? (wake === 3600 ? tr("une fois par heure") : tr("toutes les {v} h", { v: wake / 3600 })) : tr("toutes les {wake} min", { wake: Math.round(wake / 60) }));
  const fmt1 = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 1 });
</script>

<div class="sensor">
  {#if hasMotion}
    <div class="presence" class:on={present}>
      <span class="dot" aria-hidden="true"><i></i></span>
      <div>
        <b>{present ? tr("Présence détectée") : tr("Personne")}</b>
        <span>{present ? tr("à l'instant") : lastSeen ? tr("dernier passage {v}", { v: ago(lastSeen) }) : tr("aucun passage depuis 24 h")}</span>
      </div>
    </div>
  {/if}

  <div class="tiles">
    {#if temp !== null}
      <div class="tile" style:--t={thermal(temp)}>
        <Thermometer size={18} />
        <span class="v num">{fmt1(temp)}<small> °C</small></span>
        <span class="l">{tr("Température")}</span>
      </div>
    {/if}
    {#if hum !== null}
      <div class="tile" style:--t="var(--glacier)">
        <Droplets size={18} />
        <span class="v num">{Math.round(hum)}<small> %</small></span>
        <span class="l">{humWord}</span>
      </div>
    {/if}
    {#if lux !== null && light}
      {@const L = light.icon}
      <div class="tile" style:--t={lux < 10 ? "#7c83d6" : "#e0a21a"}>
        <L size={18} />
        <span class="v num">{Math.round(lux)}<small> lux</small></span>
        <span class="l">{light.word}</span>
      </div>
    {/if}
    {#if battery !== null}
      <div class="tile" class:low={battery <= 20} style:--t={battery <= 20 ? "var(--alert)" : "var(--moss)"}>
        {#if battery <= 20}<BatteryLow size={18} />{:else}<Battery size={18} />{/if}
        <span class="v num">{Math.round(battery)}<small> %</small></span>
        <span class="l">{tr("Pile")}</span>
      </div>
    {/if}
  </div>

  {#if lastAt}<p class="foot">{tr("Mesures relevées {lastAt}", { lastAt: ago(lastAt) })}{every ? tr(" · ce capteur à pile les envoie {every}", { every }) : ""}</p>{/if}
</div>

<style>
  .sensor {
    display: flex;
    flex-direction: column;
    gap: 12px;
    height: 100%;
  }
  .presence {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 14px;
    background: var(--panel-2);
    border: 1px solid var(--line-2);
  }
  .presence b {
    display: block;
    color: var(--ink);
  }
  .presence span {
    font-size: 0.8rem;
    color: var(--ink-3);
  }
  .dot {
    position: relative;
    width: 34px;
    height: 34px;
    flex: none;
    border-radius: 50%;
    background: var(--line-2);
    display: grid;
    place-items: center;
  }
  .dot i {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--ink-3);
  }
  .presence.on {
    border-color: color-mix(in srgb, var(--moss) 60%, transparent);
    background: linear-gradient(120deg, color-mix(in srgb, var(--moss) 20%, var(--panel-2)), var(--panel-2) 80%);
  }
  .presence.on b {
    color: var(--moss);
  }
  .presence.on .dot {
    background: color-mix(in srgb, var(--moss) 25%, transparent);
  }
  .presence.on .dot i {
    background: var(--moss);
  }
  .presence.on .dot::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid var(--moss);
    animation: ripple 1.8s ease-out infinite;
  }
  @keyframes ripple {
    from {
      transform: scale(0.6);
      opacity: 0.9;
    }
    to {
      transform: scale(1.5);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .presence.on .dot::after {
      animation: none;
    }
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
  }
  /* Chaque mesure a sa couleur : la température celle du thermomètre, l'humidité le bleu de l'eau, la lumière le jaune du jour. */
  .tile {
    --t: var(--ink-3);
    display: grid;
    gap: 2px;
    padding: 10px 12px;
    border-radius: 12px;
    background: linear-gradient(150deg, color-mix(in srgb, var(--t) 16%, var(--panel-2)), var(--panel-2) 85%);
    border: 1px solid color-mix(in srgb, var(--t) 22%, transparent);
    color: var(--t);
  }
  .tile .v {
    font: 700 24px var(--display);
    letter-spacing: -0.5px;
    color: var(--ink);
    line-height: 1.1;
  }
  .tile small {
    font-size: 13px;
    color: var(--ink-2);
    letter-spacing: 0;
  }
  .tile .l {
    font-size: 0.75rem;
    color: var(--ink-3);
  }
  .tile.low {
    color: var(--alert);
  }
  .foot {
    margin: auto 0 0;
    font-size: 0.72rem;
    color: var(--ink-3);
    text-align: center;
  }
</style>
