import { findRooms, findTemp, norm, respond, type AssistantContext, type Reply } from "./assistant.js";

/**
 * Compréhension locale du langage courant, avec EmbeddingGemma (llama.cpp, sur la machine).
 *
 * Gemma ne décide de rien : il rapproche la phrase de l'utilisateur (« on se les gèle au salon »)
 * de l'intention la plus proche du catalogue, qui la réécrit en une phrase que l'assistant à règles
 * comprend (« j'ai froid — Salon »). Les règles font ensuite tout le reste : appareils, consignes,
 * confirmations. Rien n'est exécuté sans validation, et sans serveur Gemma on retombe simplement
 * sur les règles.
 */

export interface Intent {
  id: string;
  /** Phrase comprise par l'assistant à règles. */
  canonical: string;
  /** Recopier les pièces citées dans la phrase d'origine. */
  rooms?: boolean;
  /** Recopier la température citée. */
  temp?: boolean;
  /** Intention « hors sujet » : sert à écarter les phrases sans rapport avec la maison. */
  ignore?: boolean;
  examples: string[];
}

export const INTENTS: Intent[] = [
  {
    id: "plus-chaud",
    canonical: "j'ai froid",
    rooms: true,
    examples: ["on se les gèle", "c'est une glacière ici", "ça caille", "je suis gelée", "on crève de froid", "je grelotte", "réchauffe un peu", "un peu plus chaud s'il te plaît", "monte un peu le chauffage", "on se pèle", "brrr il fait pas chaud", "je suis frigorifié", "chauffe un peu plus", "je caille", "on caille ici", "il pèle", "j'ai les pieds gelés", "on a froid en haut"],
  },
  {
    id: "moins-chaud",
    canonical: "j'ai chaud",
    rooms: true,
    examples: ["on étouffe", "c'est un four ici", "on crève de chaud", "baisse un peu le chauffage", "il fait trop chaud ici", "c'est une étuve", "on transpire", "on cuit", "c'est un sauna", "chauffe moins"],
  },
  {
    id: "hors-gel",
    canonical: "mets en hors gel",
    rooms: true,
    examples: ["protège du gel", "chauffage au minimum sans geler", "mets juste de quoi ne pas geler", "personne ne dort là, mets le minimum", "laisse juste hors gel", "pièce inoccupée, chauffe au minimum"],
  },
  {
    id: "absent",
    canonical: "passe la maison en mode absent",
    examples: ["on s'en va", "on part en week-end", "on quitte la maison", "plus personne à la maison", "on ferme la maison", "on rentre en ville", "on part, mets la maison en veille", "je pars en vacances", "on décolle", "on lève le camp", "on y va, à la prochaine", "on s'en va demain matin"],
  },
  {
    id: "present",
    canonical: "passe la maison en mode présent",
    examples: ["on est arrivés", "on est de retour", "on arrive à la maison", "nous voilà", "retour à la maison", "on est revenus", "on débarque"],
  },
  {
    id: "chaudiere-on",
    canonical: "rallume la chaudière",
    examples: ["relance le chauffage central", "remets la chaudière en route", "fais repartir la chaudière", "remets le chauffage en marche", "redémarre le chauffage"],
  },
  {
    id: "chaudiere-off",
    canonical: "coupe la chaudière",
    examples: ["arrête le chauffage central", "plus besoin de la chaudière", "éteins tout le chauffage", "arrête de chauffer la maison", "on coupe le chauffage pour l'été"],
  },
  {
    id: "chaudiere-etat",
    canonical: "la chaudière fonctionne ?",
    examples: ["est-ce que ça chauffe", "le brûleur tourne ?", "la chaudière est en panne ?", "il y a du chauffage ?", "le fioul brûle en ce moment ?", "la chaudière démarre bien ?"],
  },
  {
    id: "dehors",
    canonical: "il fait combien dehors ?",
    examples: ["quel temps fait-il", "il gèle dehors ?", "il fait froid dehors ?", "c'est quoi la température extérieure", "il fait bon dehors ?"],
  },
  {
    id: "temperature",
    canonical: "quelle température ?",
    rooms: true,
    examples: ["il fait combien chez nous", "c'est à combien dans la maison", "quelle chaleur il fait", "donne-moi les températures", "il fait bon dedans ?"],
  },
  {
    id: "piles",
    canonical: "les piles ?",
    examples: ["faut-il changer des piles", "niveau des batteries", "une vanne est déchargée ?", "il reste de la batterie ?", "un radiateur a besoin de piles ?", "une tête n'a plus de jus", "batterie à plat", "une pile est morte ?", "un appareil est presque vide"],
  },
  {
    id: "en-panne",
    canonical: "quels appareils ne répondent pas ?",
    examples: ["un radiateur ne marche plus", "un truc est débranché ?", "y a un appareil qui ne répond plus", "tout fonctionne bien ?", "un capteur est perdu ?"],
  },
  {
    id: "ou-ca-chauffe",
    canonical: "quelles pièces chauffent ?",
    examples: ["où ça chauffe", "quels radiateurs sont ouverts", "ça chauffe où en ce moment", "quelles vannes sont ouvertes"],
  },
  {
    // Gemma donne des scores élevés même sans rapport (« quelle heure est-il » ≈ 0,80 avec « dehors ») :
    // ces exemples attirent les phrases hors sujet, qui repartent alors vers les règles / l'IA en ligne.
    id: "hors-sujet",
    canonical: "",
    ignore: true,
    examples: ["quelle heure est-il", "quel jour on est", "raconte-moi une blague", "donne-moi une recette de cuisine", "recette de la tarte aux pommes", "qui a gagné le match", "c'est quoi la capitale de la France", "traduis ce texte en anglais", "écris un mail", "combien font deux plus deux", "quel film regarder ce soir", "parle-moi de l'histoire de France", "comment vas-tu"],
  },
  {
    id: "aide",
    canonical: "aide",
    examples: ["tu sers à quoi", "comment ça marche", "qu'est-ce que je peux te demander", "tu sais faire quoi", "je ne sais pas quoi dire"],
  },
];

/** Consigne d'EmbeddingGemma pour comparer deux phrases (des deux côtés). */
const PROMPT = "task: sentence similarity | query: ";

export interface Embedder {
  /** null si le serveur ne répond pas. */
  embed(texts: string[]): Promise<number[][] | null>;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Serveur d'embeddings compatible OpenAI (llama.cpp `llama-server --embeddings`). */
export class HttpEmbedder implements Embedder {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
    private readonly timeoutMs = 5000,
  ) {}

  async embed(texts: string[]): Promise<number[][] | null> {
    const out: number[][] = [];
    try {
      for (let i = 0; i < texts.length; i += 32) {
        const res = await this.fetcher(`${this.baseUrl.replace(/\/+$/, "")}/v1/embeddings`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: texts.slice(i, i + 32), model: "embeddinggemma" }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { data?: Array<{ index: number; embedding: number[] }> };
        const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
        if (data.length !== Math.min(32, texts.length - i)) return null;
        out.push(...data.map((d) => d.embedding));
      }
      return out;
    } catch {
      return null;
    }
  }
}

function cosine(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface IntentMatch {
  intent: Intent;
  score: number;
  /** Écart avec la meilleure autre intention : petit = hésitation. */
  margin: number;
  runnerUp?: Intent;
}

export interface MatcherOptions {
  /** Au-dessus : on propose directement l'action (toujours avec validation). */
  minScore: number;
  /** Entre les deux : on demande « tu voulais dire… ? ». En dessous : pas compris. */
  suggestScore: number;
  /** Écart minimal avec la deuxième intention pour ne pas hésiter. */
  minMargin: number;
}

// Calibré sur le Pi5 avec embeddinggemma-300m-qat-q8_0 (04/11/2026).
export const DEFAULT_MATCHER: MatcherOptions = { minScore: 0.82, suggestScore: 0.7, minMargin: 0.03 };

export class IntentMatcher {
  private vectors: Promise<Array<{ intent: Intent; vec: number[] }> | null> | null = null;

  constructor(
    private readonly embedder: Embedder,
    private readonly opts: MatcherOptions = DEFAULT_MATCHER,
    private readonly intents: Intent[] = INTENTS,
  ) {}

  /** Calcule le catalogue (une fois). Un échec est retenté à la prochaine demande. */
  private catalog() {
    if (!this.vectors) {
      const phrases = this.intents.flatMap((intent) => [intent.canonical, ...intent.examples].map((text) => ({ intent, text })));
      this.vectors = this.embedder.embed(phrases.map((p) => PROMPT + p.text)).then((vecs) => (vecs ? phrases.map((p, i) => ({ intent: p.intent, vec: vecs[i]! })) : null));
      void this.vectors.then((v) => {
        if (!v) this.vectors = null;
      });
    }
    return this.vectors;
  }

  /** Prépare le catalogue au démarrage ; renvoie true si le serveur Gemma répond. */
  async warmup() {
    return Boolean(await this.catalog());
  }

  async match(text: string): Promise<IntentMatch | null> {
    const cat = await this.catalog();
    if (!cat) return null;
    const q = await this.embedder.embed([PROMPT + text]);
    if (!q?.[0]) return null;
    // Meilleur score par intention (son exemple le plus proche).
    const best = new Map<Intent, number>();
    for (const { intent, vec } of cat) best.set(intent, Math.max(best.get(intent) ?? -1, cosine(q[0], vec)));
    const ranked = [...best].sort((a, b) => b[1] - a[1]);
    const [first, second] = ranked;
    if (!first) return null;
    return { intent: first[0], score: first[1], margin: first[1] - (second?.[1] ?? 0), runnerUp: second?.[0] };
  }

  /** Phrase canonique, complétée des pièces / de la température de la phrase d'origine. */
  rewrite(intent: Intent, raw: string, ctx: AssistantContext, previous?: string) {
    const t = norm(previous ? `${previous} ; ${raw}` : raw);
    const parts = [intent.canonical.replace(/\s*\?$/, "")];
    if (intent.rooms) {
      const rooms = findRooms(t, ctx.rooms, ctx.devices);
      if (rooms === "all") parts.push("— toute la maison");
      else if (rooms) parts.push(`— ${rooms.map((r) => r.name).join(", ")}`);
    }
    if (intent.temp) {
      const temp = findTemp(t);
      if (temp !== null) parts.push(`à ${String(temp).replace(".", ",")} degrés`);
    }
    return parts.join(" ") + (intent.canonical.endsWith("?") ? " ?" : "");
  }

  /**
   * Réponse locale quand les règles n'ont pas compris ; null si Gemma est absent ou
   * ne trouve rien d'assez proche (l'IA en ligne, si elle est activée, prend alors le relais).
   */
  async resolve(raw: string, ctx: AssistantContext, previous?: string): Promise<Reply | null> {
    const m = await this.match(raw);
    if (!m || m.intent.ignore || m.score < this.opts.suggestScore) return null;
    const phrase = this.rewrite(m.intent, raw, ctx, previous);
    if (m.score < this.opts.minScore || m.margin < this.opts.minMargin) {
      const options = [phrase];
      if (m.runnerUp && !m.runnerUp.ignore && m.margin < this.opts.minMargin) options.push(this.rewrite(m.runnerUp, raw, ctx, previous));
      return { text: `Je ne suis pas sûr d'avoir compris 🤔 Tu voulais dire ${options.map((o) => `« ${o} »`).join(" ou ")} ?`, suggestions: options };
    }
    const r = respond(phrase, ctx);
    if (/^Je n'ai pas compris/.test(r.text)) return null;
    return { ...r, text: `J'ai compris : « ${phrase} ».\n${r.text}` };
  }
}
