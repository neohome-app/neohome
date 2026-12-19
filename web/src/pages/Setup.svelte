<script lang="ts">
  import { lang, tr } from "../lib/i18n";
  import LangPicker from "../components/LangPicker.svelte";
  import { Flame, MapPin } from "@lucide/svelte";
  import { get, post } from "../lib/api";
  import { app } from "../lib/state.svelte";
  import { HEATING, heatingLabel, type Heating } from "../lib/chauffage";

  let { onDone }: { onDone: () => void } = $props();
  let step = $state(0);
  let name = $state("");
  let query = $state("");
  let results = $state<Array<{ label: string; latitude: number; longitude: number; elevation?: number }>>([]);
  let place = $state<{ label: string; latitude: number; longitude: number; elevation?: number } | null>(null);
  let adminName = $state("");
  let email = $state("");
  let password = $state("");
  let password2 = $state("");
  /** Aide au démarrage et nouveautés par e-mail : décochée par défaut, confirmée par un e-mail (RGPD). */
  let inscription = $state(false);
  /** Le chauffage : décide ce que l'accueil propose de suivre (chaudière, pompe à chaleur…). Facultatif. */
  let heating = $state<Heating | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  const needsAdmin = $derived(Boolean(app.auth?.needsAdmin));
  // Pas d'étape « Les pièces » (essai du 18/12 : peu clair, et on ne sait pas encore lesquelles il faut) :
  // elles se créent ensuite dans « Maison et pièces », ou en ajoutant un appareil.
  const STEPS = $derived([tr("Ta maison"), tr("Où est-elle ?"), tr("Ton chauffage"), ...(needsAdmin ? [tr("Ton compte")] : [])]);

  let timer: ReturnType<typeof setTimeout> | null = null;
  function search() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        results = query.trim().length > 1 ? await get(`/api/setup/geocode?q=${encodeURIComponent(query)}`) : [];
      } catch (e) {
        error = (e as Error).message;
      }
    }, 300);
  }

  function next() {
    error = null;
    if (step === 0 && !name.trim()) return (error = tr("Donne un nom à ta maison"));
    if (step < STEPS.length - 1) return step++;
    void finish();
  }

  async function finish() {
    if (needsAdmin) {
      if (!adminName.trim()) return (error = tr("Indique ton prénom"));
      if (!/^\S+@\S+\.\S+$/.test(email.trim())) return (error = tr("Indique une adresse e-mail valide"));
      if (password.length < 10) return (error = tr("Le mot de passe doit faire au moins 10 caractères"));
      if (password !== password2) return (error = tr("Les deux mots de passe ne correspondent pas"));
    }
    busy = true;
    try {
      await post("/api/setup", { name, latitude: place?.latitude, longitude: place?.longitude, elevation: place?.elevation, address: place?.label, admin: needsAdmin ? { name: adminName, email, password } : undefined, inscription: needsAdmin && inscription, langue: lang, chauffage: heating ?? undefined });
      onDone();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="wrap">
  <div class="card panel">
    <div class="top">
      <span class="logo"><Flame size={26} /></span>
      <!-- La langue se choisit dès la première page ; ensuite, changer recharge et perdrait ce qui est saisi. -->
      {#if step === 0}<LangPicker />{/if}
    </div>
    <ol class="dots" aria-label={tr("Étapes")}>{#each STEPS as s, i (s)}<li class:on={i <= step} aria-current={i === step ? "step" : undefined}>{s}</li>{/each}</ol>

    {#if step === 0}
      <h1>{tr("Bienvenue dans NeoHome")}</h1>
      <p class="muted">{tr("Quelques questions et ta maison est prête. Tu pourras tout changer ensuite.")}</p>
      <label class="field"><span>{tr("Comment s'appelle ta maison ?")}</span><input class="input" bind:value={name} placeholder={tr("ex. La maison du lac, Le chalet")} maxlength="60" /></label>
    {:else if step === 1}
      <h1>{tr("Où est-elle ?")}</h1>
      <p class="muted">{tr("Pour la météo et le gel. Seule la commune est utilisée.")}</p>
      <label class="field"><span>{tr("Commune")}</span><input class="input" bind:value={query} oninput={search} placeholder={tr("ex. Strasbourg")} /></label>
      {#if place}<p class="chosen"><MapPin size={16} /> {place.label}</p>{/if}
      <div class="results">{#each results as r (r.label)}<button class="btn small" onclick={() => ((place = r), (results = []), (query = r.label))}>{r.label}</button>{/each}</div>
    {:else if step === 2}
      <h1>{tr("Ton chauffage")}</h1>
      <p class="muted">{tr("Comment la maison est-elle chauffée ? NeoHome saura quoi te proposer de suivre : la chaudière, ses démarrages, ses pannes.")}</p>
      <div class="choices">
        {#each HEATING as h (h)}<button type="button" class="btn small" class:primary={heating === h} aria-pressed={heating === h} onclick={() => (heating = heating === h ? null : h)}>{heatingLabel(h)}</button>{/each}
      </div>
      <p class="help">{tr("Pas sûr ? Passe : tu pourras le choisir plus tard dans Réglages → Maison et pièces.")}</p>
    {:else}
      <h1>{tr("Ton compte")}</h1>
      <p class="muted">{tr("Tu seras l'administrateur de la maison. Tu pourras ensuite inviter la famille ou des invités depuis les Réglages.")}</p>
      <label class="field"><span>{tr("Ton prénom")}</span><input class="input" autocomplete="given-name" bind:value={adminName} maxlength="80" /></label>
      <label class="field"><span>{tr("Ton adresse e-mail")}</span><input class="input" type="email" autocomplete="email" bind:value={email} /></label>
      <label class="field"><span>{tr("Mot de passe (10 caractères minimum)")}</span><input class="input" type="password" autocomplete="new-password" bind:value={password} /></label>
      <label class="field"><span>{tr("Encore une fois")}</span><input class="input" type="password" autocomplete="new-password" bind:value={password2} /></label>
      <label class="optin">
        <input type="checkbox" bind:checked={inscription} />
        <span>{tr("M'envoyer l'aide au démarrage et les nouveautés de NeoHome")}<small>{tr("Un e-mail de confirmation suivra. Désinscription en un clic, à tout moment.")}</small></span>
      </label>
    {/if}

    {#if error}<p class="err">{error}</p>{/if}
    <div class="nav">
      {#if step > 0}<button class="btn" onclick={() => step--}>{tr("Retour")}</button>{/if}
      <span class="sp"></span>
      <button class="btn primary" disabled={busy} onclick={next}>{step === STEPS.length - 1 ? tr("C'est parti") : tr("Continuer")}</button>
    </div>
  </div>
</div>

<style>
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .wrap {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 16px;
    background: radial-gradient(circle at 20% 15%, var(--accent-soft), transparent 45%), radial-gradient(circle at 85% 85%, var(--glacier-soft), transparent 50%), var(--bg);
  }
  .card {
    width: min(520px, 100%);
    padding: 28px;
    display: grid;
    gap: 16px;
  }
  .optin {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    margin-top: 4px;
    cursor: pointer;
    font-size: 0.92rem;
  }
  .optin input {
    margin-top: 3px;
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
    flex: none;
  }
  .optin small {
    display: block;
    color: var(--ink-3);
    font-size: 0.8rem;
    margin-top: 2px;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .logo {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 14px;
    background: var(--ink);
    color: var(--accent);
  }
  .dots {
    list-style: none;
    display: flex;
    gap: 6px;
    padding: 0;
    margin: 0;
    font-size: 0.8rem;
    color: var(--ink-3);
    flex-wrap: wrap;
  }
  .dots li {
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--bg-2);
  }
  .dots li.on {
    background: var(--ink);
    color: var(--bg);
  }
  .results {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chosen {
    display: flex;
    gap: 6px;
    align-items: center;
    font-weight: 700;
    color: var(--moss);
  }
  .err {
    color: var(--alert);
    font-weight: 700;
  }
  .nav {
    display: flex;
    gap: 10px;
  }
  .sp {
    flex: 1;
  }
</style>
