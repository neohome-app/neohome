<script lang="ts">
  import { CloudUpload, Download, HardDriveUpload, History, Lock, Pencil, Plus, Trash2, Upload } from "@lucide/svelte";
  import Sheet from "./Sheet.svelte";
  import StepBar from "./StepBar.svelte";
  import Toggle from "./Toggle.svelte";
  import { get, post, put } from "../lib/api";
  import { locale, tr } from "../lib/i18n";
  import { toast } from "../lib/state.svelte";

  type DestType = "folder" | "webdav" | "s3" | "sftp" | "dropbox" | "gdrive";
  type Dest = { id: string; type: DestType; name: string; enabled: boolean; label?: string; connected?: boolean; [k: string]: unknown };
  type Settings = { enabled: boolean; at: string; passphrase: string; hasPassphrase: boolean; dropboxAppKey: string; googleDefault?: boolean; confort?: boolean; destinations: Dest[] };
  type Last = { at: number; file: string; bytes: number; encrypted: boolean; extras?: string[]; skipped?: string[]; remote: Record<string, string> } | null;
  type File = { file: string; at: number; bytes: number };

  /** Avancement d'une sauvegarde en cours, étape par étape (donné par le serveur). */
  type Progress = { step: number; steps: number; stage: "copy" | "encrypt" | "save" | "upload"; target?: string } | null;
  let data = $state<{ settings: Settings; last: Last; history: File[]; progress?: Progress; sent?: Record<string, number> } | null>(null);
  let progress = $state<Progress>(null);
  let watching = false;
  let form = $state<Settings | null>(null);
  let busy = $state(false);
  let restarting = $state(false);

  // Fenêtre « destination »
  let editOpen = $state(false);
  let edit = $state<Dest | null>(null);
  let isNew = $state(false);
  let testing = $state(false);
  let dropboxCode = $state("");
  let dropboxUrl = $state("");
  /** Destination déjà connectée dont on refait la connexion (autre compte, autre clé). */
  let reconnect = $state(false);
  // Google : code à saisir sur google.com/device, puis attente de l'autorisation
  let google = $state<{ code: string; url: string } | null>(null);
  let googleTimer: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    if (!editOpen && googleTimer) {
      clearTimeout(googleTimer);
      googleTimer = null;
      google = null;
    }
  });

  // Fenêtre « restaurer »
  let restoreOpen = $state(false);
  let restoreFile = $state<string | null>(null);
  let restoreUpload = $state<FileList | null>(null);
  let restorePass = $state("");
  let restoreConfirm = $state("");

  const TYPES: Array<{ type: DestType; label: string; hint: string }> = [
    { type: "gdrive", label: "Google Drive", hint: tr("Ton Google Drive : NeoHome n'accède qu'au dossier qu'il crée lui-même.") },
    { type: "sftp", label: "SFTP", hint: tr("Un autre serveur, un VPS, un NAS : hôte, utilisateur, mot de passe ou clé.") },
    { type: "s3", label: tr("Stockage en ligne (S3)"), hint: tr("Backblaze B2, Scaleway, OVH, Wasabi, AWS, MinIO : quelques centimes par mois.") },
    { type: "dropbox", label: "Dropbox", hint: tr("Ton compte Dropbox : NeoHome n'accède qu'à son propre dossier.") },
    { type: "webdav", label: "WebDAV", hint: "Nextcloud, Synology, kDrive, pCloud, Koofr…" },
    { type: "folder", label: tr("Dossier ou clé USB"), hint: tr("Un dossier monté sur la machine (clé USB, NAS).") },
  ];

  async function load() {
    data = await get("/api/backup");
    form = JSON.parse(JSON.stringify(data!.settings));
    // Une sauvegarde tourne déjà (celle de la nuit, ou lancée d'un autre écran) : on la suit aussi.
    if (data!.progress && !watching) void watch(true);
  }

  /**
   * Suit la sauvegarde en cours pour la barre de progression : une question légère au serveur toutes les
   * 700 ms, tant qu'il y a une sauvegarde (ou tant que la nôtre n'a pas répondu).
   */
  async function watch(reloadAfter = false) {
    if (watching) return;
    watching = true;
    try {
      let seen = false;
      for (;;) {
        const r = await get<{ progress: Progress }>("/api/backup/progress").catch(() => null);
        if (r) progress = r.progress;
        if (r?.progress) seen = true;
        // La nôtre : on attend sa réponse. Celle d'un autre : on s'arrête quand le serveur n'en annonce plus.
        if (reloadAfter ? !r?.progress : !busy) break;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      if (reloadAfter && seen) await load().catch(() => {});
    } finally {
      progress = null;
      watching = false;
    }
  }

  function stageLabel(p: NonNullable<Progress>): string {
    if (p.stage === "upload") return tr("envoi vers {name}", { name: p.target ?? "" });
    if (p.stage === "encrypt") return tr("chiffrement");
    if (p.stage === "save") return tr("enregistrement sur la machine");
    return tr("copie de la maison (base, réglages, radios)");
  }
  $effect(() => void load().catch((e) => toast((e as Error).message, "error")));

  async function save(settings = form) {
    try {
      await put("/api/backup/settings", settings);
      toast(tr("Réglages des sauvegardes enregistrés"), "ok");
      await load();
      return true;
    } catch (e) {
      toast((e as Error).message, "error", 8000);
      return false;
    }
  }

  async function runNow() {
    busy = true;
    void watch();
    try {
      const r = await post<NonNullable<Last>>("/api/backup/run");
      const failed = Object.entries(r.remote).filter(([, v]) => v !== "ok");
      const done = tr("Sauvegarde faite ({size}{v})", { size: size(r.bytes), v: r.encrypted ? tr(", chiffrée") : "" });
      toast(failed.length ? `${done} — ${tr("{n} envoi{v} en échec", { n: failed.length, v: failed.length > 1 ? "s" : "" })}` : Object.keys(r.remote).length ? `${done} ${tr("et envoyée")}` : done, failed.length ? "error" : "ok", 8000);
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }

  /** Connectée, et on ne refait pas la connexion : la fenêtre montre ce qui est enregistré. */
  const linked = $derived(Boolean(edit?.connected) && !reconnect);

  function addDest(type: DestType) {
    const id = `${type}-${Math.random().toString(36).slice(2, 7)}`;
    const base: Dest = { id, type, name: TYPES.find((t) => t.type === type)!.label, enabled: true, prune: true };
    const extra: Record<DestType, Record<string, unknown>> = {
      folder: { path: "" },
      webdav: { url: "", user: "", password: "" },
      s3: { endpoint: "", region: "", bucket: "", prefix: "neohome", accessKey: "", secretKey: "" },
      sftp: { host: "", port: 22, user: "", password: "", privateKey: "", path: "neohome-sauvegardes" },
      dropbox: { appKey: form?.dropboxAppKey ?? "", folder: "maison" },
      gdrive: { clientId: "", clientSecret: "", folder: "NeoHome" },
    };
    edit = { ...base, ...extra[type] };
    isNew = true;
    reconnect = false;
    dropboxCode = "";
    dropboxUrl = "";
    google = null;
    editOpen = true;
  }
  function editDest(d: Dest) {
    edit = JSON.parse(JSON.stringify(d));
    isNew = false;
    reconnect = false;
    dropboxCode = "";
    dropboxUrl = "";
    editOpen = true;
  }
  async function testDest() {
    if (!edit) return;
    testing = true;
    try {
      const r = await post<{ hostKey?: string }>("/api/backup/test", strip(edit));
      toast(`${tr("Connexion réussie ✓")}${r.hostKey ? ` — ${tr("empreinte du serveur : {key}", { key: r.hostKey })}` : ""}`, "ok", 8000);
      if (r.hostKey) edit.hostKey = r.hostKey;
    } catch (e) {
      toast((e as Error).message, "error", 10000);
    } finally {
      testing = false;
    }
  }
  const strip = (d: Dest) => {
    const { label: _l, connected: _c, builtin: _b, ...rest } = d;
    return rest;
  };
  async function keepDest() {
    if (!edit || !form) return;
    const list = form.destinations.filter((d) => d.id !== edit!.id).map(strip);
    if (await save({ ...form, destinations: [...list, strip(edit)] } as Settings)) editOpen = false;
  }
  async function removeDest(d: Dest) {
    if (!form || !confirm(tr("Ne plus envoyer les sauvegardes vers « {name} » ? (Les fichiers déjà envoyés restent là-bas.)", { name: String(d.name || d.label) }))) return;
    await save({ ...form, destinations: form.destinations.filter((x) => x.id !== d.id).map(strip) } as Settings);
  }
  async function toggleDest(d: Dest, v: boolean) {
    if (!form) return;
    await save({ ...form, destinations: form.destinations.map((x) => strip(x.id === d.id ? { ...x, enabled: v } : x)) } as Settings);
  }
  async function dropboxOpen() {
    if (!edit) return;
    try {
      const r = await post<{ url: string }>("/api/backup/dropbox/start", { id: edit.id, appKey: edit.appKey });
      dropboxUrl = r.url;
      window.open(r.url, "_blank", "noopener");
    } catch (e) {
      toast((e as Error).message, "error", 8000);
    }
  }
  async function dropboxConnect() {
    if (!edit) return;
    // Le code n'est valable que pour la demande ouverte depuis cette fenêtre : sans « Ouvrir Dropbox », rien à échanger.
    if (!dropboxUrl) return toast(tr("Clique d'abord sur « Ouvrir Dropbox » et autorise NeoHome : Dropbox affiche alors le code à coller ici."), "error", 8000);
    try {
      await post("/api/backup/dropbox/finish", { id: edit.id, code: dropboxCode, name: edit.name, folder: edit.folder });
      toast(tr("Dropbox connecté ✓"), "ok");
      editOpen = false;
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 8000);
    }
  }

  async function googleConnect() {
    if (!edit) return;
    try {
      const r = await post<{ code: string; url: string; interval: number }>("/api/backup/google/start", { id: edit.id, clientId: edit.clientId || undefined, clientSecret: edit.clientSecret || undefined, name: edit.name, folder: edit.folder });
      google = { code: r.code, url: r.url };
      const id = edit.id;
      const poll = async () => {
        try {
          const p = await post<{ pending: boolean }>("/api/backup/google/poll", { id });
          if (!p.pending) {
            google = null;
            googleTimer = null;
            toast(tr("Google Drive connecté ✓"), "ok");
            editOpen = false;
            await load();
            return;
          }
          googleTimer = setTimeout(poll, Math.max(5, r.interval) * 1000);
        } catch (e) {
          google = null;
          googleTimer = null;
          toast((e as Error).message, "error", 8000);
        }
      };
      googleTimer = setTimeout(poll, Math.max(5, r.interval) * 1000);
    } catch (e) {
      toast((e as Error).message, "error", 10000);
    }
  }

  function askRestore(file: string | null) {
    restoreFile = file;
    restoreUpload = null;
    restorePass = "";
    restoreConfirm = "";
    restoreOpen = true;
  }
  async function doRestore() {
    busy = true;
    try {
      if (restoreFile) {
        await post("/api/backup/restore", { file: restoreFile, passphrase: restorePass || undefined });
      } else {
        const f = restoreUpload?.[0];
        if (!f) throw new Error(tr("Choisis un fichier de sauvegarde"));
        const res = await fetch("/api/backup/restore/upload", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/octet-stream", ...(restorePass ? { "x-backup-passphrase": encodeURIComponent(restorePass) } : {}) },
          body: f,
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((d as { error?: string }).error ?? tr("Erreur {status}", { status: res.status }));
      }
      restoreOpen = false;
      restarting = true;
      // NeoHome redémarre : on attend qu'il réponde de nouveau, puis on recharge.
      await new Promise((r) => setTimeout(r, 4000));
      for (let i = 0; i < 60; i++) {
        try {
          if ((await fetch("/health")).ok) break;
        } catch {
          /* pas encore */
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      location.reload();
    } catch (e) {
      toast((e as Error).message, "error", 10000);
    } finally {
      busy = false;
    }
  }

  const when = (t: number) => new Date(t).toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const size = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} ${tr("Mo")}` : `${Math.max(1, Math.round(b / 1024))} ${tr("Ko")}`);
  const summary = (d: Dest) =>
    d.type === "folder" ? String(d.path) : d.type === "webdav" ? String(d.url) : d.type === "s3" ? `${d.bucket} · ${String(d.endpoint).replace(/^https?:\/\//, "")}` : d.type === "sftp" ? `${d.user}@${d.host}:${d.path}` : d.type === "gdrive" ? (d.connected ? `${tr("Connecté")}${d.account ? ` (${d.account})` : ""} · ${tr("dossier {name}", { name: String(d.folder) })}` : tr("Pas encore connecté")) : d.connected ? `${tr("Connecté")}${d.account ? ` (${d.account})` : ""}` : tr("Pas encore connecté");
  // Ce que la dernière sauvegarde a emporté en plus de la base. Installation par paquet : extra/etc (réglages et
  // clés Z-Wave), extra/zwave, extra/zigbee, extra/matter. Docker : ce qui est monté (extra/zwave, extra/env).
  const parts = $derived.by(() => {
    const x = data?.last?.extras ?? [];
    const has = (prefix: string) => x.some((n) => n.startsWith(prefix));
    return [
      has("extra/etc/") || has("extra/env/") ? tr("réglages") : "",
      has("extra/zwave/") || x.some((n) => n.endsWith("zwave.env") || n.includes(".env.zwave")) ? "Z-Wave" : "",
      has("extra/zigbee/") ? "Zigbee" : "",
      has("extra/matter/") ? "Matter" : "",
    ].filter(Boolean);
  });
</script>

<section class="panel pad">
  <h2>{tr("Sauvegardes")}</h2>
  {#if restarting}
    <p class="state">♻️ {tr("Restauration en cours : NeoHome redémarre, la page se rechargera toute seule…")}</p>
  {:else if !data || !form}
    <p class="muted">{tr("Chargement…")}</p>
  {:else}
    <p class="state">
      {#if data.last}
        {tr("Dernière :")} <b>{when(data.last.at)}</b> · {size(data.last.bytes)} · {data.last.encrypted ? tr("chiffrée 🔒") : tr("non chiffrée")}
        {#if data.last.extras}· {parts.length ? tr("avec la base : {parts} ✓", { parts: parts.join(", ") }) : tr("⚠ la base seule : ni réglages, ni réseaux radio")}{/if}
        {#if data.last.skipped?.length}<br />⚠ {tr("Illisibles, donc pas sauvegardés : {files}. Sur la machine : sudo neohome-setup (ou install.sh avec Docker) remet les droits.", { files: data.last.skipped.join(", ") })}{/if}
      {:else}
        {tr("Aucune sauvegarde faite par NeoHome pour l'instant.")}
      {/if}
    </p>
    <div class="row">
      <button class="btn primary small" disabled={busy} onclick={runNow}><HardDriveUpload /> {busy ? tr("Sauvegarde…") : tr("Sauvegarder maintenant")}</button>
      {#if data.history[0]}<a class="btn small" href="/api/backup/files/{data.history[0].file}" download><Download /> {tr("Télécharger la dernière")}</a>{/if}
    </div>
    {#if busy || progress}
      <StepBar
        name={tr("Sauvegarde en cours")}
        pct={progress ? Math.round(((progress.step - 0.5) / progress.steps) * 100) : 4}
        label={progress ? `${tr("Étape {step} sur {steps}", { step: progress.step, steps: progress.steps })} : ${stageLabel(progress)}` : tr("Sauvegarde en cours…")}
      />
    {/if}

    <div class="grid">
      <div class="field"><span>{tr("Chaque nuit")}</span><Toggle label={tr("Sauvegarde quotidienne")} checked={form.enabled} onchange={(v) => form && (form.enabled = v)} /></div>
      <label class="field"><span>{tr("À")}</span><input class="input" type="time" bind:value={form.at} /></label>
    </div>
    <label class="field">
      <span><Lock size={14} /> {tr("Phrase secrète (chiffrement)")}</span>
      <input class="input" type="password" bind:value={form.passphrase} placeholder={form.hasPassphrase ? tr("inchangée") : tr("aucune : sauvegardes non chiffrées, rien n'est envoyé hors de la machine")} autocomplete="new-password" />
      <span class="hint">{tr("Obligatoire pour envoyer hors de la machine. Note-la ailleurs (papier, gestionnaire de mots de passe) : sans elle, impossible de restaurer.")}</span>
    </label>
    <div class="row"><button class="btn small" onclick={() => save()}>{tr("Enregistrer")}</button></div>

    <h3><CloudUpload size={18} /> {tr("Hors de la machine")}</h3>
    <p class="help">{tr("Une sauvegarde qui reste sur la machine ne protège pas d'un disque ou d'une carte SD morte. Chaque sauvegarde part, chiffrée, vers les destinations ci-dessous ; NeoHome y garde 7 jours, 4 semaines et 6 mois.")}</p>
    {#if form.confort === false}
      <!-- Décision du 21/12/2026 : l'envoi automatique hors de la machine fait partie de NeoHome Confort. -->
      <p class="note">{tr("Les envois automatiques hors de la machine font partie de NeoHome Confort.")} <a href="#/reglages?onglet=abonnement">{tr("Voir l'abonnement")}</a> · {tr("Sans abonnement, les sauvegardes restent sur la machine : télécharge-les ci-dessous pour les copier où tu veux. Restaurer est toujours possible.")}</p>
    {/if}
    {#each form.destinations as d (d.id)}
      {@const st = data.last?.remote[d.id]}
      {@const okAt = data.sent?.[d.id] ?? (st === "ok" ? data.last?.at : undefined)}
      <div class="dest">
        <div class="grow">
          <span class="title"><b>{d.name || d.label}</b> <span class="tag">{d.label}</span></span>
          <small>{summary(d)}</small>
          {#if d.reserve}<small class="muted">{tr("Réservé à NeoHome Confort")}</small>{/if}
          {#if st && st !== "ok"}<small class="ko">⚠ {tr(st)} · {when(data.last!.at)}</small>{/if}
          {#if okAt}<small class:ok={!st || st === "ok"}>{tr("Dernier envoi réussi ✓")} · {when(okAt)}</small>{/if}
        </div>
        <Toggle label={tr("Activée")} checked={d.enabled} onchange={(v) => toggleDest(d, v)} />
        <button class="btn ghost small" onclick={() => editDest(d)} aria-label={tr("Modifier")}><Pencil size={16} /></button>
        <button class="btn ghost small" onclick={() => removeDest(d)} aria-label={tr("Supprimer")}><Trash2 size={16} /></button>
      </div>
    {:else}
      <p class="muted">{tr("Aucune destination pour l'instant.")}</p>
    {/each}
    <div class="types">
      {#each TYPES as t (t.type)}
        <button class="btn small" onclick={() => addDest(t.type)} title={t.hint}><Plus size={14} /> {t.label}</button>
      {/each}
    </div>

    <h3><History size={18} /> {tr("Sur la machine")}</h3>
    {#if data.history.length}
      <div class="files">
        {#each data.history as f (f.file)}
          <div class="file">
            <span class="grow">{when(f.at)} <small>{size(f.bytes)}{f.file.endsWith(".nhb") ? ` · ${tr("chiffrée")}` : ""}</small></span>
            <a class="btn ghost small" href="/api/backup/files/{f.file}" download aria-label={tr("Télécharger")}><Download size={16} /></a>
            <button class="btn ghost small" onclick={() => askRestore(f.file)}>{tr("Restaurer")}</button>
          </div>
        {/each}
      </div>
    {:else}
      <p class="muted">{tr("Aucune sauvegarde sur la machine.")}</p>
    {/if}
    <div class="row"><button class="btn small" onclick={() => askRestore(null)}><Upload size={16} /> {tr("Restaurer depuis un fichier…")}</button></div>
  {/if}
</section>

<Sheet bind:open={editOpen} title={isNew ? tr("Nouvelle destination") : tr("Destination")}>
  {#if edit}
    <div class="form">
      <p class="help">{TYPES.find((t) => t.type === edit!.type)?.hint}</p>
      <label class="field"><span>{tr("Nom")}</span><input class="input" bind:value={edit.name} maxlength="80" /></label>
      {#if edit.type === "folder"}
        <label class="field"><span>{tr("Dossier (vu depuis NeoHome)")}</span><input class="input" bind:value={edit.path} placeholder="/media/usb" /></label>
      {:else if edit.type === "webdav"}
        <label class="field"><span>{tr("Adresse du dossier WebDAV")}</span><input class="input" bind:value={edit.url} placeholder="https://cloud.exemple.fr/remote.php/dav/files/moi/NeoHome" /></label>
        <label class="field"><span>{tr("Identifiant")}</span><input class="input" bind:value={edit.user} autocomplete="off" /></label>
        <label class="field"><span>{tr("Mot de passe d'application")}</span><input class="input" type="password" bind:value={edit.password} autocomplete="new-password" /></label>
      {:else if edit.type === "s3"}
        <label class="field"><span>{tr("Adresse (endpoint)")}</span><input class="input" bind:value={edit.endpoint} placeholder="https://s3.fr-par.scw.cloud" /></label>
        <div class="grid">
          <label class="field"><span>{tr("Région")}</span><input class="input" bind:value={edit.region} placeholder="fr-par" /></label>
          <label class="field"><span>{tr("Compartiment (bucket)")}</span><input class="input" bind:value={edit.bucket} /></label>
        </div>
        <label class="field"><span>{tr("Dossier dans le compartiment")}</span><input class="input" bind:value={edit.prefix} /></label>
        <label class="field"><span>{tr("Clé d'accès")}</span><input class="input" bind:value={edit.accessKey} autocomplete="off" /></label>
        <label class="field"><span>{tr("Clé secrète")}</span><input class="input" type="password" bind:value={edit.secretKey} autocomplete="new-password" /></label>
      {:else if edit.type === "sftp"}
        <div class="grid">
          <label class="field"><span>{tr("Serveur")}</span><input class="input" bind:value={edit.host} placeholder="vps.exemple.fr" /></label>
          <label class="field"><span>{tr("Port")}</span><input class="input" type="number" bind:value={edit.port} min="1" max="65535" /></label>
        </div>
        <label class="field"><span>{tr("Utilisateur")}</span><input class="input" bind:value={edit.user} autocomplete="off" /></label>
        <label class="field"><span>{tr("Mot de passe")}</span><input class="input" type="password" bind:value={edit.password} autocomplete="new-password" placeholder={tr("ou une clé privée ci-dessous")} /></label>
        <label class="field"><span>{tr("Clé privée (facultatif)")}</span><textarea class="input" rows="3" bind:value={edit.privateKey} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea></label>
        <label class="field"><span>{tr("Dossier sur le serveur")}</span><input class="input" bind:value={edit.path} /></label>
        {#if edit.hostKey}<span class="hint">{tr("Serveur reconnu : {key}", { key: String(edit.hostKey) })}</span>{/if}
      {:else if edit.type === "gdrive"}
        {#if linked}
          <!-- Destination déjà connectée : on revoit tout ce qui a été enregistré, pas un résumé. -->
          <p class="state">{edit.account ? tr("Connecté au compte {account} ✓", { account: String(edit.account) }) : tr("Connecté ✓")}</p>
          <label class="field"><span>{tr("Dossier dans Mon Drive")}</span><input class="input" bind:value={edit.folder} /></label>
          <p class="help">{tr("Si tu changes ce nom, NeoHome crée ce dossier dans ton Drive (ou reprend celui de ce nom qu'il a déjà créé). Les sauvegardes déjà envoyées restent dans l'ancien.")}</p>
          <div class="field">
            <span>{tr("Client Google utilisé")}</span>
            {#if edit.builtin}
              <p class="help">{tr("Celui fourni avec NeoHome.")}</p>
            {:else}
              <input class="input" value={String(edit.clientId ?? "")} readonly />
            {/if}
          </div>
          <div class="field">
            <span>{tr("Connexion")}</span>
            <div class="relink">
              <button class="btn small" onclick={() => (reconnect = true)}>{tr("Se reconnecter ou changer de compte")}</button>
              <p class="help">{tr("Pour passer à un autre compte Google, refais la connexion : NeoHome affichera un nouveau code à saisir.")}</p>
            </div>
          </div>
        {:else if google}
          <div class="devicecode">
            <span>{tr("Sur ton téléphone ou ordinateur, ouvre")}</span>
            <a href={google.url} target="_blank" rel="noopener"><b>{google.url.replace(/^https?:\/\//, "")}</b></a>
            <span>{tr("et saisis le code")}</span>
            <b class="code">{google.code}</b>
            <small>{tr("En attente de ton autorisation dans Google…")}</small>
          </div>
        {:else}
          <label class="field"><span>{tr("Dossier dans Mon Drive")}</span><input class="input" bind:value={edit.folder} /></label>
          {#if form?.googleDefault}
            <ol class="steps">
              <li>{tr("Clique sur « Se connecter à Google » : NeoHome affiche un code.")}</li>
              <li>{tr("Sur ton téléphone ou ton ordinateur, ouvre la page Google indiquée, choisis ton compte et saisis ce code.")}</li>
              <li>{tr("Accepte : c'est tout. Aucun mot de passe Google n'est donné à NeoHome.")}</li>
            </ol>
          {:else}
            <label class="field"><span>{tr("Identifiant du client OAuth Google")}</span><input class="input" bind:value={edit.clientId} placeholder="…apps.googleusercontent.com" autocomplete="off" /></label>
            <label class="field"><span>{tr("Code secret du client")}</span><input class="input" type="password" bind:value={edit.clientSecret} autocomplete="new-password" /></label>
            <details class="help">
              <summary>{tr("Créer un client Google (10 minutes, une seule fois)")}</summary>
              <ol class="steps">
                <li>{tr("Ouvre")} <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">console.cloud.google.com</a> {tr("et crée un projet (ex. « NeoHome »).")}</li>
                <li><a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">{tr("Active l'API Google Drive")}</a> {tr("pour ce projet.")}</li>
                <li>{tr("Google Auth Platform → « Premiers pas » : nom de l'appli, ton e-mail, type « Externe ». Puis, page « Audience », ajoute ton adresse dans « Utilisateurs tests ».")}</li>
                <li>{tr("« Clients » → « Créer un client » → type « Périphériques d'entrée TV et limitée ». Copie l'identifiant et le code secret ici.")}</li>
              </ol>
              <p class="faint small">{tr("Sans « Publier l'application », la connexion est à refaire tous les 7 jours. Pour publier, Google demande l'adresse d'un site et de ses règles de confidentialité (page « Branding »).")}</p>
              <p class="faint small">{tr("Les noms cités sont ceux de la page Google en français.")}</p>
            </details>
          {/if}
          <p class="help">{tr("NeoHome n'aura accès qu'au dossier qu'il crée : il ne voit pas le reste de ton Drive.")}</p>
        {/if}
      {:else if edit.type === "dropbox"}
        {#if linked}
          <p class="state">{edit.account ? tr("Connecté au compte {account} ✓", { account: String(edit.account) }) : tr("Connecté ✓")}</p>
          <label class="field"><span>{tr("Sous-dossier (une maison par sous-dossier)")}</span><input class="input" bind:value={edit.folder} /></label>
          <p class="help">{tr("Dans ton Dropbox, les sauvegardes sont dans Applications, puis le dossier de ton application, puis ce sous-dossier. Si tu changes ce nom, les prochaines iront dans le nouveau ; celles déjà envoyées restent où elles sont.")}</p>
          <div class="field">
            <span>{tr("Clé de l'application Dropbox")}</span>
            {#if edit.builtin}
              <p class="help">{tr("Celle fournie avec NeoHome.")}</p>
            {:else}
              <input class="input" value={String(edit.appKey ?? "")} readonly />
            {/if}
          </div>
          <div class="field">
            <span>{tr("Connexion")}</span>
            <div class="relink">
              <button class="btn small" onclick={() => (reconnect = true)}>{tr("Se reconnecter ou changer de compte")}</button>
              <p class="help">{tr("Le code donné par Dropbox ne sert qu'une fois : NeoHome ne le garde pas. Pour changer de compte ou de clé, refais la connexion.")}</p>
            </div>
          </div>
        {:else}
          <label class="field"><span>{tr("Sous-dossier (une maison par sous-dossier)")}</span><input class="input" bind:value={edit.folder} /></label>
          {#if !form?.dropboxAppKey}
            <label class="field"><span>{tr("Clé de l'application Dropbox")}</span><input class="input" bind:value={edit.appKey} placeholder={tr("clé de l'application créée sur dropbox.com/developers")} /></label>
            <details class="help">
              <summary>{tr("Pas encore de clé ? La créer (2 minutes, une seule fois)")}</summary>
              <ol class="steps">
                <li>{tr("Ouvre")} <a href="https://www.dropbox.com/developers/apps/create" target="_blank" rel="noopener">dropbox.com/developers/apps/create</a> {tr("(connecté à ton compte Dropbox).")}</li>
                <li>{tr("Choisis « Accès à portée limitée », puis « Dossier de l'application », et donne un nom (ex. « NeoHome Sauvegardes »).")}</li>
                <li>{tr("Onglet « Autorisations » : coche")} <code>files.metadata.read</code>, <code>files.content.write</code>, <code>files.content.read</code>, <code>account_info.read</code>, {tr("puis « Enregistrer les modifications ».")}</li>
                <li>{tr("Onglet « Paramètres » : copie la « Clé de l'application » et colle-la ci-dessus.")}</li>
              </ol>
              <p class="faint small">{tr("Les noms cités sont ceux de la page Dropbox en français : elle s'affiche dans la langue de ton compte Dropbox.")}</p>
            </details>
          {/if}
          <ol class="steps">
            <li><button class="btn small" onclick={dropboxOpen}>{tr("Ouvrir Dropbox")}</button> {tr("et autorise NeoHome")}{#if dropboxUrl} (<a href={dropboxUrl} target="_blank" rel="noopener">{tr("lien")}</a>){/if}.</li>
            <li>{tr("Dropbox affiche un code : colle-le ici.")}</li>
          </ol>
          <label class="field"><span>{tr("Code donné par Dropbox")}</span><input class="input" bind:value={dropboxCode} autocomplete="off" /></label>
        {/if}
      {/if}
      <!-- L'explication est écrite en clair à côté de l'interrupteur : seule, l'étiquette ne disait rien. -->
      <div class="field">
        <span>{tr("Vieilles sauvegardes")}</span>
        <div class="prune">
          <Toggle label={tr("Supprimer aussi les vieilles sauvegardes à cet endroit")} checked={edit.prune !== false} onchange={(v) => edit && (edit.prune = v)} />
          <p class="help">{edit.prune !== false ? tr("NeoHome supprime aussi les vieilles sauvegardes à cet endroit. Il garde celles des 7 derniers jours, puis une par semaine pendant 4 semaines et une par mois pendant 6 mois.") : tr("NeoHome ne supprime rien à cet endroit : les sauvegardes s'y accumulent, à toi de faire de la place.")}</p>
        </div>
      </div>
      <div class="row">
        {#if edit.type === "gdrive" && !linked}
          <button class="btn primary small" disabled={Boolean(google)} onclick={googleConnect}>{google ? tr("En attente…") : tr("Se connecter à Google")}</button>
        {:else if edit.type === "dropbox" && !linked}
          <button class="btn primary small" disabled={dropboxCode.trim().length < 4} onclick={dropboxConnect}>{tr("Connecter")}</button>
        {:else}
          <button class="btn small" disabled={testing} onclick={testDest}>{testing ? tr("Test…") : tr("Tester")}</button>
          <button class="btn primary small" onclick={keepDest}>{tr("Enregistrer")}</button>
        {/if}
      </div>
    </div>
  {/if}
</Sheet>

<Sheet bind:open={restoreOpen} title={tr("Restaurer une sauvegarde")}>
  <div class="form">
    {#if restoreFile}
      <p>{tr("Revenir à la sauvegarde du")} <b>{when(data?.history.find((f) => f.file === restoreFile)?.at ?? 0)}</b> ?</p>
    {:else}
      <label class="field"><span>{tr("Fichier de sauvegarde (.nhb, .tgz)")}</span><input class="input" type="file" accept=".nhb,.tgz,.db" bind:files={restoreUpload} /></label>
    {/if}
    <label class="field"><span>{tr("Phrase secrète de cette sauvegarde")}</span><input class="input" type="password" bind:value={restorePass} placeholder={tr("laisser vide si c'est la phrase actuelle")} autocomplete="off" /></label>
    <p class="help">
      {tr("Tout ce qui a changé depuis cette sauvegarde (réglages, scénarios, historique) sera perdu. NeoHome fait d'abord une sauvegarde de l'état actuel, puis redémarre (1 minute environ).")}
      {tr("D'ici, seule la base est remise en place : appareils, pièces, scénarios, planning, historique, comptes. Les réseaux radio et les réglages de la machine contenus dans l'archive servent à réinstaller une machine neuve, avec : sudo neohome-setup --restore fichier")}
    </p>
    <label class="field"><span>{tr("Écris ceci pour confirmer :")} <b>{tr("RESTAURER")}</b></span><input class="input" bind:value={restoreConfirm} autocomplete="off" /></label>
    <div class="row"><button class="btn danger small" disabled={busy || restoreConfirm.trim().toUpperCase() !== tr("RESTAURER").toUpperCase()} onclick={doRestore}>{busy ? tr("Restauration…") : tr("Restaurer")}</button></div>
  </div>
</Sheet>

<style>
  .prune {
    display: flex;
    gap: 12px;
    align-items: flex-start;
  }
  .prune .help {
    margin: 2px 0 0;
  }
  .pad {
    padding: 18px;
    display: grid;
    gap: 12px;
  }
  .state {
    margin: 0;
    color: var(--ink-2);
  }
  .row,
  .types {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 10px;
  }
  .field > span:first-child {
    display: inline-flex;
    gap: 5px;
    align-items: center;
  }
  .hint {
    font-size: 0.8rem;
    color: var(--ink-3);
  }
  h3 {
    margin: 10px 0 0;
    font-size: 1rem;
    display: inline-flex;
    gap: 6px;
    align-items: center;
  }
  .dest,
  .file {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-m);
  }
  .files {
    display: grid;
    gap: 6px;
  }
  .grow {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
  }
  .grow small {
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small.ok {
    color: var(--moss, #2f8f63);
  }
  small.ko {
    color: var(--alert, #e25555);
  }
  .title {
    display: flex;
    align-items: baseline;
    gap: 4px;
    min-width: 0;
  }
  .tag {
    font-size: 0.75rem;
    color: var(--ink-3);
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 0 6px;
    margin-left: 4px;
  }
  .form {
    display: grid;
    gap: 10px;
  }
  .devicecode {
    display: grid;
    gap: 6px;
    justify-items: center;
    text-align: center;
    padding: 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-m);
  }
  .devicecode .code {
    font-size: 1.8rem;
    letter-spacing: 0.12em;
  }
  .steps {
    margin: 0;
    padding-left: 18px;
    display: grid;
    gap: 6px;
  }
  .relink {
    display: grid;
    gap: 6px;
    justify-items: start;
  }
</style>
