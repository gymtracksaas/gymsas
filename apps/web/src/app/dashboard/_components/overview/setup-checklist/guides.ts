import type { SetupChecklistStep } from "../../../_lib/setup-checklist";

export type SetupChecklistLanguage = "fr" | "darija";

export const setupChecklistLanguages = [
  { key: "fr", label: "Français", lang: "fr-MA" },
  { key: "darija", label: "Darija", lang: "ary-Latn" },
] as const satisfies ReadonlyArray<{ key: SetupChecklistLanguage; label: string; lang: string }>;

type Localized = Record<SetupChecklistLanguage, string>;

interface SetupChecklistStepCopy {
  title: Localized;
  guide: Localized;
  action: Localized;
}

export const setupChecklistCopy: {
  title: Localized;
  description: Localized;
  complete: Localized;
  hide: Localized;
  hiding: Localized;
  skip: Localized;
  unskip: Localized;
  skipped: Localized;
  done: Localized;
  todo: Localized;
  error: Localized;
  languageLabel: Localized;
  steps: Record<SetupChecklistStep, SetupChecklistStepCopy>;
} = {
  title: {
    fr: "Bien démarrer votre salle",
    darija: "Bda mzyan m3a salle dyalek",
  },
  description: {
    fr: "Suivez les premières étapes pour préparer votre salle.",
    darija: "Tbe3 awwel khatwat bach t7dd salle dyalek.",
  },
  complete: {
    fr: "Toutes les étapes sont terminées.",
    darija: "Ga3 lkhatwat kamlin.",
  },
  hide: {
    fr: "Masquer la liste",
    darija: "Khbbi l-liste",
  },
  hiding: {
    fr: "Enregistrement…",
    darija: "Kaysjjel...",
  },
  skip: {
    fr: "Ignorer cette étape",
    darija: "T9wz had lkhatwa",
  },
  unskip: {
    fr: "Réafficher l’étape",
    darija: "Rj3 had lkhatwa",
  },
  skipped: {
    fr: "Étape facultative ignorée.",
    darija: "Khatwa ikhtiyariya t3dlat.",
  },
  done: {
    fr: "Terminé",
    darija: "Kamlat",
  },
  todo: {
    fr: "À faire",
    darija: "Baqi",
  },
  error: {
    fr: "Rien n’a été enregistré. Réessayez dans un instant.",
    darija: "Ma tsjjel walo. 3awd jrreb.",
  },
  languageLabel: {
    fr: "Langue du guide",
    darija: "Lougha dyal guide",
  },
  steps: {
    gym: {
      title: { fr: "Informations de la salle", darija: "Ma3loumat dyal salle" },
      guide: {
        fr: "Ajoutez le logo et au moins un téléphone ou une adresse.",
        darija: "Zid logo w 3la l9el telephone wla adresse.",
      },
      action: { fr: "Ouvrir Ma salle", darija: "Ft7 Ma salle" },
    },
    plan: {
      title: { fr: "Première formule", darija: "Awwel formule" },
      guide: {
        fr: "Créez une formule d’abonnement que votre équipe pourra proposer aux membres.",
        darija: "Sawb formule dyal abonnement bach l'équipe dyalek t9der t9ddemha l les membres.",
      },
      action: { fr: "Ouvrir les formules", darija: "Ft7 les formules" },
    },
    member: {
      title: { fr: "Premier membre", darija: "Awwel membre" },
      guide: {
        fr: "Ajoutez un membre ou importez votre liste depuis un fichier CSV ou Excel.",
        darija: "Zid membre wla importi liste dyalek mn fichier CSV wla Excel.",
      },
      action: { fr: "Ouvrir les membres", darija: "Ft7 les membres" },
    },
    staff: {
      title: { fr: "Équipe et rôles", darija: "L'équipe w les rôles" },
      guide: {
        fr: "Invitez votre équipe et donnez à chacun un rôle adapté à son travail. Cette étape est facultative.",
        darija: "Inviti l'équipe dyalek w 3ti l kol wahed role li ynessbo l khdmtou. Had lkhatwa ikhtiyariya.",
      },
      action: { fr: "Ouvrir l’équipe", darija: "Ft7 l'équipe" },
    },
    offers: {
      title: { fr: "Promotions", darija: "Les promotions" },
      guide: {
        fr: "Préparez une offre avec un prix plus bas pour les nouveaux membres ou les renouvellements. Cette étape est facultative.",
        darija: "Wejjed offre b taman n9ess l les nouveaux membres wla l renouvellement. Had lkhatwa ikhtiyariya.",
      },
      action: { fr: "Ouvrir les promotions", darija: "Ft7 les promotions" },
    },
    insurance: {
      title: { fr: "Assurance", darija: "L'assurance" },
      guide: { fr: "Choisissez le type, le prix et les conditions de votre assurance. Cette étape est facultative.", darija: "Khtar no3, taman w chorot dyal l'assurance. Had lkhatwa ikhtiyariya." },
      action: { fr: "Configurer l'assurance", darija: "Configure l'assurance" },
    },
    fees: {
      title: { fr: "Frais", darija: "Les frais" },
      guide: { fr: "Créez vos frais fixes, par exemple l’inscription ou la carte. Cette étape est facultative.", darija: "Creyi les frais bhal l'inscription wla la carte. Had lkhatwa ikhtiyariya." },
      action: { fr: "Gérer les frais", darija: "Ft7 les frais" },
    },
    schedule: {
      title: { fr: "Planning", darija: "Planning" },
      guide: { fr: "Activez le planning de votre équipe si nécessaire. Cette étape est facultative.", darija: "Active planning dyal l'équipe ila bghiti. Had lkhatwa ikhtiyariya." },
      action: { fr: "Ouvrir le planning", darija: "Ft7 planning" },
    },
    payment: {
      title: { fr: "Premier encaissement", darija: "Awwel khlass" },
      guide: {
        fr: "Encaissez un premier paiement pour un membre et imprimez ou partagez son reçu.",
        darija: "Khelles awwel paiement l membre w imprime wla charek reçu dyalou.",
      },
      action: { fr: "Ouvrir la caisse", darija: "Ft7 l-caisse" },
    },
  },
};

export const setupChecklistStepPaths: Record<SetupChecklistStep, string> = {
  gym: "/dashboard/gym",
  plan: "/dashboard/plans",
  member: "/dashboard/members",
  staff: "/dashboard/staff",
  offers: "/dashboard/promotions",
  insurance: "/dashboard/gym",
  fees: "/dashboard/fees",
  schedule: "/dashboard/schedule",
  payment: "/dashboard/payments",
};

export function setupChecklistProgressText(language: SetupChecklistLanguage, done: number, total: number): string {
  if (done === total) return setupChecklistCopy.complete[language];
  return language === "fr"
    ? `${done} sur ${total} étapes terminées`
    : `${done} mn ${total} khatwat kamlin`;
}
