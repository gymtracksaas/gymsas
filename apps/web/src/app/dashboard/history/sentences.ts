import { formatMad, formatPrice, formatSiteDate } from "../../../lib/format.ts";
import { messageLabels } from "../_components/member-message/message-templates.ts";
import { messageLanguages } from "../_components/member-message/texts.ts";
import { memberDetailHref } from "../members/contracts.ts";
import { PROMOTIONS_PATH, audienceLabels } from "../promotions/contracts.ts";
import { roleDetailHref, UNKNOWN_PERMISSION_LABEL } from "../roles/contracts.ts";
import { permissionInFrench } from "../roles/permission-words.ts";
import { staffDetailHref } from "../staff/contracts.ts";
import type { HistoryChange, HistoryEntry } from "./contracts";

export const UNKNOWN_ACTOR_LABEL = "Auteur inconnu";
export const ERASED_VALUE_LABEL = "Valeurs effacées avec le membre";

const EMPTY_VALUE_LABEL = "Non renseigné";

const FIELD_LABELS: Readonly<Record<string, string>> = {
  fullName: "Nom complet",
  firstName: "Prénom",
  lastName: "Nom",
  phone: "Téléphone",
  email: "E-mail",
  status: "Statut",
  planName: "Formule",
  startDate: "Date de début",
  endDate: "Fin d’abonnement",
  name: "Nom",
  description: "Description",
  durationMonths: "Durée",
  price: "Prix",
  currency: "Devise",
  isActive: "Statut",
  roleName: "Rôle",
  timezone: "Fuseau horaire",
  cashPinRequired: "Code de caisse",
  insuranceEnabled: "Assurance",
  insuranceKind: "Type d’assurance",
  insurancePriceMinor: "Prix de l’assurance",
  insuranceRequired: "Assurance obligatoire",
  feeName: "Nom du frais", feePriceMinor: "Prix du frais", feeRequired: "Obligatoire", feeRepeatable: "Répétable", feeActive: "Statut du frais",
  reason: "Motif",
  audience: "Pour qui",
  offerPrice: "Prix spécial",
  amountOff: "Montant en moins",
  percentOff: "Réduction",
  startsOn: "Premier jour",
  endsOn: "Dernier jour",
  offerPlans: "Formules",
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  active: "Actif",
  inactive: "Inactif",
  expired: "Expiré",
  cancelled: "Annulé",
  suspended: "Suspendu",
};

function known(labels: Readonly<Record<string, string>>, key: string): string | null {
  return Object.hasOwn(labels, key) ? labels[key] : null;
}

function fieldLabel(field: string): string {
  return known(FIELD_LABELS, field) ?? "Autre information";
}

function fieldValue(field: string, value: string | null): string {
  if (value === null || value.trim() === "") return field === "roleName" ? "Aucun rôle personnalisé" : EMPTY_VALUE_LABEL;
  switch (field) {
    case "status":
      return known(STATUS_LABELS, value) ?? "Statut inconnu";
    case "startDate":
    case "endDate":
    case "startsOn":
    case "endsOn":
      return formatSiteDate(value) || value;
    case "durationMonths":
      return `${value} mois`;
    case "price":
    case "offerPrice":
    case "amountOff":
      return formatPrice(value) || value;
    case "percentOff":
      return `${value} %`;
    case "audience":
      return known(audienceLabels, value) ?? "Public inconnu";
    case "isActive":
      return value === "true" ? "Active" : "Inactive";
    case "insuranceEnabled":
      return value === "true" ? "Activée" : "Désactivée";
    case "insuranceKind":
      return known({ once: "Une seule fois", yearly: "12 mois", calendar: "Année civile" }, value) ?? value;
    case "feePriceMinor":
    case "insurancePriceMinor":
      return formatMad(value);
    case "feeActive":
      return value === "true" ? "Actif" : "Arrêté";
    case "feeRepeatable":
      return value === "true" ? "Répétable" : "Une seule fois";
    case "feeRequired":
    case "insuranceRequired":
    case "cashPinRequired":
      return value === "true" ? "Obligatoire" : "Facultatif";
    default:
      return value;
  }
}

function cleaned(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function targetName(entry: HistoryEntry): string | null {
  const named = entry.changes.find((change) => change.field === "name");
  return cleaned(entry.target.name) ?? cleaned(named?.to) ?? cleaned(named?.from);
}

function memberName(entry: HistoryEntry): string | null {
  return entry.member?.code ?? cleaned(entry.member?.name);
}

function despiteDuplicates({ duplicateCodes }: HistoryEntry): string {
  const codes = duplicateCodes.length ? ` (${duplicateCodes.join(", ")})` : "";
  return duplicateCodes.length > 1 ? `malgré des profils semblables${codes}` : `malgré un profil semblable${codes}`;
}

function ofMember(entry: HistoryEntry): string {
  const reference = memberName(entry);
  return reference ? `du membre ${reference}` : "d’un membre";
}

function fromName(name: string): string {
  return /^[aeiou]/i.test(name.normalize("NFD")) ? `d’${name}` : `de ${name}`;
}

function movedSites({ sites: moved }: HistoryEntry, sites: readonly { id: string; name: string }[]): string {
  const name = (id: string | undefined) => sites.find((site) => site.id.toLowerCase() === id?.toLowerCase())?.name ?? "un autre site";
  return `${fromName(name(moved?.removedIds[0]))} à ${name(moved?.addedIds[0])}`;
}

function ofPerson(entry: HistoryEntry): string {
  const name = targetName(entry);
  if (!name) return "d’une personne de l’équipe";
  return fromName(name);
}

function quoted(entry: HistoryEntry, noun: string, unnamed: string): string {
  const name = targetName(entry);
  return name ? `${noun} « ${name} »` : unnamed;
}

function termsSuffix(entry: HistoryEntry): string {
  const terms = entry.membershipTerms;
  if (!terms) return "";
  return ` : ${terms.planName}, ${formatMad(terms.priceMinor)}, du ${formatSiteDate(terms.startDate)} au ${formatSiteDate(terms.endDate)}`;
}

function changedMessage({ messageText }: HistoryEntry): string | null {
  const label = messageText && known(messageLabels, messageText.message);
  const language = messageLanguages.find(({ key }) => key === messageText?.language)?.label;
  return label && language ? `« ${label} » (${language})` : null;
}

function actionWords(entry: HistoryEntry, sites: readonly { id: string; name: string }[]): string {
  switch (entry.action) {
    case "member.updated":
      return `a modifié la fiche ${ofMember(entry)}`;
    case "member.answer_recorded":
      return `a noté la réponse ${ofMember(entry)}`;
    case "member.answer_resolved":
      return `a traité la réponse ${ofMember(entry)}`;
    case "member.duplicate_confirmed": {
      const reference = memberName(entry);
      return `a créé ${reference ? `le membre ${reference}` : "un membre"} ${despiteDuplicates(entry)}`;
    }
    case "member.site_moved": {
      const reference = memberName(entry);
      return `a déplacé ${reference ? `le membre ${reference}` : "un membre"} ${movedSites(entry, sites)}`;
    }
    case "member.archived":
    case "member.returned": {
      const reference = memberName(entry);
      return `a ${entry.action === "member.archived" ? "archivé" : "réactivé"} ${reference ? `le membre ${reference}` : "un membre"}`;
    }
    case "member.auto_archived": {
      const reference = memberName(entry);
      return `a archivé automatiquement ${reference ? `le membre ${reference}` : "un membre"}`;
    }
    case "member.auto_archive_kept": {
      const reference = memberName(entry);
      return `a gardé ${reference ? `le membre ${reference}` : "un membre"} : pas d’archivage automatique avant 6 mois`;
    }
    case "member_import.prepared": {
      const total = entry.importSummary?.totalRows;
      return total ? `a préparé un import de ${total} ligne${total > 1 ? "s" : ""}` : "a préparé un import de membres";
    }
    case "member_import.cancelled": {
      const summary = entry.importSummary;
      if (!summary) return "a annulé un import de membres";
      const plural = (count: number) => (count > 1 ? "s" : "");
      return `a annulé un import de ${summary.totalRows} ligne${plural(summary.totalRows)} (${summary.correctedRows} corrigée${plural(summary.correctedRows)}, ${summary.skippedRows} ignorée${plural(summary.skippedRows)})`;
    }
    case "member_import.imported": {
      const result = entry.importResult;
      if (!result) return "a terminé un import de membres";
      const plural = (count: number) => (count > 1 ? "s" : "");
      const extras: string[] = [];
      if (result.refused > 0) extras.push(`${result.refused} ligne${plural(result.refused)} refusée${plural(result.refused)}`);
      if (result.skipped > 0) extras.push(`${result.skipped} ligne${plural(result.skipped)} ignorée${plural(result.skipped)}`);
      if (result.waiting > 0) extras.push(`${result.waiting} ligne${plural(result.waiting)} en attente`);
      return `a importé ${result.imported} membre${plural(result.imported)}${extras.length ? ` (${extras.join(", ")})` : ""}`;
    }
    case "member_import.undone": {
      const undo = entry.importUndo;
      if (!undo) return "a annulé un import de membres";
      const plural = (count: number) => (count > 1 ? "s" : "");
      return `a annulé un import : ${undo.removed} membre${plural(undo.removed)} retiré${plural(undo.removed)}, ${undo.kept} conservé${plural(undo.kept)}`;
    }
    case "membership.updated":
      return `a modifié l’abonnement ${ofMember(entry)}`;
    case "membership.import_corrected": {
      const change = entry.changes.find((item) => item.field === "endDate");
      const from = change?.from ? formatSiteDate(change.from) : "";
      const to = change?.to ? formatSiteDate(change.to) : "";
      const dates = from && to ? ` : du ${from} au ${to}` : "";
      return `a corrigé la date reprise de l’abonnement ${ofMember(entry)}${dates}`;
    }
    case "membership.coverage_assigned": {
      const batch = entry.coverageBatch;
      if (!batch) return "a donné une formule à plusieurs membres";
      const plural = batch.count > 1 ? "s" : "";
      return `a donné la formule ${batch.planName} jusqu’au ${formatSiteDate(batch.endDate)} à ${batch.count} membre${plural}`;
    }
    case "closure.membership_extended":
      return `a étendu l’abonnement ${ofMember(entry)} après une fermeture`;
    case "closure.membership_undo":
      return `a annulé l’extension de l’abonnement ${ofMember(entry)} après une fermeture`;
    case "membership.recorded_unpaid":
      return `a enregistré un abonnement non payé${termsSuffix(entry)}`;
    case "membership.unpaid_cancelled":
      return `a annulé un abonnement non payé${termsSuffix(entry)}`;
    case "membership.payment_cancelled":
      return `a annulé un abonnement avec son paiement${termsSuffix(entry)}`;
    case "membership.settlement_cancelled":
      return `a annulé le règlement d’un abonnement${termsSuffix(entry)}`;
    case "membership.unpaid_again":
      return `a remis un abonnement en non payé${termsSuffix(entry)}`;
    case "payment.price_changed":
      return `a changé le prix d’un paiement ${ofMember(entry)}`;
    case "cash.exceptional.counted":
      return "a compté une caisse dont l’accès a été retiré";
    case "cash.exceptional.closed":
      return "a clôturé une caisse exceptionnellement";
    case "cash.handover.confirmed":
      return "a confirmé la remise de caisse";
    case "cash.handover.reopened":
      return "a rouvert une caisse pour un nouveau comptage";
    case "cash.handover.counted":
      return "a enregistré un nouveau comptage de caisse";
    case "cash.handover.noted":
      return "a enregistré le motif d’un écart de caisse";
    case "payment.reverse":
      return `a inversé un paiement ${entry.amountMinor === null ? "" : `de ${formatMad(entry.amountMinor)} `}${ofMember(entry)}`;
    case "payment.return":
      return `a enregistré l’argent rendu ${entry.amountMinor === null ? "" : `(${formatMad(entry.amountMinor)}) `}pour un paiement ${ofMember(entry)}`;
    case "payment.replace":
      return `a corrigé un paiement annulé : nouveau paiement ${entry.amountMinor === null ? "" : `de ${formatMad(entry.amountMinor)} `}${ofMember(entry)}`;
    case "membership_plan.created":
      return `a créé ${quoted(entry, "la formule", "une formule")}`;
    case "membership_plan.updated":
      return `a modifié ${quoted(entry, "la formule", "une formule")}`;
    case "fee.created":
      return `a créé ${quoted(entry, "le frais", "un frais")}`;
    case "fee.updated":
      return `a modifié ${quoted(entry, "le frais", "un frais")}`;
    case "fee.stopped":
      return `a arrêté ${quoted(entry, "le frais", "un frais")}`;
    case "offer.created":
      return `a créé ${quoted(entry, "l’offre", "une offre")}`;
    case "offer.updated":
      return `a modifié ${quoted(entry, "l’offre", "une offre")}`;
    case "offer.started":
      return `a démarré ${quoted(entry, "l’offre", "une offre")}`;
    case "offer.stopped":
      return `a arrêté ${quoted(entry, "l’offre", "une offre")}`;
    case "offer.deleted":
      return `a supprimé ${quoted(entry, "l’offre", "une offre")}`;
    case "staff.schedule_replacement_accepted":
      return "a accepté un remplacement d’horaire";
    case "staff.schedule_swap_accepted":
      return "a accepté un échange d’horaires";
    case "staff.created":
      return `a ajouté ${targetName(entry) ?? "une personne"} à l’équipe`;
    case "staff_membership.deactivated":
      return `a désactivé le compte ${ofPerson(entry)}`;
    case "staff.assignment_changed":
      return `a modifié l’accès ${ofPerson(entry)}`;
    case "staff.cash_pin_reset":
      return `a réinitialisé le code de caisse ${ofPerson(entry)}`;
    case "staff.schedule_created":
      return `a ajouté un horaire au planning ${ofPerson(entry)}`;
    case "staff.schedule_changed":
      return `a modifié un horaire du planning ${ofPerson(entry)}`;
    case "staff_role.created":
      return `a créé ${quoted(entry, "le rôle", "un rôle")}`;
    case "staff_role.permissions_updated":
      return `a modifié les autorisations ${quoted(entry, "du rôle", "d’un rôle")}`;
    case "site.created":
      return `a ajouté ${quoted(entry, "le site", "un site")}`;
    case "site.updated":
      return `a modifié ${quoted(entry, "le site", "un site")}`;
    case "settings.insurance_updated":
      return "a modifié les réglages de l’assurance";
    case "settings.schedule_updated":
      return "a activé ou désactivé le planning";
    case "settings.organization_updated":
      return "a modifié le nom de la salle";
    case "settings.data_exported":
      return "a téléchargé les données de la salle";
    case "settings.report_downloaded":
      return "a téléchargé le rapport mensuel";
    case "settings.message_text_updated": {
      const changed = changedMessage(entry);
      return changed ? `a modifié le message ${changed}` : "a modifié un message WhatsApp";
    }
    case "settings.message_text_restored": {
      const changed = changedMessage(entry);
      return changed ? `a rétabli le texte par défaut du message ${changed}` : "a rétabli le texte par défaut d’un message WhatsApp";
    }
    case "settings.cash_pin_policy_updated": {
      const required = entry.changes.find((change) => change.field === "cashPinRequired")?.to;
      if (required === "true") return "a rendu le code de caisse obligatoire";
      if (required === "false") return "a rendu le code de caisse facultatif";
      return "a modifié le réglage du code de caisse";
    }
    default:
      return "a effectué une action dans la salle";
  }
}

export function historySentence(entry: HistoryEntry, sites: readonly { id: string; name: string }[]): string {
  const actor = entry.action === "member.auto_archived" ? "GymTrack"
    : entry.action === "member_import.prepared" ? "L’équipe GymTrack" : cleaned(entry.actor?.name) ?? UNKNOWN_ACTOR_LABEL;
  return `${actor} ${actionWords(entry, sites)}`;
}

export type HistoryDetail =
  | { kind: "change"; label: string; from: string; to: string }
  | { kind: "value"; label: string; value: string };

function changeDetail(change: HistoryChange, created: boolean): HistoryDetail | null {
  const label = fieldLabel(change.field);
  if (!created || change.from !== null) {
    return { kind: "change", label, from: fieldValue(change.field, change.from), to: fieldValue(change.field, change.to) };
  }
  return change.to === null ? null : { kind: "value", label, value: fieldValue(change.field, change.to) };
}

function permissionNames(keys: readonly string[]): string {
  return [...new Set(keys.map((key) =>
    permissionInFrench({ key, label: UNKNOWN_PERMISSION_LABEL, group: "", limitation: null }).label))].join(", ");
}

export function historyDetails(entry: HistoryEntry, sites: readonly { id: string; name: string }[]): HistoryDetail[] {
  const created = entry.action.endsWith(".created");
  const details = entry.changes.flatMap((change) => changeDetail(change, created) ?? []);
  const add = (label: string, value: string) => {
    if (value) details.push({ kind: "value", label, value });
  };
  const siteNames = (ids: readonly string[]) => ids.map((id) => historySiteName(id, sites)).join(", ");
  add("Montant", entry.amountMinor === null ? "" : formatMad(entry.amountMinor));
  if (entry.membershipTerms) {
    add("Formule", entry.membershipTerms.planName);
    add("Prix", formatMad(entry.membershipTerms.priceMinor));
    add("Date de début", formatSiteDate(entry.membershipTerms.startDate));
    add("Fin d’abonnement", formatSiteDate(entry.membershipTerms.endDate));
  }
  if (entry.coverageBatch) {
    add("Formule", entry.coverageBatch.planName);
    add("Fin d’abonnement", formatSiteDate(entry.coverageBatch.endDate));
    add("Membres", String(entry.coverageBatch.count));
  }
  add("Motif", cleaned(entry.reason) ?? "");
  if (entry.importSummary) {
    add("Lignes", String(entry.importSummary.totalRows));
    add("Prêtes", String(entry.importSummary.readyRows));
    add("Doublons", String(entry.importSummary.duplicateRows));
    add("À corriger", String(entry.importSummary.errorRows));
    add("Ignorées", String(entry.importSummary.skippedRows));
    add("Corrigées", String(entry.importSummary.correctedRows));
  }
  if (entry.importResult) {
    add("Membres importés", String(entry.importResult.imported));
    add("Lignes refusées", String(entry.importResult.refused));
    add("Lignes ignorées", String(entry.importResult.skipped));
    add("Lignes en attente", String(entry.importResult.waiting));
  }
  if (entry.importUndo) {
    add("Membres retirés", String(entry.importUndo.removed));
    add("Membres conservés", String(entry.importUndo.kept));
  }
  add(created ? "Autorisations" : "Autorisations ajoutées", permissionNames(entry.permissions?.added ?? []));
  add("Autorisations retirées", permissionNames(entry.permissions?.removed ?? []));
  if (entry.action !== "member.site_moved") {
    add(created ? "Sites" : "Sites ajoutés", siteNames(entry.sites?.addedIds ?? []));
    add("Sites retirés", siteNames(entry.sites?.removedIds ?? []));
  }
  add([...new Set(entry.erasedFields.map(fieldLabel))].join(", "), entry.erasedFields.length ? ERASED_VALUE_LABEL : "");
  return details;
}

export function historySiteName(siteId: string | null, sites: readonly { id: string; name: string }[]): string {
  if (siteId === null) return "Toute la salle";
  return sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase())?.name ?? "Site supprimé";
}

export interface HistoryLink {
  href: string;
  label: string;
}

function targetLink(entry: HistoryEntry, organizationId: string, sites: readonly { id: string }[]): HistoryLink | null {
  const { id, name, type } = entry.target;
  const scope = `?organization=${encodeURIComponent(organizationId)}`;
  switch (type) {
    case "membership":
    case "payment":
      return entry.membershipId && entry.member?.available
        ? { href: `/dashboard/memberships/${encodeURIComponent(entry.membershipId)}${scope}`, label: "Voir l’abonnement" }
        : null;
    case "membership_plan":
      return name === null ? null : { href: `/dashboard/plans/${encodeURIComponent(id)}${scope}`, label: "Voir la formule" };
    case "offer":
      return { href: `${PROMOTIONS_PATH}${scope}`, label: "Voir les promotions" };
    case "staff_membership":
      return { href: staffDetailHref(id, organizationId), label: "Voir la personne" };
    case "staff_role":
      return name === null ? null : { href: roleDetailHref(id, organizationId), label: "Voir le rôle" };
    case "site":
      return sites.some((site) => site.id.toLowerCase() === id.toLowerCase())
        ? { href: `/dashboard/sites${scope}`, label: "Voir les sites" }
        : null;
    default:
      return null;
  }
}

export function historyLinks(entry: HistoryEntry, organizationId: string, sites: readonly { id: string }[]): HistoryLink[] {
  const target = targetLink(entry, organizationId, sites);
  const member = entry.member?.available
    ? { href: memberDetailHref(entry.member.id, organizationId), label: "Voir le membre" }
    : null;
  return [target, member].filter((link) => link !== null);
}
