import { historyEntry, type HistoryRow } from '../gym-history/gym-history.mapper.js';

export const HISTORY_FILE = 'historique.csv';

export const historyColumns = ['Date (UTC)', 'Catégorie', 'Action', 'Fait par', 'Site', 'Matricule', 'Nom complet', 'Élément',
  'Montant (MAD)', 'Détails'] as const;

const categories: Record<string, string> = {
  member: 'Membres', membership: 'Abonnements', payment: 'Paiements', staff: 'Équipe',
  role: 'Rôles', plan: 'Formules', site: 'Sites', settings: 'Réglages',
};

const historyActions: Record<string, string> = {
  'settings.schedule_updated': 'Planning activé ou désactivé',
  'staff.schedule_created': 'Horaire ajouté',
  'staff.schedule_changed': 'Horaire modifié',
  'member.answer_recorded': 'Réponse du membre enregistrée',
  'member.answer_resolved': 'Décision sur la réponse',
  'staff.schedule_replacement_accepted': 'Remplacement accepté',
  'staff.schedule_swap_accepted': 'Échange accepté',
  'member.updated': 'Fiche modifiée',
  'member.duplicate_confirmed': 'Membre créé malgré un profil semblable',
  'member.site_moved': 'Changement de site',
  'member.archived': 'Membre archivé',
  'member.returned': 'Membre réactivé',
  'member.auto_archived': 'Membre archivé automatiquement',
  'member.auto_archive_kept': 'Membre gardé actif',
  'member_import.prepared': 'Import préparé par GymTrack',
  'member_import.cancelled': 'Import annulé',
  'member_import.imported': 'Import terminé',
  'member_import.undone': 'Import annulé',
  'membership.updated': 'Abonnement modifié',
  'membership.recorded_unpaid': 'Abonnement non payé enregistré',
  'membership.unpaid_cancelled': 'Abonnement non payé annulé',
  'membership.payment_cancelled': 'Abonnement annulé avec son paiement',
  'membership.settlement_cancelled': 'Règlement d’un abonnement annulé',
  'membership.unpaid_again': 'Abonnement de nouveau non payé',
  'membership.import_corrected': 'Date reprise corrigée',
  'membership.coverage_assigned': 'Formule donnée à plusieurs membres',
  'closure.membership_extended': 'Abonnement prolongé après une fermeture',
  'closure.membership_undo': 'Prolongation annulée',
  'payment.price_changed': 'Prix modifié',
  'payment.reverse': 'Paiement annulé',
  'payment.return': 'Argent rendu',
  'cash.exceptional.counted': 'Comptage exceptionnel',
  'cash.exceptional.closed': 'Clôture exceptionnelle',
  'cash.handover.confirmed': 'Argent reçu',
  'cash.handover.reopened': 'Caisse rouverte',
  'cash.handover.counted': 'Nouveau comptage',
  'cash.handover.noted': 'Motif du comptage',
  'payment.replace': 'Paiement corrigé',
  'membership_plan.created': 'Formule créée',
  'membership_plan.updated': 'Formule modifiée',
  'offer.created': 'Offre créée',
  'fee.created': 'Frais créé',
  'fee.updated': 'Frais modifié',
  'fee.stopped': 'Frais arrêté',
  'offer.updated': 'Offre modifiée',
  'offer.started': 'Offre démarrée',
  'offer.stopped': 'Offre arrêtée',
  'offer.deleted': 'Offre supprimée',
  'staff.created': 'Personne ajoutée',
  'staff_membership.deactivated': 'Compte désactivé',
  'staff.assignment_changed': 'Accès modifié',
  'staff.cash_pin_reset': 'Code de caisse réinitialisé',
  'staff_role.created': 'Rôle créé',
  'staff_role.permissions_updated': 'Autorisations modifiées',
  'site.created': 'Site ajouté',
  'site.updated': 'Site modifié',
  'settings.insurance_updated': 'Assurance modifiée',
  'settings.organization_updated': 'Nom de la salle modifié',
  'settings.message_text_updated': 'Message WhatsApp modifié',
  'settings.message_text_restored': 'Message WhatsApp rétabli',
  'settings.cash_pin_policy_updated': 'Réglage du code de caisse modifié',
  'settings.data_exported': 'Données exportées',
  'settings.report_downloaded': 'Rapport mensuel téléchargé',
};

const fields: Record<string, string> = {
  fullName: 'Nom complet', firstName: 'Prénom', lastName: 'Nom', phone: 'Téléphone', email: 'E-mail', status: 'Statut',
  planName: 'Formule', startDate: 'Début', endDate: 'Fin', name: 'Nom', description: 'Description', durationMonths: 'Durée (mois)',
  price: 'Prix', currency: 'Devise', isActive: 'Active', roleName: 'Rôle', timezone: 'Fuseau horaire',
  cashPinRequired: 'Code de caisse exigé', audience: 'Pour', offerPrice: 'Prix spécial (MAD)', amountOff: 'Réduction (MAD)',
  percentOff: 'Réduction (%)', startsOn: 'Premier jour', endsOn: 'Dernier jour', offerPlans: 'Formules',
  insuranceEnabled: 'Assurance activée', insuranceKind: 'Type d’assurance', insurancePriceMinor: 'Prix assurance (MAD)', insuranceRequired: 'Assurance obligatoire',
  feeName: 'Nom du frais', feePriceMinor: 'Prix du frais (MAD)', feeRequired: 'Obligatoire', feeRepeatable: 'Répétable', feeActive: 'Statut du frais',
};

export function dirhams(minor: string): string {
  const digits = minor.padStart(3, '0');
  return `${digits.slice(0, -2)},${digits.slice(-2)}`;
}

const messages: Record<string, string> = {
  welcome: 'Bienvenue', ending: 'Fin proche', comeback: 'Retour', unpaid: 'Impayé', receipt: 'Reçu', closure: 'Fermeture',
};

const audiences: Record<string, string> = { new: 'Nouveaux membres', renewal: 'Renouvellements', all: 'Tous' };

function changedValue(field: string, value: string | null): string {
  if ((field === 'insurancePriceMinor' || field === 'feePriceMinor') && value !== null) return dirhams(value);
  if (field === 'insuranceKind' && value !== null) {
    if (value === 'once') return 'Une seule fois';
    if (value === 'yearly') return '12 mois';
    if (value === 'calendar') return 'Année civile';
  }
  if (field === 'feeRepeatable' && value !== null) return value === 'true' ? 'Répétable' : 'Une seule fois';
  if (field === 'feeActive' && value !== null) return value === 'true' ? 'Actif' : 'Arrêté';
  if (field === 'insuranceEnabled' && value !== null) return value === 'true' ? 'Activée' : 'Désactivée';
  if ((field === 'insuranceRequired' || field === 'feeRequired') && value !== null) return value === 'true' ? 'Obligatoire' : 'Facultative';
  if (value === null) return '-';
  return field === 'audience' ? audiences[value] ?? value : value;
}

type HistoryEntry = NonNullable<ReturnType<typeof historyEntry>>;

function historyDetails(entry: HistoryEntry, siteNames: ReadonlyMap<string, string>): string {
  const sites = (ids: readonly string[]) => ids.map((id) => siteNames.get(id) ?? 'Site inconnu');
  const lists: Array<[string, readonly string[]]> = [
    ['Autorisations ajoutées', entry.permissions?.added ?? []],
    ['Autorisations retirées', entry.permissions?.removed ?? []],
    ['Sites ajoutés', sites(entry.sites?.addedIds ?? [])],
    ['Sites retirés', sites(entry.sites?.removedIds ?? [])],
    ['Matricules semblables', entry.duplicateCodes],
    ['Champs personnels modifiés', entry.erasedFields.map((field) => fields[field] ?? field)],
  ];
  const { membershipTerms: terms, importResult: result, importUndo: undo, importSummary: summary, coverageBatch, messageText } = entry;
  return [
    ...entry.changes.map(({ field, from, to }) => `${fields[field] ?? field} : ${changedValue(field, from)} → ${changedValue(field, to)}`),
    ...lists.filter(([, values]) => values.length > 0).map(([label, values]) => `${label} : ${values.join(', ')}`),
    ...(terms ? [`Formule : ${terms.planName}`, `Prix : ${dirhams(terms.priceMinor)} MAD`, `Du ${terms.startDate} au ${terms.endDate}`] : []),
    ...(messageText ? [`Message : ${messages[messageText.message] ?? messageText.message} (${messageText.language})`] : []),
    ...(result ? [`Importés : ${result.imported}`, `Refusés : ${result.refused}`, `Ignorés : ${result.skipped}`, `En attente : ${result.waiting}`] : []),
    ...(undo ? [`Membres retirés : ${undo.removed}`, `Membres conservés : ${undo.kept}`] : []),
    ...(summary ? [`Lignes du fichier : ${summary.totalRows}`] : []),
    ...(coverageBatch ? [`Formule : ${coverageBatch.planName}`, `Fin : ${coverageBatch.endDate}`, `Membres : ${coverageBatch.count}`] : []),
  ].join(' ; ');
}

export function historyCells(row: HistoryRow, siteNames: ReadonlyMap<string, string>): string[] | null {
  const entry = historyEntry({ ...row, personal: null });
  if (!entry) return null;
  return [
    entry.createdAt,
    categories[entry.category] ?? entry.category,
    historyActions[entry.action] ?? entry.action,
    entry.action === 'member.auto_archived' || entry.action === 'member_import.prepared' ? 'GymTrack' : entry.actor?.name ?? '',
    entry.siteId ? siteNames.get(entry.siteId) ?? '' : '',
    entry.member?.code ?? '',
    entry.member?.name ?? '',
    entry.target.type === 'member' ? '' : entry.target.name ?? '',
    entry.amountMinor === null ? '' : dirhams(entry.amountMinor),
    historyDetails(entry, siteNames),
  ];
}
