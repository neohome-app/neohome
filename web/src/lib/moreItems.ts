import type { Component } from "svelte";
import { Bell, Box, CalendarClock, Cpu, Flame, HeartPulse, History, LayoutGrid, Plus, Settings, Tablet } from "@lucide/svelte";
import { tr } from "./i18n";
import { hasBoiler, hasHeating } from "./house";
import { app, isAdmin } from "./state.svelte";

export interface MoreItem {
  href: string;
  icon: Component;
  label: string;
  sub: string;
}

/**
 * Ce qui n'a pas sa place dans les cinq entrées principales : tuiles de la page « Plus » (téléphone, tablette),
 * et suite de la colonne de gauche sur grand écran (où « Plus » disparaît, demande du 18/12).
 * À appeler dans un $derived : la liste suit la maison et le compte.
 */
export function moreItems(): MoreItem[] {
  const unread = app.home?.notifications.unread ?? 0;
  return [
    { href: "#/appareils", icon: LayoutGrid, label: tr("Appareils"), sub: tr("Tous les appareils, pièce par pièce"), show: true },
    { href: "#/ajouter", icon: Plus, label: tr("Ajouter un appareil"), sub: tr("Z-Wave, Zigbee, Matter, Wi-Fi"), show: isAdmin() },
    { href: "#/planning", icon: CalendarClock, label: tr("Planning du chauffage"), sub: tr("Les heures de chauffe de chaque pièce"), show: hasHeating(app.home) },
    { href: "#/energie", icon: Flame, label: tr("Chaudière"), sub: tr("Brûleur, consommation, réserve"), show: hasBoiler(app.home) },
    { href: "#/maison-3d", icon: Box, label: tr("Maison 3D"), sub: tr("La maison et ses pièces en volume"), show: Boolean(app.home?.house3d) },
    { href: "#/alertes", icon: Bell, label: unread ? tr("Alertes ({n})", { n: unread }) : tr("Alertes"), sub: tr("Ce que NeoHome t'a signalé"), show: true },
    { href: "#/activite", icon: History, label: tr("Activité"), sub: tr("Qui a fait quoi, et quand"), show: true },
    { href: "#/sante", icon: HeartPulse, label: tr("Santé"), sub: tr("Piles, appareils muets, sauvegardes"), show: true },
    { href: "#/reseau", icon: Cpu, label: tr("Réseau"), sub: tr("Z-Wave, Zigbee, Matter : réglages avancés"), show: isAdmin() },
    { href: "#/tablette", icon: Tablet, label: tr("Tablette murale"), sub: tr("L'écran simplifié pour une tablette au mur"), show: true },
    { href: "#/reglages", icon: Settings, label: tr("Réglages"), sub: tr("Maison, comptes, apparence, sauvegardes"), show: true },
  ]
    .filter((i) => i.show)
    .map(({ show: _show, ...i }) => i as MoreItem);
}
