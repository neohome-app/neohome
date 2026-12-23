<script lang="ts" module>
  type Card =
    | { type: "automation"; title: string; draft: unknown; sentence: string }
    | { type: "actions"; title: string; actions: unknown[]; confirm: string; danger?: boolean }
    | { type: "boiler-alert"; title: string; alert: { enabled: boolean; hours: number; onlyWhenDemand: boolean; noPower: boolean } }
    | { type: "link"; label: string; href: string }
    | { type: "gate"; deviceId: string; name: string };
  type Msg = { from: "me" | "bot"; text: string; cards?: Card[]; suggestions?: string[]; done?: Record<number, string> };

  // La conversation survit à la fermeture du panneau.
  const chat = $state<{ msgs: Msg[]; pending: string | undefined }>({
    msgs: [
      {
        from: "bot",
        text: tr("Bonjour 👋 Je suis l'assistant de la maison. Pose-moi une question ou dis-moi quoi faire, maintenant ou à heure fixe. Je te montre toujours ce que j'ai compris avant d'agir."),
        suggestions: [tr("La chaudière fonctionne ?"), tr("Quelle température dans le salon ?"), tr("Tous les matins à 7 h, rallume la chaudière et mets le salon à 20 degrés"), tr("Préviens-moi si le brûleur n'a pas démarré depuis 2 h")],
      },
    ],
    pending: undefined,
  });
</script>

<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { ArrowUp, Bot, Check, Mic, MicOff, Volume2, VolumeX, X } from "@lucide/svelte";
  import { tick } from "svelte";
  import { get, post, put } from "../lib/api";
  import { loadAll, toast } from "../lib/state.svelte";

  let { onclose }: { onclose: () => void } = $props();
  let text = $state("");
  let busy = $state(false);
  let list: HTMLDivElement;
  let input: HTMLInputElement;

  /* ---------- La voix : dicter la question, entendre la réponse ----------
   * Reconnaissance vocale du navigateur (Safari : sur l'appareil ; Chrome : service Google) et
   * synthèse vocale du système. Le micro exige une adresse sûre (https) : pas http://192.168.… */
  type Rec = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void; onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null };
  const RecCtor = typeof window !== "undefined" ? ((window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => Rec }).webkitSpeechRecognition) : undefined;
  const canListen = Boolean(RecCtor);
  const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
  const secure = typeof window === "undefined" || window.isSecureContext;
  let listening = $state(false);
  let heard = $state("");
  let rec: Rec | null = null;
  /** Réponses lues à voix haute (retenu dans ce navigateur). Activé d'office quand on parle au micro. */
  let speakOn = $state(false);
  try {
    speakOn = localStorage.getItem("neohome.assistant.voice") === "1";
  } catch {
    /* rien */
  }
  function setSpeak(v: boolean) {
    speakOn = v;
    if (!v && canSpeak) speechSynthesis.cancel();
    try {
      localStorage.setItem("neohome.assistant.voice", v ? "1" : "0");
    } catch {
      /* rien */
    }
  }

  function speak(t: string) {
    if (!speakOn || !canSpeak) return;
    // Sans les émojis ni les flèches, qui se lisent mal.
    const clean = t.replace(/[\p{Extended_Pictographic}\u{FE0F}→←*#]/gu, "");
    // Une longue réponse (une recette…) est lue phrase par phrase : Chrome coupe les trop longues.
    const parts = clean
      .split(/\n+|(?<=[.!?:;])\s+/)
      .map((x) => x.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (!parts.length) return;
    speechSynthesis.cancel();
    const fr = speechSynthesis.getVoices().find((v) => v.lang?.startsWith("fr"));
    for (const part of parts) {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = "fr-FR";
      if (fr) u.voice = fr;
      speechSynthesis.speak(u);
    }
  }

  /** « Oui » / « non » dits au micro répondent à la proposition en attente, s'il n'y en a qu'une. */
  const YES = /^(oui|ouais|vas[- ]?y|d'accord|ok(ay)?|c'est bon|valide|confirme|go)\b/i;
  const NO = /^(non|annule|laisse tomber|stop|pas maintenant)\b/i;
  function voiceAnswer(q: string): boolean {
    const last = chat.msgs.at(-1);
    if (!last || last.from !== "bot") return false;
    const open = (last.cards ?? []).map((c, i) => ({ c, i })).filter(({ c, i }) => c.type !== "link" && !last.done?.[i]);
    if (open.length !== 1) return false;
    const { c, i } = open[0]!;
    // Une action marquée dangereuse se valide au doigt, pas à la voix.
    if (YES.test(q) && !touchOnly(c)) {
      chat.msgs.push({ from: "me", text: q });
      void act(last, i, c);
      return true;
    }
    if (NO.test(q)) {
      chat.msgs.push({ from: "me", text: q });
      refuse(last, i);
      return true;
    }
    return false;
  }

  function listen() {
    if (!RecCtor) return;
    if (listening) {
      rec?.stop();
      return;
    }
    if (!secure) {
      toast(tr("Le micro ne marche qu'en https : ouvre NeoHome par son adresse sécurisée (celle de l'accès à distance, en https://)."), "info", 8000);
      return;
    }
    if (canSpeak) speechSynthesis.cancel();
    if (!speakOn) setSpeak(true);
    heard = "";
    rec = new RecCtor();
    rec.lang = "fr-FR";
    rec.interimResults = true;
    rec.continuous = false;
    let final = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) final += r[0]!.transcript;
        else interim += r[0]!.transcript;
      }
      heard = (final + interim).trim();
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") toast(tr("Micro refusé : autorise-le pour ce site dans le navigateur."), "error", 6000);
      else if (e.error !== "no-speech" && e.error !== "aborted") toast(`Micro : ${e.error}`, "error");
    };
    rec.onend = () => {
      listening = false;
      const q = (final || heard).trim();
      heard = "";
      rec = null;
      if (q && !voiceAnswer(q)) void send(q);
    };
    listening = true;
    rec.start();
  }

  $effect(() => {
    input?.focus();
  });

  // Nom de l'assistant (« Jarvis »…), choisi dans Réglages → Assistant IA.
  let name = $state(tr("Assistant"));
  $effect(() => {
    void get<{ name: string }>("/api/assistant/info")
      .then((i) => {
        name = i.name;
        const first = chat.msgs[0];
        if (first && first.from === "bot" && first.text.startsWith("Bonjour 👋 Je suis") && i.name !== "Assistant") {
          first.text = first.text.replace(/Je suis [^.]*?l'assistant de la maison/, `Je suis ${i.name}, l'assistant de la maison`);
        }
      })
      .catch(() => {});
  });

  async function scroll() {
    await tick();
    list?.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
  }

  async function send(t = text) {
    const q = t.trim();
    if (!q || busy) return;
    text = "";
    const history = chat.msgs.slice(1).slice(-8).map((m) => ({ from: m.from, text: m.text.slice(0, 1500) }));
    chat.msgs.push({ from: "me", text: q });
    busy = true;
    void scroll();
    try {
      const r = await post<{ text: string; cards?: Card[]; suggestions?: string[]; pending?: string }>("/api/assistant", { text: q, previous: chat.pending, history, cards: ["gate"] });
      chat.pending = r.pending;
      chat.msgs.push({ from: "bot", text: r.text, cards: r.cards, suggestions: r.suggestions });
      const open = (r.cards ?? []).filter((c) => c.type !== "link");
      speak(open.length === 1 && !touchOnly(open[0]!) ? `${r.text} Je le fais ? Dis oui ou non.` : open.length === 1 && open[0]!.type === "gate" ? `${r.text} Appuie sur le bouton pour confirmer.` : r.text);
    } catch (e) {
      const oups = tr("Oups : {v}", { v: (e as Error).message });
      chat.msgs.push({ from: "bot", text: oups });
      speak(oups);
    } finally {
      busy = false;
      void scroll();
    }
  }

  /** Ce qui ne se valide qu'au doigt : les actions dangereuses et la porte de garage. */
  const touchOnly = (c: Card) => (c.type === "actions" && !!c.danger) || c.type === "gate";

  async function act(m: Msg, i: number, c: Card) {
    try {
      let done = "";
      if (c.type === "automation") {
        const a = await post<{ id: string; name: string }>("/api/automations", c.draft);
        done = tr("✅ Scénario créé et activé : « {name} ».", { name: a.name });
        chat.msgs.push({ from: "bot", text: done, cards: [{ type: "link", label: tr("Voir ou modifier le scénario"), href: `#/automatismes/${a.id}` }] });
      } else if (c.type === "actions") {
        const r = await post<{ done: string[]; errors: string[] }>("/api/assistant/run", { actions: c.actions });
        done = r.errors.length ? tr("⚠️ {length} fait, {length2} en échec : {v}", { length: r.done.length, length2: r.errors.length, v: r.errors.join(" ; ") }) : tr("✅ C'est fait{v}.", { v: r.done.length ? ` : ${r.done.join(", ")}` : "" });
        chat.msgs.push({ from: "bot", text: done });
        speak(done);
        void loadAll();
      } else if (c.type === "gate") {
        await post(`/api/devices/${c.deviceId}/command`, { action: "pulse", value: true, confirm: true });
        done = tr("✅ {name} actionnée.", { name: c.name });
        chat.msgs.push({ from: "bot", text: done });
        speak(done);
      } else if (c.type === "boiler-alert") {
        await put("/api/boiler/alert", c.alert);
        done = tr("✅ Alerte réglée : {v} h sans allumage.", { v: c.alert.hours.toLocaleString(locale) });
        chat.msgs.push({ from: "bot", text: done });
      }
      m.done = { ...m.done, [i]: "ok" };
    } catch (e) {
      toast((e as Error).message, "error");
    }
    void scroll();
  }

  function refuse(m: Msg, i: number) {
    m.done = { ...m.done, [i]: "no" };
    chat.pending = undefined;
    chat.msgs.push({ from: "bot", text: tr("D'accord, je ne fais rien. Reformule si tu veux autre chose.") });
    speak("D'accord, je ne fais rien.");
    void scroll();
  }
</script>

<div class="scrim" onclick={onclose} aria-hidden="true"></div>
<aside class="panel chatbox" aria-label={name} data-busy>
  <header>
    <span class="av"><Bot size={18} /></span>
    <div class="grow"><b>{name}</b><small>{tr("Comprend le français de tous les jours · rien sans ton accord")}</small></div>
    {#if canSpeak}
      <button class="btn ghost small" onclick={() => setSpeak(!speakOn)} aria-pressed={speakOn} aria-label={speakOn ? tr("Ne plus lire les réponses") : tr("Lire les réponses à voix haute")} title={speakOn ? tr("Réponses lues à voix haute") : tr("Réponses en silence")}>
        {#if speakOn}<Volume2 size={18} />{:else}<VolumeX size={18} />{/if}
      </button>
    {/if}
    <button class="btn ghost small" onclick={() => { if (canSpeak) speechSynthesis.cancel(); onclose(); }} aria-label={tr("Fermer l'assistant")}><X size={18} /></button>
  </header>

  <div class="msgs" bind:this={list}>
    {#each chat.msgs as m, k (k)}
      <div class="msg {m.from}">
        <p>{m.text}</p>
        {#each m.cards ?? [] as c, i (i)}
          {#if c.type === "link"}
            <a class="link" href={c.href} onclick={onclose}>{c.label} →</a>
          {:else}
            <div class="card" class:danger={touchOnly(c)}>
              <b>{c.type === "automation" ? tr("Scénario proposé") : c.type === "boiler-alert" ? tr("Alerte chaudière") : c.type === "gate" ? tr("Porte de garage") : tr("Action")}</b>
              <span>{c.type === "gate" ? tr("{name} : elle s'ouvre si elle est fermée, et se ferme si elle est ouverte. Vérifie que rien ne gêne.", { name: c.name }) : c.type === "automation" ? c.sentence : c.type === "boiler-alert" ? tr("Brûleur arrêté depuis plus de {hours} h", { hours: c.alert.hours.toLocaleString(locale) }) + (c.alert.onlyWhenDemand ? tr(" (quand la maison demande de la chaleur)") : "") : c.title}</span>
              {#if m.done?.[i]}
                <span class="faint">{m.done[i] === "ok" ? tr("Validé") : tr("Annulé")}</span>
              {:else}
                <div class="btns">
                  <button class="btn small" class:primary={!touchOnly(c)} class:danger={touchOnly(c)} onclick={() => act(m, i, c)}>
                    <Check size={16} />
                    {c.type === "automation" ? tr("Créer le scénario") : c.type === "boiler-alert" ? tr("Activer l'alerte") : c.type === "gate" ? tr("Actionner la porte") : c.confirm}
                  </button>
                  <button class="btn small ghost" onclick={() => refuse(m, i)}>{tr("Non")}</button>
                </div>
              {/if}
            </div>
          {/if}
        {/each}
        {#if m.suggestions?.length && k === chat.msgs.length - 1}
          <div class="chips">
            {#each m.suggestions as s (s)}<button class="chip" onclick={() => send(s)}>{s}</button>{/each}
          </div>
        {/if}
      </div>
    {/each}
    {#if listening}<div class="msg me"><p class="faint">{heard || tr("Je t'écoute…")}</p></div>{/if}
    {#if busy}<div class="msg bot"><p class="faint">…</p></div>{/if}
  </div>

  <form onsubmit={(e) => (e.preventDefault(), send())}>
    {#if canListen}
      <button class="btn mic" class:on={listening} type="button" onclick={listen} aria-pressed={listening} aria-label={listening ? tr("Arrêter l'écoute") : tr("Parler à l'assistant")} title={secure ? tr("Parler") : tr("Le micro demande l'adresse https")}>
        {#if listening}<MicOff size={18} />{:else}<Mic size={18} />{/if}
      </button>
    {/if}
    <input class="input" bind:this={input} bind:value={text} placeholder={chat.pending ? tr("Ta réponse…") : tr("Ex. : mets la cuisine à 20 degrés")} aria-label={tr("Message à l'assistant")} maxlength="500" />
    <button class="btn primary send" type="submit" disabled={!text.trim() || busy} aria-label={tr("Envoyer")}><ArrowUp size={18} /></button>
  </form>
</aside>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 70;
    background: rgb(0 0 0 / 25%);
  }
  .chatbox {
    position: fixed;
    z-index: 71;
    right: 20px;
    bottom: 20px;
    width: min(420px, calc(100vw - 32px));
    height: min(640px, calc(100vh - 40px));
    display: grid;
    grid-template-rows: auto 1fr auto;
    box-shadow: var(--shadow-2);
    overflow: hidden;
  }
  header {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 12px 12px 12px 16px;
    border-bottom: 1px solid var(--line);
  }
  header small {
    display: block;
    color: var(--ink-3);
    font-size: 0.78rem;
  }
  .grow {
    flex: 1;
  }
  .av {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 11px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .msgs {
    overflow-y: auto;
    padding: 14px;
    display: grid;
    gap: 12px;
    align-content: start;
  }
  .msg {
    display: grid;
    gap: 8px;
    max-width: 92%;
  }
  .msg p {
    white-space: pre-line;
    padding: 10px 13px;
    border-radius: 16px;
    line-height: 1.4;
  }
  .msg.bot p {
    background: var(--bg-2);
    border-bottom-left-radius: 4px;
  }
  .msg.me {
    justify-self: end;
  }
  .msg.me p {
    background: var(--accent);
    color: #fff;
    border-bottom-right-radius: 4px;
  }
  .card {
    display: grid;
    gap: 6px;
    padding: 12px;
    border-radius: var(--r-m);
    border: 1px solid var(--accent);
    background: var(--panel);
  }
  .card.danger {
    border-color: var(--alert);
  }
  .card b {
    font-size: 0.78rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-3);
  }
  .btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .btn.danger {
    background: var(--alert);
    color: #fff;
    border-color: var(--alert);
  }
  .link {
    font-weight: 700;
    color: var(--accent);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    text-align: left;
    padding: 7px 11px;
    border-radius: 14px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    font-size: 0.88rem;
  }
  .chip:hover {
    border-color: var(--accent);
  }
  .mic.on {
    background: var(--danger, #e5484d);
    color: #fff;
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      box-shadow: 0 0 0 6px color-mix(in srgb, var(--danger, #e5484d) 30%, transparent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .mic.on {
      animation: none;
    }
  }
  form {
    display: flex;
    gap: 8px;
    padding: 10px;
    border-top: 1px solid var(--line);
  }
  form .input {
    flex: 1;
    min-width: 0;
  }
  .send {
    padding-inline: 12px;
  }
  @media (max-width: 899px) {
    .chatbox {
      inset: auto 0 0 0;
      width: 100%;
      height: min(85vh, 100dvh - 40px);
      border-radius: var(--r-l) var(--r-l) 0 0;
      padding-bottom: env(safe-area-inset-bottom);
    }
  }
</style>
