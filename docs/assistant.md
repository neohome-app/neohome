# Assistant NeoHome

Une bulle de discussion pour piloter et interroger la maison en français. Il ne fait **jamais** rien sans validation : il montre ce qu'il a compris (action ou scénario), et on clique sur « Faire maintenant » ou « Non ».

## Trois étages

```
Phrase ─► 1. Règles (src/assistant/assistant.ts)            instantané, sur la machine
            │ « Je n'ai pas compris »
            ▼
          2. IA en ligne (src/assistant/llm.ts)              si activée dans Réglages → Assistant
            │ pas d'IA, ou elle ne répond pas (clé refusée, limite, réseau…)
            ▼
          3. EmbeddingGemma (src/assistant/intents.ts)       secours, ~1 s sur un Pi 5, sur la machine
```

Le même `/api/assistant` sert l'appli web, l'iPhone et la télé : l'IA choisie vaut pour les trois.
Sur la télé, « lance Netflix », « ouvre YouTube »… sont traités par l'appli elle-même (applis installées sur la box), avant tout appel au serveur.

1. **Règles** : pièces, températures, heures, jours, chaudière, prises, scènes, mode de la maison, confort ressenti (« il fait froid dans le salon » → consigne +1 °C). Elles créent aussi les scénarios (« tous les matins à 7 h… », « quand il fait moins de 3 degrés dehors… »).
2. **IA en ligne**, au choix :
   - **ChatGPT** (« Sign in with ChatGPT », usage du forfait Plus/Pro) : bouton « Continuer avec ChatGPT », connexion dans le navigateur, puis on recopie dans NeoHome l'adresse `http://127.0.0.1:1455/auth/callback?…` sur laquelle le navigateur tombe (OpenAI impose un retour sur 127.0.0.1, que le serveur ne peut pas recevoir). Identité vérifiée (signature, nonce, PKCE), jeton renouvelé toutes les heures, appel `POST /v1/responses` en flux avec `store: false`. Déconnexion = révocation chez OpenAI.
   - **DeepSeek** : clé API, `https://api.deepseek.com/chat/completions`, modèle `deepseek-v4-flash` par défaut.
   - **Claude** : clé API Anthropic.
   Elle reçoit la phrase et la liste des pièces et appareils ; elle ne fait que proposer (actions et scénarios vérifiés par les schémas NeoHome, validation de l'utilisateur).
3. **Compréhension locale, en secours** : EmbeddingGemma transforme la phrase en vecteur et la rapproche de l'intention la plus proche d'un catalogue (`INTENTS`). L'intention la **réécrit** en une phrase que les règles comprennent, en gardant les pièces citées : « on se les gèle au salon » → « j'ai froid — Salon ». Les règles font le reste. Gemma ne décide donc jamais d'une action par lui-même.
   - score ≥ `EMBED_MIN_SCORE` (0,82) : proposition directe, précédée de « J'ai compris : « … » » ;
   - entre `EMBED_SUGGEST_SCORE` (0,7) et 0,82, ou deux intentions trop proches : « Tu voulais dire… ? » ;
   - en dessous, ou phrase « hors sujet » : « Je n'ai pas compris » (ou le message d'erreur de l'IA).

Sans serveur Gemma (machine trop petite, conteneur arrêté), l'étage 2 est simplement sauté.

## Enrichir le catalogue

Dans `src/assistant/intents.ts`, chaque intention a une phrase canonique (comprise par les règles) et des exemples en langage courant. Plus il y a d'exemples variés, mieux c'est. Le test `test/intents.test.ts` vérifie que chaque phrase canonique est bien comprise par les règles.

## Régler les seuils

Les scores dépendent du modèle. Pour voir ce que donne une phrase sur la machine :

```bash
curl -s http://127.0.0.1:1237/v1/embeddings -H 'content-type: application/json' \
  -d '{"input":["task: sentence similarity | query: on se les gèle","task: sentence similarity | query: j ai froid"]}' \
  | python3 -c 'import json,sys,math; a,b=[d["embedding"] for d in json.load(sys.stdin)["data"]]; print(sum(x*y for x,y in zip(a,b))/math.sqrt(sum(x*x for x in a)*sum(y*y for y in b)))'
```

Puis ajuster `EMBED_MIN_SCORE` / `EMBED_SUGGEST_SCORE` dans `.env`.

## Le serveur

Conteneur `embed` : image officielle `ghcr.io/ggml-org/llama.cpp:server`, modèle `ggml-org/embeddinggemma-300m-qat-q8_0-GGUF` téléchargé au premier démarrage dans `./models` (~330 Mo). API compatible OpenAI (`/v1/embeddings`), donc réutilisable par d'autres outils de la maison (mémoire d'un agent, n8n…).

Modèle de Google, soumis aux [conditions d'utilisation de Gemma](https://ai.google.dev/gemma/terms).
