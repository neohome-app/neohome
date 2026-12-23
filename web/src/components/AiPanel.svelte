<script lang="ts">
  import { tr } from "../lib/i18n";
  import Toggle from "./Toggle.svelte";
  import { get, post, put } from "../lib/api";
  import { toast } from "../lib/state.svelte";

  type Provider = "chatgpt" | "deepseek" | "anthropic";
  type S = {
    name: string;
    enabled: boolean;
    provider: Provider;
    apiKey: string;
    model: string;
    deepseekKey: string;
    deepseekModel: string;
    chatgpt: { connected: boolean; email: string; model: string };
  } | null;

  let s = $state<S>(null);
  let models = $state<Array<{ slug: string; name: string }>>([]);
  let signin = $state<{ url: string } | null>(null);
  let pasted = $state("");
  let busy = $state(false);

  $effect(() => void get<S>("/api/assistant/llm").then((x) => (s = x)).catch(() => {}));
  $effect(() => {
    if (s?.provider === "chatgpt" && s.chatgpt.connected && !models.length) loadModels();
  });

  const PROVIDERS: Array<{ id: Provider; label: string; hint: string }> = [
    { id: "chatgpt", label: "ChatGPT", hint: tr("ton forfait Plus ou Pro") },
    { id: "deepseek", label: "DeepSeek", hint: tr("clé API, très bon marché") },
    { id: "anthropic", label: "Claude", hint: tr("clé API Anthropic") },
  ];
  const WHO: Record<Provider, string> = { chatgpt: "OpenAI", deepseek: "DeepSeek", anthropic: "Anthropic" };

  async function loadModels() {
    try {
      models = await get("/api/assistant/llm/chatgpt/models");
    } catch {
      models = [];
    }
  }

  async function save() {
    if (!s) return;
    try {
      s = await put<S>("/api/assistant/llm", s);
      toast(tr("Réglages de l'assistant enregistrés"), "ok");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }

  async function startChatGpt() {
    try {
      signin = await post<{ url: string }>("/api/assistant/llm/chatgpt/start");
      pasted = "";
      window.open(signin.url, "_blank", "noopener");
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }

  async function finishChatGpt() {
    busy = true;
    try {
      s = await post<S>("/api/assistant/llm/chatgpt/finish", { url: pasted });
      signin = null;
      models = [];
      toast(tr("ChatGPT est connecté 🎉"), "ok");
    } catch (e) {
      toast((e as Error).message, "error", 9000);
    } finally {
      busy = false;
    }
  }

  async function disconnect() {
    try {
      const r = await post<S & { revoked: boolean }>("/api/assistant/llm/chatgpt/disconnect");
      s = r;
      models = [];
      toast(r.revoked ? tr("ChatGPT déconnecté") : tr("ChatGPT déconnecté ici (pense aussi à retirer NeoHome dans les réglages de ChatGPT)"), "ok", 7000);
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    }
  }
</script>

{#if s}
  <section class="panel pad">
    <h2>{tr("Assistant")}</h2>
    <p class="help">
      {tr("L'assistant comprend seul les ordres simples. Pour le reste, une IA prend le relais : elle sert à l'appli web, à l'iPhone et à la télé. Elle ne fait que")} <b>{tr("proposer")}</b> {tr(": tu valides toujours. Ce qui part chez {v} : ta phrase et la liste des pièces, appareils et températures. Sans IA (ou si elle ne répond pas), la compréhension locale prend le relais en secours.", { v: WHO[s.provider] })}
    </p>
    <div class="grid">
      <label class="field"><span>{tr("Nom de l'assistant")}</span><input class="input" bind:value={s.name} maxlength="30" placeholder={tr("Assistant (ex. Jarvis)")} /></label>
    </div>
    <p class="help">{tr("On peut l'appeler par son nom : «")} {s.name || "Jarvis"}{tr(", mets la cuisine à 20 degrés ».")} <button class="btn small" onclick={save}>{tr("Enregistrer le nom")}</button></p>
    <div class="field"><span>{tr("IA en relais")}</span><Toggle label={tr("Activer l'IA")} checked={s.enabled} onchange={(v) => s && (s.enabled = v)} /></div>

    <h3 class="sub">{tr("Quelle IA ?")}</h3>
    <div class="choices" role="radiogroup" aria-label={tr("Fournisseur d'IA")}>
      {#each PROVIDERS as p (p.id)}
        <button class="choice" class:on={s.provider === p.id} role="radio" aria-checked={s.provider === p.id} onclick={() => s && (s.provider = p.id)}>
          <b>{p.label}</b><small>{p.hint}</small>
        </button>
      {/each}
    </div>

    {#if s.provider === "chatgpt"}
      {#if s.chatgpt.connected}
        <p class="ok">{tr("Connecté à ChatGPT")}{s.chatgpt.email ? ` : ${s.chatgpt.email}` : ""}.</p>
        <div class="grid">
          <label class="field">
            <span>{tr("Modèle")}</span>
            <select class="input" bind:value={s.chatgpt.model}>
              {#if !models.some((m) => m.slug === s?.chatgpt.model)}<option value={s.chatgpt.model}>{s.chatgpt.model || tr("Automatique")}</option>{/if}
              {#each models as m (m.slug)}<option value={m.slug}>{m.name}</option>{/each}
            </select>
          </label>
        </div>
        <div class="row">
          <button class="btn small" onclick={save}>{tr("Enregistrer")}</button>
          <button class="btn small" onclick={startChatGpt}>{tr("Changer de compte")}</button>
          <button class="btn small danger" onclick={disconnect}>{tr("Déconnecter")}</button>
        </div>
      {:else}
        <p class="help">{tr("Utilise ton forfait ChatGPT Plus ou Pro, sans clé API ni frais en plus.")}</p>
        <div class="row"><button class="btn primary small" onclick={startChatGpt}>{tr("Continuer avec ChatGPT")}</button></div>
      {/if}
      {#if signin}
        <ol class="steps">
          <li>{tr("Dans l'onglet qui vient de s'ouvrir (sinon")} <a href={signin.url} target="_blank" rel="noopener">{tr("ouvre ce lien")}</a>{tr("), connecte-toi à ChatGPT et accepte.")}</li>
          <li>{tr("Le navigateur affiche ensuite « page inaccessible » sur une adresse qui commence par")} <code>http://127.0.0.1:1455</code> {tr(": c'est normal.")}</li>
          <li>{tr("Copie")} <b>{tr("toute")}</b> {tr("cette adresse depuis la barre d'adresse et colle-la ici.")}</li>
        </ol>
        <div class="paste">
          <input class="input" bind:value={pasted} placeholder="http://127.0.0.1:1455/auth/callback?code=…" autocomplete="off" />
          <button class="btn primary small" disabled={busy || !pasted.includes("code=")} onclick={finishChatGpt}>{busy ? tr("Connexion…") : tr("Valider")}</button>
        </div>
      {/if}
    {:else if s.provider === "deepseek"}
      <p class="help">{tr("Crée une clé sur")} <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener">platform.deepseek.com</a> {tr("(quelques euros de crédit suffisent pour des mois).")}</p>
      <div class="grid">
        <label class="field"><span>{tr("Clé d'API DeepSeek")}</span><input class="input" type="password" bind:value={s.deepseekKey} placeholder="sk-…" autocomplete="off" /></label>
        <label class="field"><span>{tr("Modèle")}</span><select class="input" bind:value={s.deepseekModel}><option value="deepseek-v4-flash">{tr("DeepSeek V4 Flash (rapide, le moins cher)")}</option><option value="deepseek-v4-pro">{tr("DeepSeek V4 Pro (plus fin)")}</option>{#if !["deepseek-v4-flash", "deepseek-v4-pro"].includes(s.deepseekModel)}<option value={s.deepseekModel}>{s.deepseekModel}</option>{/if}</select></label>
      </div>
      <div class="row"><button class="btn small" onclick={save}>{tr("Enregistrer")}</button></div>
    {:else}
      <div class="grid">
        <label class="field"><span>{tr("Clé d'API Anthropic")}</span><input class="input" type="password" bind:value={s.apiKey} placeholder="sk-ant-…" autocomplete="off" /></label>
        <label class="field"><span>{tr("Modèle")}</span><input class="input" bind:value={s.model} list="claude-models" /><datalist id="claude-models"><option value="claude-sonnet-5-5"></option><option value="claude-haiku-5-5"></option><option value="claude-opus-5-5"></option></datalist></label>
      </div>
      <div class="row"><button class="btn small" onclick={save}>{tr("Enregistrer")}</button></div>
    {/if}
  </section>
{/if}

<style>
  .pad {
    padding: 18px;
    display: grid;
    gap: 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px;
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .sub {
    margin: 4px 0 0;
    font-size: 0.95rem;
  }
  .choices {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
  }
  .choice {
    display: grid;
    gap: 2px;
    text-align: left;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid var(--line, #2a3442);
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .choice small {
    opacity: 0.7;
  }
  .choice.on {
    border-color: var(--accent, #ff6b2c);
    box-shadow: inset 0 0 0 1px var(--accent, #ff6b2c);
  }
  .ok {
    margin: 0;
    color: var(--ok, #4ade80);
  }
  .steps {
    margin: 0;
    padding-left: 20px;
    display: grid;
    gap: 4px;
    font-size: 0.92em;
  }
  .paste {
    display: flex;
    gap: 8px;
  }
  .paste input {
    flex: 1;
  }
</style>
