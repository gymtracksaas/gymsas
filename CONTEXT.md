# Gymtrack product and domain context

Gymtrack helps Moroccan gym operators manage organizations, sites, members, plans, memberships and cash. This file owns business vocabulary and access intent. [PRODUCT](PRODUCT.md) says what the product does, [API notes](docs/api-notes.md) hold server rules, and [AGENTS](AGENTS.md) covers how to build.

## People and scopes

- **Supabase Auth user:** an authenticated identity, not automatically a customer or staff member.
- **Platform administrator:** separate platform capability for narrowly defined provisioning and audit operations; no implicit customer-business access.
- **Organization:** tenant boundary; a site belongs to exactly one organization.
- **Site:** an Owner can consult and edit sites in their own organization and create sites until the organization has two, including the first site added during onboarding. A Platform Admin can add more through the provisioning workspace. See [Owner site management](docs/api/organizations.md#owner-site-management).
- **Free trial request:** a public, unauthenticated application for review submitted through "Commencer l’essai gratuit de 14 jours" at `/free-trial`. The code and the API keep its first name, demo request. It is a private pending record, not an Auth user, organization, staff membership, role grant or scheduled appointment. A Platform Admin reviews, rejects or approves it; approval leads to provisioning.
- **Owner / manager:** organization staff roles conveyed by a live staff membership. A manager's site assignments can be revoked. Revoked staff have no business access.
- **Custom staff role:** an organization-defined role that stores explicit catalogue permission keys. Exactly one role governs a staff membership, and site assignments stay separate. `owner` and `platform_admin` are not selectable, and staff or role administration is never grantable. Access is denied until the deployment activates the exact action through `RBAC_CUSTOM_ROLE_ACTIONS`; a stored grant or role assignment never activates it. Once any action is activated, every active custom role also reads the announcements addressed to it without a stored grant. **Caissier** is a ready-made custom role for reception and cash collection. See [staff and roles](docs/api/staff.md).
- **Member:** product term for a gym customer; current SQL names the record `app.customers`. A customer need not have a Supabase Auth identity.
- **Member move:** the member goes to another site of the same organization with the same code, customer memberships and history. Received cash stays at the site that collected it; unpaid periods go to the new site. The Owner can do it, or a custom role with `members.move` and `members.read` at both sites. A manager cannot. See [move](docs/api/members.md#move-to-another-site).
- **Archived member:** a member out of the daily lists, who keeps the code, memberships, payments and history. It is separate from active and inactive. In French: **Archiver**, **Archivés** and **Réactiver**. The Owner can do it, or a custom role with `members.archive`. See [archive](docs/api/members.md#archive-and-return).
- **Confirmed reminder:** a staff member's own statement that they sent a WhatsApp reminder to a member. It does not prove delivery. It belongs to the member, not to a site or a period, and warns colleagues for 24 hours without blocking them. See [confirmed reminders](docs/api/memberships.md#confirmed-reminders).
- **Offer:** a reduction on chosen membership plans for new members, renewals or both, with optional first and last days. It is planned, active or ended. See [offers](docs/api/offers.md).
- **Message text:** the words of one WhatsApp message in one language, written by the Owner for the whole gym. Without one, the message uses the text of the application. See [message texts](docs/api/memberships.md#whatsapp-message-texts).
- **Staff membership:** access relationship between an Auth user and an organization. **Customer membership:** commercial relationship between a customer and a plan. These are different concepts.
- **Profile photo:** A private image for a customer or an Auth account. Customer photos belong to an organization and follow Member read/update site permissions. An Auth account owns its photo across organizations; an Owner can view it from that account's staff membership, but cannot edit it there.
- **Membership plan:** organization-scoped offer. Customers and customer memberships have site scope; a customer membership references a customer at that site and a plan in the same organization.
- **GymTrack plan / gym subscription:** what a gym pays Gymtrack for, and the period in which one gym has one such plan. Platform administrators manage both. They are not the membership plans a gym sells. See [rules](docs/api/organizations.md#gymtrack-plans-and-gym-subscriptions).
- **Agreement:** the terms a customer membership captures at creation: price, interval, calendar rule and currency. A later plan edit never changes it.
- **Payment period:** one calendar period of an agreement. It is paid, unpaid, overdue, exempt or cancelled. **Not paid:** a membership whose amount staff record for later collection; it has no receipt until it is collected. **Receipt:** the immutable record of a full cash payment. **Reversal:** an Owner's reasoned correction; the original receipt stays. See [payments](docs/api/payments.md).
- **Cash code (PIN):** a personal 4-digit code for each staff member in one organization, required for collection when the Owner turns it on.
- **Membership deadlines:** agreements ending today or within the next seven days, expired agreements without a successor, and overdue payment periods, all by the site date. Authorized staff read and renew; only the Owner exports. See [deadlines](docs/api/memberships.md#deadlines-list).
- **Session:** a signed-in period with [two limits](docs/agents/architecture.md#session-expiry): one hour without recorded activity, and 8 hours in total.

The current constraints and policies are in [versioned SQL](supabase/migrations/). Do not copy schema details here.

## French words on gym screens

The Owner approved the first nine words on 2026-12-24 (#647). The others are already used on the French screens or follow from them. Use one word for one thing in the menu, titles, buttons and messages, and address the reader with "vous".

| Term in code and API | Word on the screen |
|---|---|
| Dashboard | Tableau de bord |
| Member | Membre |
| Customer membership | Abonnement |
| Plan | Formule |
| Staff | Équipe; one person is "une personne de l’équipe" |
| Role | Rôle |
| Owner | Propriétaire |
| Set my cash code | Mon code de caisse |
| Register and collect | Nouveau membre et encaissement |
| Gym, organization | Salle; Organisation only for the setting or the choice between several |
| Site, Manager | Site, Manager |
| Deadlines, cash ledger, announcements | Échéances, Caisse, Annonces |
| Collection, receipt, collector | Encaissement, Reçu, Encaisseur |
| Active, inactive, suspended | Actif, Inactif, Suspendu (agree with the noun) |
| Overdue list, not paid, no amount recorded | Paiements en retard, Non payé, Règlement non enregistré |
| Paid, free | Payé, Gratuit |
| Valid until, expired on | Valable jusqu’au, Expiré le |
| Clear filters | Réinitialiser |
| Permission | Autorisation |
| Billing period | Période de règlement |
| Sign in, log out | Se connecter, Se déconnecter |
| Temporary password | Mot de passe temporaire |
| Save, cancel, close, retry | Enregistrer, Annuler, Fermer, Réessayer |

Never translate what a gym typed, such as a role, plan or site name. Addresses, API fields, error codes and stored values stay in English.

## Initial customer-business access contract

| Actor or state | Customers and customer memberships | Plans |
|---|---|---|
| Active owner | Read/create/update in own organization | Read/create/update in own organization |
| Active manager | Read/create/update at unrevoked assigned sites | Read in own organization; no writes |
| Custom-role staff | Denied unless the action is activated through `RBAC_CUSTOM_ROLE_ACTIONS`; then the role's granted catalogue keys apply at assigned sites | Read only when `plans.read` is granted and activated; plan writes stay Owner-only and are never grantable |
| Revoked staff or missing identity | No business access | No business access |
| Unrelated tenant | No business access | No business access |
| Platform admin without staff membership | No implicit customer-business access | No implicit customer-business access |
| Suspended organization | Reads under applicable staff/site rules; writes denied | Reads retained; writes denied |

No physical deletion grant is implied. This table describes customer-business policies; it does not grant platform provisioning, invitation acceptance or context site enumeration. API operations must resolve live relationships, and RLS/constraints defend row access and integrity. A client selection is a requested target, never evidence of entitlement.

An active Manager without a site can enter the workspace and sees a genuine no-site state. Hiding a filter never widens access. See [workspace context](docs/api/organizations.md#workspace-context) for the API behaviour.

## How people get access

- **Free trial request to Owner:** a public free trial request stores one pending record and creates no account or access. A Platform Admin creates the first Owner by approving it, or from an existing organization in setup without an active Owner. Both use a temporary password, a mandatory change and first-site setup. See [first Owner provisioning](docs/api/organizations.md#first-owner-provisioning).
- **Staff:** the Owner creates the account with a role and sites. The person receives a temporary password.
- **Older invitations:** no new ones are issued. Existing ones [keep their rules](docs/api/organizations.md#older-invitations).
- **Forgotten password:** a person with an active account can reset it by email. Recovery never replaces a pending or expired temporary password and never restores revoked access. See [password recovery](docs/api/authentication.md#password-recovery-by-email).

## Product choices requiring decisions

These rules are implemented. Do not redesign them from an old issue or a generic billing example:

- Plan prices are exact decimals; agreement and period amounts are integer minor units. Never convert bigint amounts through JavaScript Number.
- Period generation uses the captured agreement terms, never the plan's current terms.
- [Membership validity](docs/api/memberships.md#membership-validity) uses the site timezone and inclusive dates. Manual expired, suspended and cancelled states take precedence. Reads never change the recorded status, and payment state is separate.

Refunds, deletion and retention, and customer identity links still need their own reviewed scope. Do not decide them in engineering guidance.


- **Cash session:** one person's physical drawer at one site, opened on the first actual cash movement. The amount counted is immutable once saved; the expected amount is disclosed only after the count. A discrepancy needs a note. The cash session is not income, a payment reversal, or an owner hand-over confirmation.
