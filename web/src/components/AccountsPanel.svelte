<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Copy, KeyRound, Mail, Pencil, Plus, QrCode, Tablet, Trash, UserX } from "@lucide/svelte";
  import { del, get, patch, post } from "../lib/api";
  import { ago } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";
  import type { UserView } from "../lib/types";
  import Sheet from "./Sheet.svelte";

  /** Comptes (administrateur) : inviter, renvoyer un lien, changer le rôle, révoquer ; tablettes murales. */
  let users = $state<UserView[]>([]);
  let mailConfigured = $state(false);
  let mode = $state<"builtin" | "proxy">("builtin");

  type Form = {
    mode: "invite" | "edit" | "tablet";
    id?: string;
    isTablet?: boolean;
    name: string;
    email: string;
    role: "admin" | "member" | "guest";
    scope: "member" | "guest";
    from: string;
    to: string;
    rooms: string[];
    min: number;
    max: number;
  };
  let form = $state<Form | null>(null);
  let formOpen = $state(false);
  type Result = { title: string; link: string; expiresAt: number; mail?: { sent: boolean; error: string | null }; qr?: string; tablet?: boolean; join?: boolean; appReady?: boolean };
  let result = $state<Result | null>(null);
  let resultOpen = $state(false);
  let busy = $state(false);

  const ROLE: Record<string, string> = { admin: tr("Administrateur"), member: tr("Famille"), guest: tr("Invité"), tablet: tr("Tablette") };
  const STATUS: Record<string, [string, string]> = { invited: [tr("Invité"), "warn"], active: [tr("Actif"), "ok"], expired: [tr("Expiré"), "cold"], revoked: [tr("Révoqué"), "bad"] };
  const rooms = $derived(app.home?.rooms ?? []);
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? id;

  async function load() {
    try {
      const r = await get<{ users: UserView[]; mail: { configured: boolean }; mode: "builtin" | "proxy" }>("/api/users");
      users = r.users;
      mailConfigured = r.mail.configured;
      mode = r.mode;
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  $effect(() => {
    void load();
  });

  /* Dates : champ « datetime-local » ⇄ millisecondes. */
  const pad = (n: number) => String(n).padStart(2, "0");
  const toInput = (t: number | null) => {
    if (!t) return "";
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fromInput = (s: string) => (s ? new Date(s).getTime() : null);
  const at = (days: number, h: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(h, 0, 0, 0);
    return d.getTime();
  };
  const fmt = (t: number | null) => (t ? new Date(t).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "?");

  const heatedRooms = () => rooms.filter((r) => r.heaters > 0).map((r) => r.id);
  function openInvite() {
    form = { mode: "invite", name: "", email: "", role: "member", scope: "guest", from: toInput(at(0, 16)), to: toInput(at(2, 11)), rooms: heatedRooms(), min: 17, max: 21 };
    formOpen = true;
  }
  function openTablet() {
    form = { mode: "tablet", name: tr("Tablette de l'entrée"), email: "", role: "member", scope: "member", from: "", to: "", rooms: heatedRooms(), min: 17, max: 21 };
    formOpen = true;
  }
  function openEdit(u: UserView) {
    form = {
      mode: "edit",
      id: u.id,
      isTablet: u.role === "tablet",
      name: u.name,
      email: u.email ?? "",
      role: u.role === "tablet" ? "member" : u.role,
      scope: u.scope === "guest" ? "guest" : "member",
      from: toInput(u.validFrom ?? at(0, 16)),
      to: toInput(u.validTo ?? at(2, 11)),
      rooms: u.rooms.length ? [...u.rooms] : heatedRooms(),
      min: u.bounds.min,
      max: u.bounds.max,
    };
    formOpen = true;
  }

  const isGuestForm = (f: Form) => (f.mode === "tablet" || f.isTablet ? f.scope === "guest" : f.role === "guest");

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!form) return;
    const f = form;
    const guest = isGuestForm(f);
    if (guest && !f.rooms.length) return toast(tr("Choisis au moins une pièce"), "error");
    if (guest && f.min > f.max) return toast(tr("La température minimale doit être inférieure à la maximale"), "error");
    const g = guest ? { rooms: f.rooms, min: Number(f.min), max: Number(f.max), ...(f.mode === "tablet" || f.isTablet ? {} : { validFrom: fromInput(f.from), validTo: fromInput(f.to) }) } : {};
    busy = true;
    try {
      if (f.mode === "invite") {
        const r = await post<{ link: string; expiresAt: number; mail?: { sent: boolean; error: string | null }; qr?: string; join?: boolean; appReady?: boolean }>("/api/users", { name: f.name, email: f.email.trim(), role: f.role, ...g });
        show({ title: r.join ? tr("QR code d'accès de {name}", { name: f.name }) : tr("Invitation de {name}", { name: f.name }), ...r });
      } else if (f.mode === "tablet") {
        const r = await post<{ link: string; expiresAt: number; qr: string }>("/api/tablets", { name: f.name, scope: f.scope, ...g });
        show({ title: tr("Tablette « {name} »", { name: f.name }), ...r, tablet: true });
      } else {
        await patch(`/api/users/${f.id}`, { name: f.name, ...(f.isTablet ? { scope: f.scope } : { role: f.role }), ...g });
        toast(tr("Compte modifié"), "ok");
      }
      formOpen = false;
      await load();
    } catch (err) {
      toast((err as Error).message, "error", 8000);
    } finally {
      busy = false;
    }
  }

  function show(r: Result) {
    result = r;
    resultOpen = true;
  }

  async function resend(u: UserView) {
    busy = true;
    try {
      const r = await post<{ link: string; expiresAt: number; mail?: { sent: boolean; error: string | null }; qr?: string; join?: boolean; appReady?: boolean }>(`/api/users/${u.id}/resend`);
      show({ title: r.join ? tr("QR code d'accès de {name}", { name: u.name }) : u.role === "tablet" ? tr("Nouveau lien pour « {name} »", { name: u.name }) : u.status === "invited" ? tr("Invitation de {name}", { name: u.name }) : tr("Nouveau mot de passe pour {name}", { name: u.name }), ...r, tablet: u.role === "tablet" });
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    } finally {
      busy = false;
    }
  }

  async function revoke(u: UserView) {
    if (!confirm(tr("Révoquer l'accès de {name} ? {v} est déconnecté(e) tout de suite.", { name: u.name, v: u.role === "tablet" ? tr("La tablette") : tr("Cette personne") }))) return;
    try {
      await post(`/api/users/${u.id}/revoke`);
      toast(tr("Accès de {name} révoqué", { name: u.name }), "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 6000);
    }
  }

  async function remove(u: UserView) {
    if (!confirm(tr("Supprimer définitivement le compte de {name} de la liste ?", { name: u.name }))) return;
    try {
      await del(`/api/users/${u.id}`);
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(tr("Lien copié : colle-le dans un SMS ou WhatsApp"), "ok");
    } catch {
      toast(tr("Copie impossible : sélectionne le lien et copie-le à la main"), "error");
    }
  }

  const me = $derived(app.auth?.user?.id);
</script>

<section class="panel pad wide">
  <div class="headline">
    <h2>{tr("Comptes")}</h2>
    {#if mode === "builtin"}
      <div class="btns">
        <button class="btn primary small" onclick={openInvite}><Plus /> {tr("Inviter")}</button>
        <button class="btn small" onclick={openTablet}><Tablet /> {tr("Ajouter une tablette")}</button>
      </div>
    {/if}
  </div>
  {#if mode === "proxy"}
    <p class="note">{tr("Pour l'instant, tous ceux qui ont l'accès sont administrateurs. Pour inviter la famille ou des invités avec leurs propres droits, il faut activer les comptes personnels (voir docs/comptes.md).")}</p>
  {:else}
    <p class="muted">
      {tr("Chacun a son compte.")} <b>{tr("Famille")}</b> {tr(": voit tout et pilote le chauffage.")} <b>{tr("Invité")}</b> {tr(": quelques pièces, pendant son séjour, dans une fourchette de températures.")}
      {#if !mailConfigured}{tr("Les e-mails ne sont pas réglés : NeoHome te donnera le lien à envoyer toi-même.")}{/if}
    </p>
  {/if}

  <div class="list">
    {#each users as u (u.id)}
      {@const st = STATUS[u.status] ?? ["?", ""]}
      <div class="row user">
        <div class="grow">
          <div class="title">{u.name} {#if u.id === me}<span class="faint">{tr("(toi)")}</span>{/if}</div>
          <div class="sub">
            {u.email ?? (u.role === "tablet" ? tr("portée {v}", { v: u.scope === "guest" ? tr("invité") : tr("famille") }) : tr("par QR code"))}
            {#if u.scope === "guest"} · {u.rooms.map(roomName).join(", ")} · {u.bounds.min}–{u.bounds.max} °C{/if}
            {#if u.role === "guest"} {tr("· du {validFrom} au {validTo}", { validFrom: fmt(u.validFrom), validTo: fmt(u.validTo) })}{/if}
          </div>
          <div class="sub faint">{u.status === "invited" ? (u.linkExpiresAt ? tr("lien valable jusqu'au {linkExpiresAt}", { linkExpiresAt: fmt(u.linkExpiresAt) }) : tr("lien expiré : renvoie l'invitation")) : tr("dernière connexion : {lastLoginAt}", { lastLoginAt: ago(u.lastLoginAt) })}</div>
        </div>
        <span class="pill role-{u.role}">{ROLE[u.role]}</span>
        <span class="pill {st[1]}">{st[0]}</span>
        <div class="acts">
          {#if u.status !== "revoked" && u.status !== "expired" && mode === "builtin"}
            <button class="btn ghost small" disabled={busy} onclick={() => resend(u)} title={!u.email && u.role !== "tablet" ? tr("Nouveau QR code d'accès (pour un nouveau téléphone)") : u.status === "invited" ? tr("Renvoyer l'invitation") : tr("Envoyer un lien pour choisir un nouveau mot de passe")}>
              {#if !u.email && u.role !== "tablet"}<QrCode /> {tr("Nouveau QR")}{:else if u.status === "invited"}<Mail /> {tr("Renvoyer")}{:else}<KeyRound /> {tr("Nouveau lien")}{/if}
            </button>
          {/if}
          {#if u.status !== "revoked" && mode === "builtin"}<button class="btn ghost small" onclick={() => openEdit(u)} aria-label={tr("Modifier {name}", { name: u.name })}><Pencil /> {tr("Modifier")}</button>{/if}
          {#if u.status !== "revoked" && u.status !== "expired" && u.id !== me && mode === "builtin"}<button class="btn ghost small danger" onclick={() => revoke(u)}><UserX /> {tr("Révoquer")}</button>{/if}
          {#if u.status === "revoked" || u.status === "expired"}<button class="btn ghost small" onclick={() => remove(u)} aria-label={tr("Supprimer {name}", { name: u.name })}><Trash /></button>{/if}
        </div>
      </div>
    {:else}
      <p class="faint">{tr("Aucun compte pour l'instant.")}</p>
    {/each}
  </div>
</section>

<Sheet bind:open={formOpen} title={form?.mode === "invite" ? tr("Inviter quelqu'un") : form?.mode === "tablet" ? tr("Ajouter une tablette murale") : tr("Modifier le compte")}>
  {#if form}
    <form class="form" onsubmit={submit}>
      <label class="field"><span>{form.mode === "tablet" || form.isTablet ? tr("Nom de la tablette") : tr("Prénom ou nom")}</span><input class="input" bind:value={form.name} required maxlength="80" /></label>
      {#if form.mode === "invite"}
        <label class="field"><span>{tr("Adresse e-mail (facultative)")}</span><input class="input" type="email" bind:value={form.email} required={form.role === "admin"} /></label>
        {#if form.mode === "invite" && !form.email.trim() && form.role !== "admin"}<p class="help">{tr("Sans e-mail, NeoHome affiche un QR code : la personne le scanne avec son téléphone et entre directement dans la maison, sans mot de passe.")}</p>{/if}
      {/if}
      {#if form.mode === "tablet" || form.isTablet}
        <label class="field"><span>{tr("Ce que la tablette peut faire")}</span>
          <select class="input" bind:value={form.scope}>
            <option value="member">{tr("Comme la famille : tout voir et piloter")}</option>
            <option value="guest">{tr("Comme un invité : quelques pièces, températures limitées")}</option>
          </select>
        </label>
      {:else}
        <label class="field"><span>{tr("Rôle")}</span>
          <select class="input" bind:value={form.role} disabled={form.id === me}>
            <option value="member">{tr("Famille : voit tout, pilote le chauffage, crée des scènes")}</option>
            <option value="guest">{tr("Invité : quelques pièces, pendant son séjour")}</option>
            <option value="admin">{tr("Administrateur : tout, y compris les comptes et réglages")}</option>
          </select>
        </label>
      {/if}
      {#if isGuestForm(form)}
        {#if !(form.mode === "tablet" || form.isTablet)}
          <div class="two">
            <label class="field"><span>{tr("Arrivée")}</span><input class="input" type="datetime-local" bind:value={form.from} required /></label>
            <label class="field"><span>{tr("Départ")}</span><input class="input" type="datetime-local" bind:value={form.to} required /></label>
          </div>
          <p class="help">{tr("Le compte ne marche qu'entre ces deux dates, puis se ferme tout seul.")}</p>
        {/if}
        <fieldset class="rooms">
          <legend>{tr("Pièces autorisées")}</legend>
          {#each rooms as r (r.id)}
            <label class="check"><input type="checkbox" value={r.id} bind:group={form.rooms} /> {r.name}{#if !r.heaters}<span class="faint"> {tr("(sans chauffage)")}</span>{/if}</label>
          {/each}
        </fieldset>
        <div class="two">
          <label class="field"><span>{tr("Température mini (°C)")}</span><input class="input" type="number" step="0.5" min="5" max="28" bind:value={form.min} required /></label>
          <label class="field"><span>{tr("Température maxi (°C)")}</span><input class="input" type="number" step="0.5" min="5" max="28" bind:value={form.max} required /></label>
        </div>
      {/if}
      {#if form.mode === "invite"}<p class="help">{mailConfigured ? tr("Un e-mail part avec un lien pour choisir son mot de passe (valable 72 h, une seule fois).") : tr("Tu recevras un lien à envoyer toi-même (SMS, WhatsApp…). Valable 72 h, une seule fois.")}</p>{/if}
      {#if form.mode === "tablet"}<p class="help">{tr("NeoHome affiche ensuite un lien et un QR code, une seule fois : ouvre-le sur la tablette, elle restera connectée.")}</p>{/if}
      <button class="btn primary" type="submit" disabled={busy}>{form.mode === "invite" ? tr("Inviter") : form.mode === "tablet" ? tr("Créer le lien") : tr("Enregistrer")}</button>
    </form>
  {/if}
</Sheet>

<Sheet bind:open={resultOpen} title={result?.title ?? ""}>
  {#if result}
    <div class="result">
      {#if result.join}
        <p>{tr("Fais scanner ce QR code avec le téléphone de la personne (appareil photo, ou « Rejoindre une maison » dans l'appli NeoHome).")} <b>{tr("Il ne sert qu'une fois")}</b> {tr("et reste valable jusqu'au {expiresAt}.", { expiresAt: fmt(result.expiresAt) })}</p>
        {#if result.qr}<div class="qr">{@html result.qr}</div>{/if}
        {#if !result.appReady}<p class="note">{tr("Ce QR code mène à l'adresse de la maison sur le réseau local : il marche à la maison, dans le navigateur. Pour l'appli iPhone et depuis l'extérieur, allume l'accès à distance avant de le créer.")}</p>{/if}
      {:else if result.tablet}
        <p>{tr("Ouvre ce lien sur la tablette, ou scanne le QR code avec elle.")} <b>{tr("Il ne s'affiche qu'une fois")}</b> {tr("et ne sert qu'une fois (valable jusqu'au {expiresAt}).", { expiresAt: fmt(result.expiresAt) })}</p>
        {#if result.qr}<div class="qr">{@html result.qr}</div>{/if}
      {:else if result.mail?.sent}
        <p class="ok">{tr("E-mail envoyé. Le lien est valable jusqu'au {expiresAt}.", { expiresAt: fmt(result.expiresAt) })}</p>
        <p class="help">{tr("Tu peux aussi copier le lien et l'envoyer autrement :")}</p>
      {:else}
        <p class="note">{result.mail?.error ?? tr("E-mail non envoyé")}{tr(". Copie le lien et envoie-le par SMS ou WhatsApp (valable jusqu'au {expiresAt}, une seule fois).", { expiresAt: fmt(result.expiresAt) })}</p>
      {/if}
      <input class="input link" readonly value={result.link} onfocus={(e) => e.currentTarget.select()} aria-label={tr("Lien")} />
      <button class="btn primary" onclick={() => copy(result!.link)}><Copy /> {tr("Copier le lien")}</button>
    </div>
  {/if}
</Sheet>

<style>
  .pad {
    padding: 18px 20px;
    display: grid;
    gap: 12px;
  }
  .wide {
    grid-column: 1 / -1;
  }
  .headline {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .headline h2 {
    flex: 1;
    margin: 0;
  }
  .btns,
  .acts {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .user {
    flex-wrap: wrap;
    gap: 8px;
  }
  .user .grow {
    min-width: 220px;
  }
  .note {
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--amber-soft);
    color: var(--amber);
    font-weight: 600;
  }
  .ok {
    color: var(--moss);
    font-weight: 700;
  }
  .danger {
    color: var(--alert);
  }
  .role-admin {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .role-guest {
    background: var(--glacier-soft);
    color: var(--glacier);
  }
  .form {
    display: grid;
    gap: 12px;
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .rooms {
    border: 1px solid var(--line);
    border-radius: var(--r-s);
    padding: 10px 12px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 6px;
  }
  .rooms legend {
    font-weight: 700;
    padding: 0 4px;
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .result {
    display: grid;
    gap: 12px;
  }
  .qr {
    justify-self: center;
    width: min(260px, 70vw);
    background: #fff;
    padding: 10px;
    border-radius: 12px;
  }
  .qr :global(svg) {
    width: 100%;
    height: auto;
    display: block;
  }
  .link {
    font-family: ui-monospace, monospace;
    font-size: 0.85rem;
  }
  @media (max-width: 520px) {
    .two {
      grid-template-columns: 1fr;
    }
  }
</style>
