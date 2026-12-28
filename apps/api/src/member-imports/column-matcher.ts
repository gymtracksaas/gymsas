const IMPORT_TARGET_FIELDS = [
  'fullName',
  'firstName',
  'lastName',
  'phone',
  'email',
  'planName',
  'endDate',
] as const;

export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number];

const FIELD_ALIASES: Record<ImportTargetField, readonly string[]> = {
  fullName: [
    'nom complet',
    'nom et prenom',
    'nom & prenom',
    'prenom et nom',
    'prenom & nom',
    'full name',
    'fullname',
    'member name',
    'membre',
    'adherent',
    'client',
    'name',
    'الاسم الكامل',
    'الاسم',
  ],
  firstName: [
    'prenom',
    'first name',
    'firstname',
    'given name',
    'الاسم الشخصي',
  ],
  lastName: [
    'nom',
    'nom de famille',
    'last name',
    'lastname',
    'family name',
    'surname',
    'الاسم العائلي',
  ],
  phone: [
    'telephone',
    'tel',
    'gsm',
    'mobile',
    'portable',
    'whatsapp',
    'phone',
    'phone number',
    'numero',
    'numero de telephone',
    'num tel',
    'contact',
    'الهاتف',
    'رقم الهاتف',
  ],
  email: [
    'email',
    'e-mail',
    'mail',
    'courriel',
    'adresse email',
    'adresse e-mail',
    'adresse mail',
    'البريد الالكتروني',
    'البريد الإلكتروني',
  ],
  planName: [
    'formule',
    'abonnement',
    'offre',
    'pack',
    'plan',
    'tarif',
    'membership',
    'membership plan',
    'type abonnement',
    'العرض',
    'الاشتراك',
  ],
  endDate: [
    'date de fin',
    'fin abonnement',
    'fin dabonnement',
    'date fin',
    'date expiration',
    'expiration',
    'expire le',
    'echeance',
    'date echeance',
    'valable jusquau',
    'end date',
    'expiry',
    'expiry date',
    'تاريخ الانتهاء',
  ],
};

function normalizeHeaderKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’_./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function suggestColumnMapping(headers: readonly string[]): Array<ImportTargetField | null> {
  const used = new Set<ImportTargetField>();
  const mapping: Array<ImportTargetField | null> = headers.map(() => null);

  headers.forEach((header, index) => {
    const key = normalizeHeaderKey(header);
    if (!key) return;
    for (const field of IMPORT_TARGET_FIELDS) {
      if (used.has(field)) continue;
      if (FIELD_ALIASES[field].includes(key)) {
        mapping[index] = field;
        used.add(field);
        return;
      }
    }
  });

  headers.forEach((header, index) => {
    if (mapping[index] !== null) return;
    const key = normalizeHeaderKey(header);
    if (!key) return;
    for (const field of IMPORT_TARGET_FIELDS) {
      if (used.has(field)) continue;
      if (FIELD_ALIASES[field].some((alias) => alias.length >= 4 && key.includes(alias))) {
        mapping[index] = field;
        used.add(field);
        return;
      }
    }
  });

  return mapping;
}
