import { sql, type SQL } from 'drizzle-orm';
import { offerResult } from '../offers/plan-offers.js';

export type ExportFile = {
  name: string;
  columns: readonly string[];
  rows: (organizationId: string) => SQL;
};

const choice = (value: SQL, labels: Record<string, string>) =>
  sql`CASE ${value}::text ${sql.join(Object.entries(labels).map(([key, label]) => sql`WHEN ${key}::text THEN ${label}::text`), sql` `)} ELSE ${value}::text END`;
const yesNo = (value: SQL) => sql`CASE WHEN ${value} THEN 'Oui' ELSE 'Non' END`;
const mad = (minor: SQL) => sql`replace(round(${minor} / 100.0, 2)::text, '.', ',')`;
const moment = (value: SQL, timezone: SQL) => sql`to_char(${value} AT TIME ZONE ${timezone}, 'YYYY-MM-DD HH24:MI:SS')`;
const cells = (...values: SQL[]) => sql`jsonb_build_array(${sql.join(values, sql`, `)}) AS cells`;

const people = (organizationId: string) => sql`(
  SELECT DISTINCT ON (staff.auth_user_id) staff.auth_user_id,
    COALESCE(NULLIF(btrim(staff.display_name), ''), staff.contact_email) AS name
  FROM app.staff_memberships AS staff
  WHERE staff.organization_id = ${organizationId}::uuid
  ORDER BY staff.auth_user_id, (staff.revoked_at IS NULL) DESC, staff.created_at DESC, staff.id DESC
)`;

const member = [sql`member.member_code`, sql`member.full_name`] as const;
const joinMember = (alias: SQL) => sql`JOIN app.customers AS member
  ON member.organization_id = ${alias}.organization_id AND member.id = ${alias}.customer_id`;
const joinGym = (alias: SQL) => sql`JOIN app.organizations AS gym ON gym.id = ${alias}.organization_id`;

const languages = { fr: 'Français', darija: 'Darija', en: 'Anglais' };

export const exportFiles: readonly ExportFile[] = [
  {
    name: 'salle.csv',
    columns: ['Nom', 'Téléphone', 'E-mail', 'Adresse', 'Devise', 'Fuseau horaire', 'État', 'Créée le', 'Code de caisse exigé', 'Assurance activée', 'Type d’assurance', 'Prix de l’assurance (MAD)', 'Assurance obligatoire', 'Planning activé'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`gym.name`, sql`gym.phone`, sql`gym.email`, sql`gym.address`, sql`gym.currency`, sql`gym.timezone`,
        choice(sql`gym.status`, { active: 'Active', suspended: 'Suspendue', provisioning: 'En préparation' }),
        moment(sql`gym.created_at`, sql`gym.timezone`), yesNo(sql`cash.cash_pin_required`), yesNo(sql`insurance.enabled`),
        choice(sql`insurance.kind`, { once: 'Une seule fois', yearly: '12 mois', calendar: 'Année civile' }),
        mad(sql`insurance.price_minor`), yesNo(sql`insurance.required`), yesNo(sql`schedule.enabled`))}
      FROM app.organizations AS gym
      LEFT JOIN app.organization_cash_settings AS cash ON cash.organization_id = gym.id
      LEFT JOIN app.organization_insurance_settings AS insurance ON insurance.organization_id = gym.id
      LEFT JOIN app.organization_schedule_settings AS schedule ON schedule.organization_id=gym.id
      WHERE gym.id = ${organizationId}::uuid`,
  },
  {
    name: 'abonnement-gymtrack.csv',
    columns: ['Offre', 'Prix (MAD)', 'Durée (mois)', 'Limite de membres', 'Essai', 'Début', 'Fin', 'État'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`subscription.plan_name`, mad(sql`subscription.price_minor`), sql`subscription.duration_months`,
        sql`subscription.member_limit`, yesNo(sql`subscription.is_trial`),
        moment(sql`subscription.starts_at`, sql`subscription.timezone`), moment(sql`subscription.ends_at`, sql`subscription.timezone`),
        choice(sql`subscription.state`, {
          active: 'Actif', trial: 'Essai', ending_soon: 'Se termine bientôt', expired: 'Terminé', scheduled: 'À venir',
        }))}
      FROM private.owner_gym_subscription(${organizationId}::uuid) AS subscription`,
  },
  {
    name: 'paiements-gymtrack.csv',
    columns: ['Référence', 'Payé le', 'Offre', 'Montant (MAD)', 'Période du', 'Nouvelle fin', 'État', 'Enregistré le', 'Annulé le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`payment.payment_id`, sql`payment.paid_on`, sql`payment.plan_name`, mad(sql`payment.amount_minor`),
        sql`payment.period_starts_on`, sql`payment.new_ends_on`,
        sql`CASE WHEN payment.cancelled_at IS NULL THEN 'Valide' ELSE 'Annulé' END`,
        moment(sql`payment.recorded_at`, sql`gym.timezone`), moment(sql`payment.cancelled_at`, sql`gym.timezone`))}
      FROM private.owner_gym_subscription_payments(${organizationId}::uuid) AS payment
      JOIN app.organizations AS gym ON gym.id = ${organizationId}::uuid
      ORDER BY payment.paid_on, payment.recorded_at, payment.payment_id`,
  },
  {
    name: 'prolongations-gymtrack.csv',
    columns: ['Date', 'Offre', 'Jours ajoutés'],
    rows: (organizationId) => sql`
      SELECT ${cells(moment(sql`extension.created_at`, sql`gym.timezone`), sql`extension.plan_name`, sql`extension.days`)}
      FROM private.owner_gym_subscription_extensions(${organizationId}::uuid) AS extension
      JOIN app.organizations AS gym ON gym.id = ${organizationId}::uuid
      ORDER BY extension.created_at, extension.extension_id`,
  },
  {
    name: 'sites.csv',
    columns: ['Nom', 'Fuseau horaire', 'Créé le', 'Heure de fermeture'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`site.name`, sql`site.timezone`, moment(sql`site.created_at`, sql`site.timezone`),sql`left(site.cash_closing_time::text,5)`)}
      FROM app.sites AS site
      WHERE site.organization_id = ${organizationId}::uuid
      ORDER BY site.name, site.id`,
  },
  {
    name: 'formules.csv',
    columns: ['Nom', 'Description', 'Durée (mois)', 'Prix', 'Devise', 'Active', 'Créée le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`plan.name`, sql`plan.description`, sql`plan.duration_months`,
        sql`replace(round(plan.price, 2)::text, '.', ',')`, sql`plan.currency`, yesNo(sql`plan.is_active`),
        moment(sql`plan.created_at`, sql`gym.timezone`))}
      FROM app.membership_plans AS plan ${joinGym(sql`plan`)}
      WHERE plan.organization_id = ${organizationId}::uuid
      ORDER BY plan.name, plan.id`,
  },
  {
    name: 'promotions.csv',
    columns: ['Nom', 'Pour', 'Formules', 'Prix spécial (MAD)', 'Réduction (MAD)', 'Réduction (%)', 'Premier jour', 'Dernier jour',
      'Arrêtée le', 'Créée le', 'Utilisations', 'Encaissé (MAD)'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`offer.name`,
        choice(sql`offer.audience`, { new: 'Nouveaux membres', renewal: 'Renouvellements', all: 'Tous' }),
        sql`(SELECT string_agg(plan.name, ', ' ORDER BY plan.name, plan.id) FROM app.offer_plans AS chosen
          JOIN app.membership_plans AS plan
            ON plan.organization_id = chosen.organization_id AND plan.id = chosen.membership_plan_id
          WHERE chosen.organization_id = offer.organization_id AND chosen.offer_id = offer.id)`,
        sql`CASE WHEN offer.reduction = 'price' THEN ${mad(sql`offer.amount_minor`)} END`,
        sql`CASE WHEN offer.reduction = 'amount' THEN ${mad(sql`offer.amount_minor`)} END`,
        sql`offer.percent_off`, sql`offer.starts_on`, sql`offer.ends_on`,
        moment(sql`offer.stopped_at`, sql`gym.timezone`), moment(sql`offer.created_at`, sql`gym.timezone`),
        sql`result.uses`, mad(sql`result.collected_minor`))}
      FROM app.offers AS offer ${joinGym(sql`offer`)} CROSS JOIN ${offerResult}
      WHERE offer.organization_id = ${organizationId}::uuid
      ORDER BY offer.created_at, offer.id`,
  },
  {
    name: 'membres.csv',
    columns: ['Matricule', 'Nom complet', 'Prénom', 'Nom', 'Téléphone', 'E-mail', 'Site', 'État', 'Archivé le', 'Inscrit le'],
    rows: (organizationId) => sql`
      SELECT ${cells(...member, sql`member.first_name`, sql`member.last_name`, sql`member.phone`, sql`member.email`, sql`site.name`,
        sql`CASE WHEN member.archived_at IS NOT NULL THEN 'Archivé' WHEN member.status = 'active' THEN 'Actif' ELSE 'Inactif' END`,
        moment(sql`member.archived_at`, sql`site.timezone`), moment(sql`member.created_at`, sql`site.timezone`))}
      FROM app.customers AS member
      JOIN app.sites AS site ON site.organization_id = member.organization_id AND site.id = member.site_id
      WHERE member.organization_id = ${organizationId}::uuid
      ORDER BY member.member_code`,
  },
  {
    name: 'demandes-planning.csv',
    columns: ['Demande', 'Type', 'État', 'Demandeur', 'Collègue', 'Site initial', 'Jour initial', 'Début initial', 'Fin initial', 'Site échangé', 'Jour échangé', 'Début échangé', 'Fin échangée', 'Remplacement demandé début', 'Remplacement demandé fin', 'Remplacement effectif début', 'Remplacement effectif fin', 'Motif', 'Créée le', 'Résolue le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`r.id`,choice(sql`r.kind`,{replacement:'Remplacement',swap:'Échange'}),
        choice(sql`r.state`,{pending:'En attente',accepted:'Acceptée',refused:'Refusée',cancelled:'Retirée',stale:'Périmée'}),
        sql`r.source_snapshot->>'staffName'`,sql`COALESCE(recipient.display_name,'Personnel')`,
        sql`r.source_snapshot->>'siteName'`,sql`r.source_snapshot->>'day'`,sql`r.source_snapshot->>'start'`,sql`r.source_snapshot->>'end'`,
        sql`r.target_snapshot->>'siteName'`,sql`r.target_snapshot->>'day'`,sql`r.target_snapshot->>'start'`,sql`r.target_snapshot->>'end'`,
        moment(sql`r.requested_from`,sql`(r.source_snapshot->>'zone')`),moment(sql`r.requested_until`,sql`(r.source_snapshot->>'zone')`),
        moment(sql`r.applied_from`,sql`(r.source_snapshot->>'zone')`),moment(sql`r.applied_until`,sql`(r.source_snapshot->>'zone')`),
        sql`r.reason`,moment(sql`r.created_at`,sql`(r.source_snapshot->>'zone')`),moment(sql`r.resolved_at`,sql`(r.source_snapshot->>'zone')`))}
      FROM app.staff_schedule_requests r
      JOIN app.staff_memberships recipient ON recipient.organization_id=r.organization_id AND recipient.id=r.recipient_staff_id
      WHERE r.organization_id=${organizationId}::uuid ORDER BY r.created_at,r.id`,
  },
  {
    name: 'planning.csv',
    columns: [
      'Série',
      'Site',
      'Personne',
      'Premier jour',
      'Dernier jour',
      'Début',
      'Fin',
      'Chaque semaine',
    ],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`shift.series_id`, sql`site.name`, sql`shift.staff_name`, sql`shift.first_day`, sql`shift.last_day`, sql`shift.start_time::text`, sql`shift.end_time::text`, yesNo(sql`shift.last_day IS NULL OR shift.last_day>shift.first_day`))}
      FROM app.staff_schedule_shifts shift JOIN app.sites site ON site.organization_id=shift.organization_id AND site.id=shift.site_id
      WHERE shift.organization_id=${organizationId}::uuid ORDER BY shift.site_id,shift.first_day,shift.id`,
  },
  {
    name: 'planning-exceptions.csv',
    columns: ['Série', 'Jour', 'Début', 'Fin', 'Annulé'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`exc.series_id`, sql`exc.day`, sql`exc.start_time::text`, sql`exc.end_time::text`, yesNo(sql`exc.cancelled`))}
      FROM app.staff_schedule_exceptions exc WHERE exc.organization_id=${organizationId}::uuid ORDER BY exc.series_id,exc.day`,
  },
  {
    name: 'reponses-membres.csv',
    columns: [
      'Matricule',
      'Nom complet',
      'Site',
      'Réponse',
      'Motif',
      'Note',
      'Par',
      'Date',
      'État',
      'Archivé le',
    ],
    rows: (organizationId) => sql`
      SELECT ${cells(
        ...member,
        sql`site.name`,
        choice(sql`answer.answer`, {
          will_pay: 'Va payer',
          returns_soon: 'Revient bientôt',
          not_returning: 'Ne revient pas',
        }),
        sql`CASE WHEN answer.answer='not_returning' THEN ${choice(sql`COALESCE(answer.reason,'unspecified')`, { price: 'Prix', moved: 'Déménagement', no_time: 'Manque de temps', other_gym: 'Autre salle', personal: 'Personnel', other: 'Autre', unspecified: 'Non précisé' })} END`,
        sql`answer.note`,
        sql`CASE WHEN answer.actor_name='Personnel' THEN answer.actor_name||' · '||right(answer.actor_auth_user_id::text,6) ELSE answer.actor_name END`,
        moment(sql`answer.created_at`, sql`site.timezone`),
        choice(sql`answer.state`, { recorded: 'Enregistrée', pending: 'En attente', dismissed: 'Sans suite', departed: 'Départ confirmé' }),
        moment(sql`event.occurred_at`, sql`site.timezone`),
      )}
      FROM app.member_answers answer ${joinMember(sql`answer`)}
      JOIN app.sites site ON site.organization_id=answer.organization_id AND site.id=answer.site_id
      LEFT JOIN app.member_archive_events event ON event.id=answer.archive_event_id
      WHERE answer.organization_id=${organizationId}::uuid ORDER BY answer.created_at,answer.id`,
  },
  {
    name: 'frais.csv',
    columns: ['Identifiant', 'Nom', 'Prix (MAD)', 'Obligatoire', 'Fréquence', 'État'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`fee.id`, sql`fee.name`, mad(sql`fee.price_minor`), yesNo(sql`fee.required`),
        sql`CASE WHEN fee.repeatable THEN 'Répétable' ELSE 'Une seule fois' END`,
        sql`CASE WHEN fee.active THEN 'Actif' ELSE 'Arrêté' END`)}
      FROM app.organization_fees fee WHERE fee.organization_id = ${organizationId}::uuid
      ORDER BY fee.active DESC, fee.created_at DESC, fee.id DESC`,
  },
  {
    name: 'frais-payes.csv',
    columns: ['Identifiant', 'Matricule', 'Nom complet', 'Frais', 'Quantité', 'Prix unitaire (MAD)', 'Montant (MAD)', 'Net (MAD)', 'Paiement', 'Date', 'Statut', 'Annulé le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`fee.id`, ...member, sql`fee.name`, sql`fee.quantity`, mad(sql`fee.unit_minor`), mad(sql`fee.amount_minor`),
        sql`CASE WHEN fee.cancelled_at IS NULL THEN ${mad(sql`fee.amount_minor`)} ELSE '0,00' END`,
        sql`fee.payment_id`, moment(sql`fee.recorded_at`, sql`site.timezone`),
        sql`CASE WHEN fee.cancelled_at IS NULL THEN 'Payé' ELSE 'Annulé' END`, moment(sql`fee.cancelled_at`, sql`site.timezone`))}
      FROM app.member_fee_payments fee ${joinMember(sql`fee`)}
      JOIN app.payments payment ON payment.organization_id = fee.organization_id AND payment.id = fee.payment_id
      JOIN app.sites site ON site.organization_id = fee.organization_id AND site.id = payment.collected_site_id
      WHERE fee.organization_id = ${organizationId}::uuid ORDER BY fee.customer_id, fee.recorded_at DESC, fee.id DESC`,
  },
  {
    name: 'assurances.csv',
    columns: ['Référence', 'Matricule', 'Nom complet', 'Type', 'Du', 'Au', 'Montant (MAD)', 'Montant net (MAD)', 'Paiement', 'Ligne de paiement', 'État', 'Annulée le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`insurance.id`, ...member, choice(sql`insurance.kind`, { once: 'Une seule fois', yearly: '12 mois', calendar: 'Année civile' }),
        sql`insurance.starts_on`, sql`insurance.ends_on`, mad(sql`insurance.price_minor`),
        sql`CASE WHEN insurance.cancelled_at IS NULL THEN ${mad(sql`insurance.price_minor`)} ELSE '0,00' END`,
        sql`insurance.payment_id`, sql`insurance.payment_position`, sql`CASE WHEN insurance.cancelled_at IS NULL THEN 'Payée' ELSE 'Annulée' END`,
        moment(sql`insurance.cancelled_at`, sql`site.timezone`))}
      FROM app.member_insurance_periods AS insurance ${joinMember(sql`insurance`)}
      JOIN app.sites AS site ON site.organization_id = member.organization_id AND site.id = member.site_id
      WHERE insurance.organization_id = ${organizationId}::uuid
      ORDER BY insurance.customer_id, insurance.starts_on DESC, insurance.id DESC`,
  },
  {
    name: 'abonnements.csv',
    columns: ['Référence', 'Matricule', 'Nom complet', 'Site', 'Formule', 'Début', 'Fin', 'Prix (MAD)', 'État', 'Créé le', 'Origine'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`membership.id`, ...member, sql`site.name`, sql`plan.name`, sql`membership.start_date`, sql`membership.end_date`,
        mad(sql`membership.price_minor`),
        choice(sql`membership.status`, { active: 'Actif', expired: 'Terminé', cancelled: 'Annulé', suspended: 'Suspendu' }),
        moment(sql`membership.created_at`, sql`site.timezone`),
        sql`CASE WHEN membership.imported_from_file THEN 'Repris de votre ancien fichier' ELSE 'GymTrack' END`)}
      FROM app.memberships AS membership ${joinMember(sql`membership`)}
      JOIN app.sites AS site ON site.organization_id = membership.organization_id AND site.id = membership.site_id
      JOIN app.membership_plans AS plan ON plan.organization_id = membership.organization_id AND plan.id = membership.membership_plan_id
      WHERE membership.organization_id = ${organizationId}::uuid
      ORDER BY membership.start_date, membership.id`,
  },
  {
    name: 'periodes.csv',
    columns: ['Référence', 'Abonnement', 'Matricule', 'Nom complet', 'Du', 'Au', 'À payer le', 'Montant dû (MAD)', 'État',
      'Paiement', 'Motif d’exonération', 'Annulée le', 'Motif d’annulation', 'Promotion', 'Prix normal (MAD)'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`period.id`, sql`period.membership_id`, ...member, sql`period.starts_on`, sql`period.ends_on_exclusive - 1`,
        sql`period.due_date`, mad(sql`period.price_minor`),
        sql`CASE WHEN period.status = 'cancelled' THEN 'Annulée' WHEN period.status = 'exempt' THEN 'Exonérée'
          WHEN settlement.payment_id IS NOT NULL THEN 'Payée' ELSE 'À payer' END`,
        sql`settlement.payment_id`, sql`period.exempt_reason`, moment(sql`period.cancelled_at`, sql`site.timezone`), sql`period.cancel_reason`,
        sql`period.offer_name`, mad(sql`period.normal_price_minor`))}
      FROM app.membership_periods AS period ${joinMember(sql`period`)}
      JOIN app.sites AS site ON site.organization_id = period.organization_id AND site.id = period.site_id
      LEFT JOIN app.period_settlements AS settlement
        ON settlement.organization_id = period.organization_id AND settlement.membership_period_id = period.id
      WHERE period.organization_id = ${organizationId}::uuid
      ORDER BY period.starts_on, period.id`,
  },
  {
    name: 'paiements.csv',
    columns: ['Référence', 'Numéro de reçu', 'Reçu le', 'Enregistré le', 'Site', 'Matricule', 'Nom complet', 'Période du', 'Période au', 'Montant', 'Montant net',
      'Devise', 'Moyen', 'Encaissé par', 'État', 'Annulé le', 'Annulé par', 'Motif d’annulation', 'Motif de date',
      'Remplace le paiement', 'Remplacé par le paiement', 'Prix d’origine', 'Prix final', 'Motif du prix',
      'Promotion', 'Prix normal', 'Réduction', 'Salle sur reçu', 'Formule sur reçu', 'Encaisseur sur reçu', 'Noms repris le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`payment.id`, sql`receipt.receipt_number::text`, moment(sql`payment.received_at`, sql`site.timezone`), moment(sql`payment.recorded_at`, sql`site.timezone`),
        sql`COALESCE(receipt.site_name,site.name)`,sql`COALESCE(receipt.member_code,member.member_code)`,sql`COALESCE(receipt.member_name,member.full_name)`,
        sql`COALESCE(receipt.period_start,period.starts_on)`,sql`COALESCE(receipt.period_end,period.ends_on_exclusive-1)`, mad(sql`payment.amount_minor`),
        sql`CASE WHEN reversal.payment_id IS NULL THEN ${mad(sql`payment.amount_minor`)} ELSE '0,00' END`,
        sql`payment.currency`, choice(sql`payment.method`, { cash: 'Espèces' }), sql`COALESCE(collector.name,receipt.collector_name)`,
        sql`CASE WHEN reversal.payment_id IS NULL THEN 'Valide' ELSE 'Annulé' END`,
        moment(sql`reversal.reversed_at`, sql`site.timezone`), sql`reverser.name`, sql`reversal.reason`, sql`payment.backdate_reason`,
        sql`replaced.replaces_payment_id`, sql`replacement.payment_id`,
        mad(sql`payment.original_price_minor`), mad(sql`payment.changed_price_minor`), sql`payment.price_change_reason`,
        sql`period.offer_name`, mad(sql`period.normal_price_minor`), mad(sql`(period.normal_price_minor - period.price_minor)`),
        sql`receipt.gym_name`,sql`receipt.plan_name`,sql`receipt.collector_name`,sql`receipt.names_copied_on`)}
      FROM app.payments AS payment
      LEFT JOIN app.payment_receipts receipt ON receipt.organization_id=payment.organization_id AND receipt.payment_id=payment.id
      LEFT JOIN app.membership_periods AS period
        ON period.organization_id = payment.organization_id AND period.id = payment.membership_period_id
      LEFT JOIN app.customers AS member ON receipt.payment_id IS NULL AND member.organization_id = payment.organization_id
        AND member.id = COALESCE(period.customer_id, payment.customer_id)
      JOIN app.sites AS site ON site.organization_id = payment.organization_id AND site.id = payment.collected_site_id
      LEFT JOIN app.payment_reversals AS reversal
        ON reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id
      LEFT JOIN ${people(organizationId)} AS collector ON collector.auth_user_id = payment.recorded_by_auth_user_id
      LEFT JOIN app.payment_replacements AS replaced
        ON replaced.organization_id = payment.organization_id AND replaced.payment_id = payment.id
      LEFT JOIN app.payment_replacements AS replacement
        ON replacement.organization_id = payment.organization_id AND replacement.replaces_payment_id = payment.id
      LEFT JOIN ${people(organizationId)} AS reverser ON reverser.auth_user_id = reversal.reversed_by_auth_user_id
      WHERE payment.organization_id = ${organizationId}::uuid
      ORDER BY payment.received_at, payment.id`,
  },
  {
    name: 'lignes-de-paiement.csv',
    columns: ['Paiement', 'Reçu le', 'Ligne', 'Type', 'Libellé', 'Montant (MAD)', 'Montant net (MAD)', 'État'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`payment.id`, moment(sql`payment.received_at`, sql`site.timezone`), sql`line.position`,
        choice(sql`line.kind`, { membership: 'Abonnement', discount: 'Remise', supplement: 'Supplément', insurance: 'Assurance', fee: 'Frais' }),
        sql`line.label`, mad(sql`line.amount_minor`),
        sql`CASE WHEN reversal.payment_id IS NULL THEN ${mad(sql`line.amount_minor`)} ELSE '0,00' END`,
        sql`CASE WHEN reversal.payment_id IS NULL THEN 'Valide' ELSE 'Annulé' END`)}
      FROM app.payment_lines AS line
      JOIN app.payments AS payment ON payment.organization_id = line.organization_id AND payment.id = line.payment_id
      JOIN app.sites AS site ON site.organization_id = payment.organization_id AND site.id = payment.collected_site_id
      LEFT JOIN app.payment_reversals AS reversal
        ON reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id
      WHERE line.organization_id = ${organizationId}::uuid
      ORDER BY payment.received_at, payment.id, line.position`,
  },
  {
    name: 'mouvements-de-caisse.csv',
    columns: ['Session', 'Paiement', 'Date', 'Site', 'Matricule', 'Nom complet', 'Mouvement', 'Montant (MAD)', 'Personne', 'Origine de l’argent', 'Enregistré par', 'Enregistré le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`session_link.session_id`, sql`movement.payment_id`, moment(sql`movement.occurred_at`, sql`site.timezone`), sql`site.name`, ...member,
        choice(sql`movement.kind`, { received: 'Argent reçu', returned: 'Argent rendu' }), mad(sql`movement.amount_minor`),
        sql`person.name`, choice(sql`movement.source`, { drawer: 'Caisse', other: 'Autre' }), sql`recorder.name`,
        moment(sql`movement.recorded_at`, sql`site.timezone`))}
      FROM app.cash_movements AS movement
      LEFT JOIN app.cash_session_movements AS session_link ON session_link.organization_id = movement.organization_id AND session_link.movement_id = movement.id
      JOIN app.payments AS payment ON payment.organization_id = movement.organization_id AND payment.id = movement.payment_id
      LEFT JOIN app.membership_periods AS period
        ON period.organization_id = payment.organization_id AND period.id = payment.membership_period_id
      JOIN app.customers AS member ON member.organization_id = payment.organization_id
        AND member.id = COALESCE(period.customer_id, payment.customer_id)
      JOIN app.sites AS site ON site.organization_id = movement.organization_id AND site.id = movement.site_id
      LEFT JOIN ${people(organizationId)} AS person ON person.auth_user_id = movement.person_auth_user_id
      LEFT JOIN ${people(organizationId)} AS recorder ON recorder.auth_user_id = movement.recorded_by_auth_user_id
      WHERE movement.organization_id = ${organizationId}::uuid
      ORDER BY movement.occurred_at, movement.id`,
  },
  {
    name: 'sessions-de-caisse.csv',
    columns: ['Session', 'Site', 'Personne', 'Ouverture', 'Fond initial (MAD)', 'Ajouts nets (MAD)', 'Compté (MAD)', 'Attendu (MAD)', 'Clôture', 'Note', 'Compté par', 'Motif exceptionnel'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`session.id`, sql`site.name`, sql`person.name`, moment(sql`session.opened_at`, sql`site.timezone`),
        mad(sql`session.opening_minor`), mad(sql`COALESCE((SELECT sum(a.amount_minor) FROM app.cash_session_adjustments a WHERE a.organization_id=session.organization_id AND a.session_id=session.id),0)`), mad(sql`session.counted_minor`), mad(sql`session.expected_minor`),
        moment(sql`session.closed_at`, sql`site.timezone`), sql`session.note`,sql`counter.name`,sql`session.exceptional_reason`)}
      FROM app.cash_sessions AS session
      JOIN app.sites AS site ON site.organization_id = session.organization_id AND site.id = session.site_id
      LEFT JOIN ${people(organizationId)} AS person ON person.auth_user_id = session.person_auth_user_id
      LEFT JOIN ${people(organizationId)} AS counter ON counter.auth_user_id=COALESCE(session.counted_by_auth_user_id,session.person_auth_user_id)
      WHERE session.organization_id = ${organizationId}::uuid
      ORDER BY session.opened_at, session.id`,
  },
  {
    name: 'corrections-de-caisse.csv',
    columns: ['Session', 'Paiement', 'Site', 'Annulé le', 'Annulation (MAD)', 'Argent rendu (MAD)', 'Rendu le', 'Origine'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`session.id`,sql`payment.id`,sql`site.name`,moment(sql`r.reversed_at`,sql`site.timezone`),
        mad(sql`payment.amount_minor`),mad(sql`COALESCE(-returned.amount_minor,0)`),moment(sql`returned.occurred_at`,sql`site.timezone`),
        choice(sql`returned.source`,{drawer:'Caisse',other:'Hors caisse'}))}
      FROM app.payment_reversals r
      JOIN app.cash_movements received ON received.organization_id=r.organization_id AND received.payment_id=r.payment_id AND received.kind='received'
      JOIN app.cash_session_movements link ON link.organization_id=received.organization_id AND link.movement_id=received.id
      JOIN app.cash_sessions session ON session.organization_id=link.organization_id AND session.id=link.session_id
      JOIN app.sites site ON site.organization_id=session.organization_id AND site.id=session.site_id
      JOIN app.payments payment ON payment.organization_id=r.organization_id AND payment.id=r.payment_id
      LEFT JOIN app.cash_movements returned ON returned.organization_id=r.organization_id AND returned.payment_id=r.payment_id AND returned.kind='returned'
      WHERE r.organization_id=${organizationId}::uuid AND session.closed_at IS NOT NULL AND r.reversed_at>=session.counted_at
      ORDER BY r.reversed_at,r.id`,
  },
  {
    name: 'remises-de-caisse.csv',
    columns: ['Session', 'Site', 'Comptage', 'Action', 'Personne', 'Date', 'Compté (MAD)', 'Attendu (MAD)', 'Écart (MAD)', 'Motif'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`e.session_id`, sql`site.name`, sql`e.round`,
        choice(sql`e.action`, { confirmed: 'Argent reçu', reopened: 'Réouverture', counted: 'Comptage', noted: 'Motif' }),
        sql`person.name`, moment(sql`e.occurred_at`,sql`site.timezone`),
        mad(sql`e.counted_minor`),mad(sql`e.expected_minor`),mad(sql`e.counted_minor-e.expected_minor`),sql`e.note`)}
      FROM app.cash_handover_events e
      JOIN app.cash_sessions session ON session.organization_id=e.organization_id AND session.id=e.session_id
      JOIN app.sites site ON site.organization_id=session.organization_id AND site.id=session.site_id
      LEFT JOIN ${people(organizationId)} AS person ON person.auth_user_id=e.actor_auth_user_id
      WHERE e.organization_id=${organizationId}::uuid ORDER BY session.opened_at,session.id,e.round,e.occurred_at,e.id`,
  },
  {
    name: 'ajustements-de-caisse.csv',
    columns: ['Session', 'Site', 'Date', 'Action', 'Montant (MAD)', 'Donneur', 'Enregistré par', 'Motif'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`a.session_id`, sql`site.name`, moment(sql`a.occurred_at`, sql`site.timezone`),
        choice(sql`a.kind`, { added: 'Ajout', cancelled_opening: 'Fond initial annulé', cancelled_addition: 'Ajout annulé', contested: 'Contesté' }),
        mad(sql`a.amount_minor`), sql`giver.name`, sql`recorder.name`, sql`a.reason`)}
      FROM app.cash_session_adjustments a
      JOIN app.cash_sessions session ON session.organization_id=a.organization_id AND session.id=a.session_id
      JOIN app.sites site ON site.organization_id=session.organization_id AND site.id=session.site_id
      LEFT JOIN ${people(organizationId)} AS giver ON giver.auth_user_id=a.giver_auth_user_id
      LEFT JOIN ${people(organizationId)} AS recorder ON recorder.auth_user_id=a.recorded_by_auth_user_id
      WHERE a.organization_id=${organizationId}::uuid ORDER BY a.occurred_at,a.id`,
  },
  {
    name: 'autorisations-de-remboursement.csv',
    columns: ['Paiement', 'Site', 'Personne', 'Autorisé par', 'Autorisé le', 'Montant (MAD)', 'État', 'Terminé le', 'Terminé par'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`a.payment_id`, sql`site.name`, sql`person.name`, sql`author.name`,
        moment(sql`a.authorized_at`, sql`site.timezone`), mad(sql`a.amount_minor`),
        choice(sql`a.state`, { pending: 'En attente', confirmed: 'Confirmé', revoked: 'Retiré', invalidated: 'Invalidé' }),
        moment(sql`a.ended_at`, sql`site.timezone`), sql`ender.name`)}
      FROM app.cash_return_authorizations a
      JOIN app.sites site ON site.organization_id=a.organization_id AND site.id=a.site_id
      LEFT JOIN ${people(organizationId)} AS person ON person.auth_user_id=a.person_auth_user_id
      LEFT JOIN ${people(organizationId)} AS author ON author.auth_user_id=a.authorized_by_auth_user_id
      LEFT JOIN ${people(organizationId)} AS ender ON ender.auth_user_id=a.ended_by_auth_user_id
      WHERE a.organization_id=${organizationId}::uuid ORDER BY a.authorized_at,a.id`,
  },
  {
    name: 'equipe.csv',
    columns: ['Nom', 'E-mail', 'Rôle', 'Sites', 'Ajouté le', 'Désactivé le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`staff.display_name`, sql`staff.contact_email`,
        sql`COALESCE(role.name, ${choice(sql`staff.role`, { owner: 'Propriétaire', manager: 'Gérant' })})`,
        sql`(SELECT string_agg(site.name, ', ' ORDER BY site.name)
          FROM app.site_assignments AS assignment
          JOIN app.sites AS site ON site.organization_id = assignment.organization_id AND site.id = assignment.site_id
          WHERE assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
            AND assignment.revoked_at IS NULL)`,
        moment(sql`staff.created_at`, sql`gym.timezone`), moment(sql`staff.revoked_at`, sql`gym.timezone`))}
      FROM app.staff_memberships AS staff ${joinGym(sql`staff`)}
      LEFT JOIN app.staff_roles AS role ON role.organization_id = staff.organization_id AND role.id = staff.custom_role_id
      WHERE staff.organization_id = ${organizationId}::uuid
      ORDER BY staff.created_at, staff.id`,
  },
  {
    name: 'roles.csv',
    columns: ['Rôle', 'Autorisation'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`role.name`, sql`permission.permission_key`)}
      FROM app.staff_roles AS role
      LEFT JOIN app.staff_role_permissions AS permission ON permission.staff_role_id = role.id
      WHERE role.organization_id = ${organizationId}::uuid
      ORDER BY role.name, role.id, permission.permission_key`,
  },
  {
    name: 'messages-whatsapp.csv',
    columns: ['Message', 'Langue', 'Texte', 'Fin du message'],
    rows: (organizationId) => sql`
      SELECT ${cells(choice(sql`text.message`, {
        welcome: 'Bienvenue', ending: 'Fin proche', comeback: 'Retour', unpaid: 'Impayé', receipt: 'Reçu', closure: 'Fermeture',
      }), choice(sql`text.language`, languages), sql`text.body`, sql`text.closing`)}
      FROM app.organization_message_texts AS text
      WHERE text.organization_id = ${organizationId}::uuid
      ORDER BY text.message, text.language`,
  },
  {
    name: 'rappels.csv',
    columns: ['Envoyé le', 'Matricule', 'Nom complet', 'Type', 'Langue', 'Date concernée', 'Envoyé par'],
    rows: (organizationId) => sql`
      SELECT ${cells(moment(sql`reminder.sent_at`, sql`gym.timezone`), ...member,
        choice(sql`reminder.kind`, { expiring: 'Fin proche', expired: 'Abonnement terminé', overdue: 'Paiement en retard' }),
        choice(sql`reminder.language`, languages), sql`reminder.subject_date`, sql`reminder.sent_by_name`)}
      FROM app.member_reminders AS reminder ${joinMember(sql`reminder`)} ${joinGym(sql`reminder`)}
      WHERE reminder.organization_id = ${organizationId}::uuid
      ORDER BY reminder.sent_at, reminder.id`,
  },
  {
    name: 'changements-de-site.csv',
    columns: ['Date', 'Matricule', 'Nom complet', 'Ancien site', 'Nouveau site', 'Par'],
    rows: (organizationId) => sql`
      SELECT ${cells(moment(sql`move.moved_at`, sql`gym.timezone`), ...member, sql`origin.name`, sql`destination.name`, sql`person.name`)}
      FROM app.member_site_moves AS move ${joinMember(sql`move`)} ${joinGym(sql`move`)}
      JOIN app.sites AS origin ON origin.organization_id = move.organization_id AND origin.id = move.from_site_id
      JOIN app.sites AS destination ON destination.organization_id = move.organization_id AND destination.id = move.to_site_id
      LEFT JOIN ${people(organizationId)} AS person ON person.auth_user_id = move.moved_by_auth_user_id
      WHERE move.organization_id = ${organizationId}::uuid
      ORDER BY move.moved_at, move.id`,
  },
  {
    name: 'archivages.csv',
    columns: ['Date', 'Matricule', 'Nom complet', 'Action', 'Origine', 'Par'],
    rows: (organizationId) => sql`
      SELECT ${cells(moment(sql`event.occurred_at`, sql`gym.timezone`), ...member,
        choice(sql`event.action`, { archived: 'Archivé', returned: 'Réactivé' }),
        choice(sql`event.origin`, { manual: 'Manuel', automatic: 'Automatique' }), sql`person.name`)}
      FROM app.member_archive_events AS event ${joinMember(sql`event`)} ${joinGym(sql`event`)}
      LEFT JOIN ${people(organizationId)} AS person ON person.auth_user_id = event.actor_auth_user_id
      WHERE event.organization_id = ${organizationId}::uuid
      ORDER BY event.occurred_at, event.id`,
  },
  {
    name: 'fermetures.csv',
    columns: ['Site', 'Du', 'Au', 'Motif', 'Créée le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`site.name`, sql`closure.starts_on`, sql`closure.ends_on`, sql`closure.reason`, moment(sql`closure.created_at`, sql`site.timezone`))}
      FROM app.site_closures AS closure
      JOIN app.sites AS site ON site.organization_id = closure.organization_id AND site.id = closure.site_id
      WHERE closure.organization_id = ${organizationId}::uuid
      ORDER BY closure.starts_on, closure.id`,
  },
  {
    name: 'prolongations.csv',
    columns: ['Site', 'Abonnement', 'Matricule', 'Nom complet', 'Ancienne fin', 'Nouvelle fin', 'Jours ajoutés', 'État', 'Créée le', 'Annulée le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`site.name`, sql`extension.membership_id`, ...member, sql`extension.before_end_date`, sql`extension.after_end_date`,
        sql`extension.lost_days`, choice(sql`extension.status`, { active: 'Active', undone: 'Annulée' }),
        moment(sql`extension.created_at`, sql`site.timezone`), moment(sql`extension.undone_at`, sql`site.timezone`))}
      FROM app.site_closure_extensions AS extension ${joinMember(sql`extension`)}
      JOIN app.sites AS site ON site.organization_id = extension.organization_id AND site.id = extension.site_id
      WHERE extension.organization_id = ${organizationId}::uuid
      ORDER BY extension.created_at, extension.id`,
  },
  {
    name: 'annonces.csv',
    columns: ['Titre', 'Texte', 'Priorité', 'Destinataires', 'Publiée le', 'Expire le', 'Retirée le'],
    rows: (organizationId) => sql`
      SELECT ${cells(sql`announcement.title`, sql`announcement.body`,
        choice(sql`announcement.priority`, { normal: 'Normale', important: 'Importante' }),
        sql`CASE
          WHEN NOT announcement.targeted THEN 'Toute l’équipe'
          WHEN announcement.audience_kind = 'roles' THEN (SELECT string_agg(role.name, ', ' ORDER BY role.name)
            FROM app.announcement_roles AS target
            JOIN app.staff_roles AS role ON role.organization_id = target.organization_id AND role.id = target.role_id
            WHERE target.organization_id = announcement.organization_id AND target.announcement_id = announcement.id)
          WHEN announcement.audience_kind = 'people' THEN (SELECT string_agg(staff.display_name, ', ' ORDER BY staff.display_name)
            FROM app.announcement_people AS target
            JOIN app.staff_memberships AS staff ON staff.organization_id = target.organization_id AND staff.id = target.staff_membership_id
            WHERE target.organization_id = announcement.organization_id AND target.announcement_id = announcement.id)
          ELSE (SELECT string_agg(site.name, ', ' ORDER BY site.name)
            FROM app.announcement_sites AS target
            JOIN app.sites AS site ON site.organization_id = target.organization_id AND site.id = target.site_id
            WHERE target.organization_id = announcement.organization_id AND target.announcement_id = announcement.id)
        END`,
        moment(sql`announcement.published_at`, sql`gym.timezone`), moment(sql`announcement.expires_at`, sql`gym.timezone`),
        moment(sql`announcement.withdrawn_at`, sql`gym.timezone`))}
      FROM app.announcements AS announcement ${joinGym(sql`announcement`)}
      WHERE announcement.organization_id = ${organizationId}::uuid
      ORDER BY announcement.published_at, announcement.id`,
  },
];
