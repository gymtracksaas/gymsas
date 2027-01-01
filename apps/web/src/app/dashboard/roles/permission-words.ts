interface PermissionWords {
  readonly label: string;
  readonly explanation: string;
  readonly limitation?: string;
}

const PERMISSIONS: Readonly<Record<string, PermissionWords>> = {
  "schedule.read": { label: "Voir le planning", explanation: "Voir les horaires des sites attribués." },
  "schedule.edit": { label: "Modifier les horaires des collègues", explanation: "Créer et modifier les horaires des personnes des sites attribués." },
  "schedule.own.edit": { label: "Modifier mes horaires", explanation: "Modifier ses propres horaires et proposer un remplacement ou un échange." },
  "members.read": {
    label: "Voir les membres",
    explanation: "Voir la liste et la fiche des membres des sites attribués.",
  },
  "members.create": {
    label: "Ajouter des membres",
    explanation: "Inscrire un nouveau membre sur un site attribué.",
  },
  "members.update": {
    label: "Modifier les membres",
    explanation: "Corriger la fiche d’un membre d’un site attribué.",
  },
  "members.move": {
    label: "Changer un membre de site",
    explanation: "Déplacer un membre vers un autre site de la salle.",
    limitation: "Le rôle doit avoir accès à l’ancien et au nouveau site.",
  },
  "members.archive": {
    label: "Archiver et réactiver des membres",
    explanation: "Retirer un membre d’un site attribué des listes, puis le faire revenir avec sa fiche.",
  },
  "plans.read": {
    label: "Voir les formules",
    explanation: "Voir les formules de toute la salle et leurs prix.",
  },
  "plans.create": {
    label: "Créer des formules",
    explanation: "Ajouter une formule pour toute la salle.",
  },
  "plans.update": {
    label: "Modifier les formules",
    explanation: "Changer une formule de toute la salle.",
  },
  "memberships.read": {
    label: "Voir les abonnements",
    explanation: "Voir les abonnements des membres des sites attribués.",
  },
  "memberships.create": {
    label: "Ajouter des abonnements",
    explanation: "Créer l’abonnement d’un membre d’un site attribué.",
  },
  "memberships.update": {
    label: "Modifier les abonnements",
    explanation: "Changer un abonnement existant sur un site attribué.",
    limitation:
      "Seul le statut enregistré peut être modifié. Un changement de formule ou de dates est refusé pour un rôle personnalisé, car ce rôle ne peut pas lire les périodes de règlement de l’abonnement.",
  },
  "periods.read": {
    label: "Voir les périodes de règlement",
    explanation: "Voir les périodes à payer ou payées des abonnements des sites attribués.",
  },
  "periods.generate": {
    label: "Créer des périodes de règlement",
    explanation: "Créer la période à régler d’un abonnement.",
  },
  "payments.read": {
    label: "Voir les encaissements",
    explanation: "Voir les encaissements des sites attribués et leurs reçus.",
  },
  "receipts.find": {
    label: "Retrouver un reçu",
    explanation: "Retrouver un reçu des sites attribués par son numéro complet, ou par membre avec le droit de voir les membres.",
    limitation: "Ne donne ni liste d’encaissements, ni recherche par date ou collecteur, ni totaux.",
  },
  "payments.collect": {
    label: "Encaisser en espèces",
    explanation: "Enregistrer un paiement en espèces sur un site attribué.",
  },
  "payments.price.change": {
    label: "Modifier le prix d’un abonnement",
    explanation: "Encaisser un autre prix que celui de la formule, avec un motif. Le prochain renouvellement garde le prix de la formule.",
  },
  "cash.handover.read": {
    label: "Voir les clôtures de caisse des collègues",
    explanation: "Consulter les comptages et remises des sites attribués, sans les confirmer ni les rouvrir.",
  },
  "payments.summary.read": {
    label: "Voir les totaux des encaissements",
    explanation: "Voir les totaux encaissés sur les sites attribués.",
  },
  "closures.manage": {
    label: "Gérer les fermetures",
    explanation: "Annoncer une fermeture d’un site attribué, étendre les abonnements concernés, annuler l’extension et envoyer les messages de fermeture.",
  },
};

const GROUPS: Readonly<Record<string, string>> = {
  Members: "Membres",
  "Membership plans": "Formules",
  Memberships: "Abonnements",
  Billing: "Règlements",
};

export function permissionInFrench(permission: {
  readonly key: string;
  readonly label: string;
  readonly group: string;
  readonly limitation: string | null;
}): { label: string; group: string; explanation: string | null; limitation: string | null } {
  const words = Object.hasOwn(PERMISSIONS, permission.key) ? PERMISSIONS[permission.key] : undefined;
  return {
    label: words?.label ?? permission.label,
    group: Object.hasOwn(GROUPS, permission.group) ? GROUPS[permission.group] : permission.group,
    explanation: words?.explanation ?? null,
    limitation: permission.limitation === null ? null : words?.limitation ?? permission.limitation,
  };
}
