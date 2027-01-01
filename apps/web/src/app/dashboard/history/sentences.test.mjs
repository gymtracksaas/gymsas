import assert from "node:assert/strict";
import test from "node:test";

import { ERASED_VALUE_LABEL, historyDetails, historyLinks, historySentence, historySiteName } from "./sentences.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(9);
const sites = [{ id: id(2), name: "Centre" }, { id: id(4), name: "Agdal" }];
const entry = (action, overrides = {}) => ({
  id: id(1), action, category: "member", createdAt: "2026-12-28T10:00:00.000Z", siteId: id(2),
  actor: { authUserId: id(10), name: "Karim Alaoui" }, member: null,
  target: { type: "member", id: id(3), name: null },
  membershipId: null, amountMinor: null, reason: null, changes: [], erasedFields: [], permissions: null, sites: null, duplicateCodes: [], membershipTerms: null, messageText: null, importSummary: null, importResult: null, ...overrides,
});
const member = { id: id(3), code: "124", name: "Amina B", available: true };
const membershipTerms = { planName: "Mensuel", priceMinor: "20000", startDate: "2026-12-01", endDate: "2026-12-31" };
const importSummary = { totalRows: 200, readyRows: 185, duplicateRows: 8, errorRows: 4, skippedRows: 3, correctedRows: 2 };
const importResult = { imported: 185, refused: 7, skipped: 3, waiting: 0 };
const named = (type, name) => ({ target: { type, id: id(6), name } });
const change = (field, from, to) => ({ field, from, to });
const texts = (value) => historyDetails(value, sites).map((detail) =>
  `${detail.label} : ${detail.kind === "change" ? `${detail.from} → ${detail.to}` : detail.value}`);

test("each action has its own French sentence", () => {
  for (const [action, overrides, expected] of [
    ["member.updated", { member }, "a modifié la fiche du membre 124"],
    ["member.duplicate_confirmed", { member, duplicateCodes: ["101"] }, "a créé le membre 124 malgré un profil semblable (101)"],
    ["member.duplicate_confirmed", { member, duplicateCodes: ["101", "118"] }, "a créé le membre 124 malgré des profils semblables (101, 118)"],
    ["member.duplicate_confirmed", {}, "a créé un membre malgré un profil semblable"],
    ["member.archived", { member }, "a archivé le membre 124"],
    ["member.archived", {}, "a archivé un membre"],
    ["member.returned", { member }, "a réactivé le membre 124"],
    ["member.site_moved", { member, sites: { removedIds: [id(2)], addedIds: [id(4)] } }, "a déplacé le membre 124 de Centre à Agdal"],
    ["member.site_moved", { member, sites: { removedIds: [id(4)], addedIds: [id(2)] } }, "a déplacé le membre 124 d’Agdal à Centre"],
    ["member.site_moved", { sites: { removedIds: [id(8)], addedIds: [id(2)] } }, "a déplacé un membre d’un autre site à Centre"],
    ["member_import.cancelled", { target: { type: "member_import", id: id(5), name: null }, importSummary }, "a annulé un import de 200 lignes (2 corrigées, 3 ignorées)"],
    ["member_import.cancelled", { target: { type: "member_import", id: id(5), name: null }, importSummary: { ...importSummary, totalRows: 1, correctedRows: 0, skippedRows: 1 } }, "a annulé un import de 1 ligne (0 corrigée, 1 ignorée)"],
    ["member_import.cancelled", { target: { type: "member_import", id: id(5), name: null } }, "a annulé un import de membres"],
    ["member_import.imported", { target: { type: "member_import", id: id(5), name: null }, importResult }, "a importé 185 membres (7 lignes refusées, 3 lignes ignorées)"],
    ["member_import.imported", { target: { type: "member_import", id: id(5), name: null }, importResult: { ...importResult, imported: 1, refused: 1, skipped: 1, waiting: 1 } }, "a importé 1 membre (1 ligne refusée, 1 ligne ignorée, 1 ligne en attente)"],
    ["member_import.imported", { target: { type: "member_import", id: id(5), name: null }, importResult: { imported: 0, refused: 0, skipped: 0, waiting: 0 } }, "a importé 0 membre"],
    ["member_import.imported", { target: { type: "member_import", id: id(5), name: null } }, "a terminé un import de membres"],
    ["membership.updated", { member }, "a modifié l’abonnement du membre 124"],
    ["membership.import_corrected", { member, membershipId: id(5), target: { type: "membership", id: id(5), name: null }, changes: [change("endDate", "2026-12-31", "2027-01-31")] }, "a corrigé la date reprise de l’abonnement du membre 124 : du 31/12/2026 au 31/01/2027"],
    ["membership.import_corrected", { member }, "a corrigé la date reprise de l’abonnement du membre 124"],
    ["membership.coverage_assigned", { target: { type: "membership_plan", id: id(6), name: "Mensuel" }, coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: 37 } }, "a donné la formule Mensuel jusqu’au 30/04/2027 à 37 membres"],
    ["membership.coverage_assigned", { target: { type: "membership_plan", id: id(6), name: "Mensuel" }, coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: 1 } }, "a donné la formule Mensuel jusqu’au 30/04/2027 à 1 membre"],
    ["membership.coverage_assigned", {}, "a donné une formule à plusieurs membres"],
    ["closure.membership_extended", { member }, "a étendu l’abonnement du membre 124 après une fermeture"],
    ["closure.membership_undo", { member }, "a annulé l’extension de l’abonnement du membre 124 après une fermeture"],
    ["membership.recorded_unpaid", { member, membershipTerms }, "a enregistré un abonnement non payé : Mensuel, 200,00\u00a0MAD, du 01/12/2026 au 31/12/2026"],
    ["membership.unpaid_cancelled", { member, membershipTerms }, "a annulé un abonnement non payé : Mensuel, 200,00\u00a0MAD, du 01/12/2026 au 31/12/2026"],
    ["membership.unpaid_cancelled", { member }, "a annulé un abonnement non payé"],
    ["membership.payment_cancelled", { member, membershipTerms }, "a annulé un abonnement avec son paiement : Mensuel, 200,00\u00a0MAD, du 01/12/2026 au 31/12/2026"],
    ["membership.settlement_cancelled", { member, membershipTerms }, "a annulé le règlement d’un abonnement : Mensuel, 200,00\u00a0MAD, du 01/12/2026 au 31/12/2026"],
    ["membership.unpaid_again", { member, membershipTerms }, "a remis un abonnement en non payé : Mensuel, 200,00\u00a0MAD, du 01/12/2026 au 31/12/2026"],
    ["payment.price_changed", { member, amountMinor: "25000" }, "a changé le prix d’un paiement du membre 124"],
    ["payment.reverse", { member, amountMinor: "20000" }, "a inversé un paiement de 200,00\u00a0MAD du membre 124"],
    ["payment.reverse", { member }, "a inversé un paiement du membre 124"],
    ["payment.return", { member, amountMinor: "20000" }, "a enregistré l’argent rendu (200,00\u00a0MAD) pour un paiement du membre 124"],
    ["payment.replace", { member, amountMinor: "20000" }, "a corrigé un paiement annulé : nouveau paiement de 200,00\u00a0MAD du membre 124"],
    ["membership_plan.created", named("membership_plan", "Mensuel"), "a créé la formule « Mensuel »"],
    ["membership_plan.updated", named("membership_plan", "Mensuel"), "a modifié la formule « Mensuel »"],
    ["fee.created", named("fee", "Carte"), "a créé le frais « Carte »"],
    ["fee.updated", named("fee", "Carte"), "a modifié le frais « Carte »"],
    ["fee.stopped", named("fee", null), "a arrêté un frais"],
    ["offer.created", named("offer", "Rentrée"), "a créé l’offre « Rentrée »"],
    ["offer.updated", named("offer", "Rentrée"), "a modifié l’offre « Rentrée »"],
    ["offer.started", named("offer", "Rentrée"), "a démarré l’offre « Rentrée »"],
    ["offer.stopped", named("offer", "Rentrée"), "a arrêté l’offre « Rentrée »"],
    ["offer.deleted", named("offer", null), "a supprimé une offre"],
    ["staff.created", named("staff_membership", "Salma"), "a ajouté Salma à l’équipe"],
    ["staff_membership.deactivated", named("staff_membership", "Salma"), "a désactivé le compte de Salma"],
    ["staff.assignment_changed", named("staff_membership", "Élise"), "a modifié l’accès d’Élise"],
    ["staff.cash_pin_reset", named("staff_membership", "Youssef"), "a réinitialisé le code de caisse de Youssef"],
    ["staff_role.created", named("staff_role", "Accueil"), "a créé le rôle « Accueil »"],
    ["staff_role.permissions_updated", named("staff_role", "Accueil"), "a modifié les autorisations du rôle « Accueil »"],
    ["site.created", named("site", "Agdal"), "a ajouté le site « Agdal »"],
    ["site.updated", named("site", "Agdal"), "a modifié le site « Agdal »"],
    ["settings.cash_pin_policy_updated", { changes: [change("cashPinRequired", "false", "true")] }, "a rendu le code de caisse obligatoire"],
    ["settings.cash_pin_policy_updated", { changes: [change("cashPinRequired", "true", "false")] }, "a rendu le code de caisse facultatif"],
    ["settings.data_exported", {}, "a téléchargé les données de la salle"],
    ["settings.report_downloaded", {}, "a téléchargé le rapport mensuel"],
    ["settings.cash_pin_policy_updated", {}, "a modifié le réglage du code de caisse"],
    ["settings.message_text_updated", { messageText: { message: "ending", language: "darija" } }, "a modifié le message « Fin d’abonnement proche » (Darija)"],
    ["settings.message_text_restored", { messageText: { message: "receipt", language: "fr" } }, "a rétabli le texte par défaut du message « Reçu » (Français)"],
    ["settings.message_text_updated", { messageText: { message: "insurance", language: "fr" } }, "a modifié un message WhatsApp"],
    ["settings.message_text_restored", {}, "a rétabli le texte par défaut d’un message WhatsApp"],
    ["locker.opened", {}, "a effectué une action dans la salle"],
  ]) assert.equal(historySentence(entry(action, overrides), sites), `Karim Alaoui ${expected}`);
});

test("missing names and codes never leave a hole or show an identifier", () => {
  for (const actor of [null, { authUserId: id(10), name: null }, { authUserId: id(10), name: " " }]) {
    assert.equal(historySentence(entry("member.updated", { actor, member }), sites), "Auteur inconnu a modifié la fiche du membre 124");
  }
  const sentence = (action, overrides) => historySentence(entry(action, overrides), sites).replace("Karim Alaoui ", "");
  assert.equal(sentence("member.updated", { member: { ...member, code: null } }), "a modifié la fiche du membre Amina B");
  assert.equal(sentence("payment.reverse", { member: { ...member, code: null, name: null, available: false } }), "a inversé un paiement d’un membre");
  assert.equal(sentence("staff_membership.deactivated", named("staff_membership", null)), "a désactivé le compte d’une personne de l’équipe");
  assert.equal(sentence("staff.created", named("staff_membership", null)), "a ajouté une personne à l’équipe");
  assert.equal(sentence("staff_role.permissions_updated", named("staff_role", null)), "a modifié les autorisations d’un rôle");
  assert.equal(sentence("membership_plan.created", { ...named("membership_plan", null), changes: [change("name", null, "Annuel")] }), "a créé la formule « Annuel »");
});

test("automatic archive lines name GymTrack and explain the six-month delay", () => {
  assert.equal(historySentence(entry("member.auto_archived", { actor: null, member }), sites), "GymTrack a archivé automatiquement le membre 124");
  assert.equal(historySentence(entry("member.auto_archived", { member }), sites), "GymTrack a archivé automatiquement le membre 124");
  assert.equal(historySentence(entry("member.auto_archived", { actor: null }), sites), "GymTrack a archivé automatiquement un membre");
  assert.equal(
    historySentence(entry("member.auto_archive_kept", { member }), sites),
    "Karim Alaoui a gardé le membre 124 : pas d’archivage automatique avant 6 mois",
  );
  assert.equal(
    historySentence(entry("member.auto_archive_kept", { actor: null })),
    "Auteur inconnu a gardé un membre : pas d’archivage automatique avant 6 mois",
  );
  assert.doesNotMatch(historySentence(entry("member.auto_archived", { actor: null, member }), sites), /Auteur inconnu/);
});

test("old and new values are written for people", () => {
  assert.deepEqual(texts(entry("member.updated", { changes: [change("phone", "+212600000001", null), change("status", "active", "inactive"), change("status", "active", "frozen")] })), [
    "Téléphone : +212600000001 → Non renseigné", "Statut : Actif → Inactif", "Statut : Actif → Statut inconnu",
  ]);
  assert.deepEqual(texts(entry("membership.updated", { changes: [change("endDate", "2026-12-31", "2027-01-31"), change("planName", "Mensuel", "Annuel")] })), [
    "Fin d’abonnement : 31/12/2026 → 31/01/2027", "Formule : Mensuel → Annuel",
  ]);
  assert.deepEqual(texts(entry("membership_plan.updated", { changes: [change("price", "200.00", "12000.00"), change("durationMonths", "1", "12"), change("isActive", "true", "false")] })), [
    "Prix : 200,00\u00a0MAD → 12\u00a0000,00\u00a0MAD", "Durée : 1 mois → 12 mois", "Statut : Active → Inactive",
  ]);
  assert.deepEqual(texts(entry("staff.assignment_changed", { changes: [change("roleName", null, "Accueil")] })), ["Rôle : Aucun rôle personnalisé → Accueil"]);
  assert.deepEqual(texts(entry("locker.opened", { changes: [change("toString", "1", "2")] })), ["Autre information : 1 → 2"]);
  assert.deepEqual(texts(entry("membership_plan.created", { changes: [change("price", null, "200.00"), change("description", null, null)] })), ["Prix : 200,00\u00a0MAD"]);
});

test("an offer shows its audience, reduction, dates and plans in French", () => {
  assert.deepEqual(texts(entry("offer.created", { changes: [
    change("name", null, "Rentrée"), change("audience", null, "new"), change("percentOff", null, "20"),
    change("startsOn", null, "2026-09-01"), change("endsOn", null, "2026-09-30"), change("offerPlans", null, "Annuel, Mensuel"),
  ] })), [
    "Nom : Rentrée", "Pour qui : Nouveaux membres", "Réduction : 20 %", "Premier jour : 01/09/2026", "Dernier jour : 30/09/2026",
    "Formules : Annuel, Mensuel",
  ]);
  assert.deepEqual(texts(entry("offer.updated", { changes: [
    change("percentOff", "20", null), change("offerPrice", null, "200.00"), change("amountOff", "50.00", null), change("audience", "all", "vip"),
  ] })), [
    "Réduction : 20 % → Non renseigné", "Prix spécial : Non renseigné → 200,00\u00a0MAD", "Montant en moins : 50,00\u00a0MAD → Non renseigné",
    "Pour qui : Nouveaux membres et renouvellements → Public inconnu",
  ]);
});

test("a reversal shows its amount and reason, and a removed member leaves no value", () => {
  assert.deepEqual(texts(entry("payment.reverse", { member, amountMinor: "20000", reason: "Montant saisi deux fois" })), [
    "Montant : 200,00\u00a0MAD", "Motif : Montant saisi deux fois",
  ]);
  const removed = { ...member, name: null, available: false };
  const erased = entry("member.updated", { member: removed, erasedFields: ["phone", "email"] });
  assert.equal(historySentence(erased, sites), "Karim Alaoui a modifié la fiche du membre 124");
  assert.deepEqual(texts(erased), [`Téléphone, E-mail : ${ERASED_VALUE_LABEL}`]);
  assert.deepEqual(texts(entry("payment.reverse", { member: removed, amountMinor: "20000", erasedFields: ["reason"] })), [
    "Montant : 200,00\u00a0MAD", `Motif : ${ERASED_VALUE_LABEL}`,
  ]);
  assert.deepEqual(historyLinks(erased, ORG, sites), []);
});

test("permissions and sites show what was added and removed", () => {
  assert.deepEqual(texts(entry("staff_role.permissions_updated", { permissions: { added: ["members.read", "plans.read"], removed: ["members.retired"] } })), [
    "Autorisations ajoutées : Voir les membres, Voir les formules", "Autorisations retirées : Cette autorisation n’est plus disponible",
  ]);
  assert.deepEqual(texts(entry("staff_role.created", { permissions: { added: ["members.read"], removed: [] } })), ["Autorisations : Voir les membres"]);
  assert.deepEqual(texts(entry("staff.assignment_changed", { sites: { addedIds: [id(4)], removedIds: [id(2), id(8)] } })), [
    "Sites ajoutés : Agdal", "Sites retirés : Centre, Site supprimé",
  ]);
  assert.equal(historySiteName(null, sites), "Toute la salle");
  assert.equal(historySiteName(id(8), sites), "Site supprimé");
});

test("a line links only to records that still exist", () => {
  const links = (value) => historyLinks(value, ORG, sites).map((link) => [link.label, link.href.split("?")[0]]);
  const memberLink = ["Voir le membre", `/dashboard/members/${id(3)}`];
  assert.deepEqual(links(entry("member.updated", { member })), [memberLink]);
  assert.deepEqual(links(entry("payment.reverse", { member, membershipId: id(5), ...named("payment", null) })), [["Voir l’abonnement", `/dashboard/memberships/${id(5)}`], memberLink]);
  assert.deepEqual(links(entry("membership_plan.updated", named("membership_plan", "Mensuel"))), [["Voir la formule", `/dashboard/plans/${id(6)}`]]);
  assert.deepEqual(links(entry("offer.deleted", named("offer", "Rentrée"))), [["Voir les promotions", "/dashboard/promotions"]]);
  assert.deepEqual(links(entry("staff.created", named("staff_membership", null))), [["Voir la personne", `/dashboard/staff/${id(6)}`]]);
  assert.deepEqual(links(entry("staff_role.created", named("staff_role", "Accueil"))), [["Voir le rôle", `/dashboard/roles/${id(6)}`]]);
  assert.deepEqual(links(entry("site.updated", { target: { type: "site", id: id(2), name: "Centre" } })), [["Voir les sites", "/dashboard/sites"]]);
  assert.deepEqual(links(entry("site.updated", named("site", null))), []);
  assert.deepEqual(links(entry("staff_role.created", named("staff_role", null))), []);
  assert.deepEqual(links(entry("import.finished", named("import", "Membres"))), []);
  assert.ok(historyLinks(entry("member.updated", { member }), ORG, sites).every((link) => link.href.includes(`organization=${ORG}`)));
});

test("a prepared import names the GymTrack team, never the administrator", () => {
  const target = { type: "member_import", id: id(5), name: null };
  const actor = { authUserId: id(10), name: null };
  assert.equal(historySentence(entry("member_import.prepared", { actor, target, importSummary }), sites),
    "L’équipe GymTrack a préparé un import de 200 lignes");
  assert.equal(historySentence(entry("member_import.prepared", { actor, target }), sites), "L’équipe GymTrack a préparé un import de membres");
});

test("a cancelled import shows its counts and no personal content", () => {
  const cancelled = entry("member_import.cancelled", {
    target: { type: "member_import", id: id(5), name: null }, importSummary,
  });
  assert.equal(historySentence(cancelled, sites), "Karim Alaoui a annulé un import de 200 lignes (2 corrigées, 3 ignorées)");
  assert.deepEqual(texts(cancelled), [
    "Lignes : 200", "Prêtes : 185", "Doublons : 8", "À corriger : 4", "Ignorées : 3", "Corrigées : 2",
  ]);
});

test("a completed import shows its counts without personal content", () => {
  const imported = entry("member_import.imported", {
    target: { type: "member_import", id: id(5), name: null }, importResult,
  });
  assert.equal(historySentence(imported, sites), "Karim Alaoui a importé 185 membres (7 lignes refusées, 3 lignes ignorées)");
  assert.deepEqual(texts(imported), [
    "Membres importés : 185", "Lignes refusées : 7", "Lignes ignorées : 3", "Lignes en attente : 0",
  ]);
});

test("an undone import shows only its removed and kept counts", () => {
  const undone = entry("member_import.undone", {
    target: { type: "member_import", id: id(5), name: null }, importUndo: { removed: 190, kept: 10 },
  });
  assert.equal(historySentence(undone, sites), "Karim Alaoui a annulé un import : 190 membres retirés, 10 conservés");
  assert.deepEqual(texts(undone), ["Membres retirés : 190", "Membres conservés : 10"]);
  const single = entry("member_import.undone", {
    target: { type: "member_import", id: id(5), name: null }, importUndo: { removed: 1, kept: 1 },
  });
  assert.equal(historySentence(single, sites), "Karim Alaoui a annulé un import : 1 membre retiré, 1 conservé");
  const missing = entry("member_import.undone", { target: { type: "member_import", id: id(5), name: null } });
  assert.equal(historySentence(missing, sites), "Karim Alaoui a annulé un import de membres");
  assert.deepEqual(texts(missing), []);
});

test("an imported date correction shows both dates and its reason", () => {
  const corrected = entry("membership.import_corrected", {
    member, membershipId: id(5), target: { type: "membership", id: id(5), name: null },
    reason: "Date du papier", changes: [change("endDate", "2026-12-31", "2027-01-31")],
  });
  assert.equal(historySentence(corrected, sites), "Karim Alaoui a corrigé la date reprise de l’abonnement du membre 124 : du 31/12/2026 au 31/01/2027");
  assert.deepEqual(texts(corrected), ["Fin d’abonnement : 31/12/2026 → 31/01/2027", "Motif : Date du papier"]);
});

test("a bulk coverage assignment shows its plan, end date and count", () => {
  const assigned = entry("membership.coverage_assigned", {
    target: { type: "membership_plan", id: id(6), name: "Mensuel" },
    coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: 37 },
  });
  assert.equal(historySentence(assigned, sites), "Karim Alaoui a donné la formule Mensuel jusqu’au 30/04/2027 à 37 membres");
  assert.deepEqual(texts(assigned), ["Formule : Mensuel", "Fin d’abonnement : 30/04/2027", "Membres : 37"]);
});

test("a move shows only its reason below the sentence", () => {
  const moved = { member, sites: { removedIds: [id(2)], addedIds: [id(4)] } };
  assert.deepEqual(texts(entry("member.site_moved", { ...moved, reason: "Déménagement" })), ["Motif : Déménagement"]);
  assert.deepEqual(texts(entry("member.site_moved", moved)), []);
  assert.deepEqual(texts(entry("member.site_moved", { ...moved, erasedFields: ["reason"] })), [`Motif : ${ERASED_VALUE_LABEL}`]);
});
