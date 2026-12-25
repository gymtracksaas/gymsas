---
$type: Product
name: "Gymtrack"
description: "Multi-site gym operations software for Moroccan gym operators managing organizations, sites, members, plans, memberships, deadlines, and front-desk cash collection."
category: "BusinessApplication"
---

# Gymtrack

Gymtrack is operational software for Moroccan gym operators running one or more fitness clubs. It organizes organizations, sites, members, membership plans, customer memberships, renewal deadlines, and front-desk cash collection inside strict tenant and site boundaries.

## Product Purpose

Gym staff work at busy front desks and across multiple sites where speed, accuracy, and access control matter equally. Gymtrack replaces spreadsheets and ad-hoc cash tracking with a single workspace where authorized staff locate a member quickly, verify exact membership and payment state, and execute permitted actions without cross-site errors or unrecorded cash changes.

Defaults match Moroccan gym operations: `MAD` currency and `Africa/Casablanca` timezone. **Language (Owner decision of 2026-12-24, #647):** every public and gym screen is in French, without a language choice. Platform administration stays in English, because only the GymTrack team uses it. The words are in [the glossary](CONTEXT.md#french-words-on-gym-screens).

## Audience

- **Gym Owner (Primary):** Runs the organization across its sites. Reads, creates, and updates sites (up to two self-service sites including first-site onboarding), members, plans, customer memberships, deadlines, custom staff roles, cash collection/receipts, and Owner-only reasoned payment reversals with a personal cash code.
- **Gym Manager (Primary):** Handles day-to-day reception and member operations at explicitly assigned sites. Reads, creates, and updates members and customer memberships only at unrevoked assigned sites, reads organization plans without write access, and can view deadlines, collect cash, read receipts, renew with collection, and register & collect cash at assigned sites. Payment reversals remain Owner-only.
- **Custom-Role Staff (Primary, rollout-gated):** Holds an organization-defined role with explicit catalogue permissions (including member, plan-read, membership, deadline, receipt, and cash-collection actions when granted). Access is deny-by-default and active only for actions explicitly enabled in the deployment (`RBAC_CUSTOM_ROLE_ACTIONS`); once custom roles are enabled, reading announcements needs no permission. Plan writes, payment reversals, and staff/role administration are never grantable.
- **Platform Administrator (Internal Operator):** Reviews public demo requests and provisions organizations, initial owners, and additional sites. Platform admin capability grants zero implicit customer-business access.
- **Member (Domain Record, Not a User):** A gym customer (`app.customers`) belonging to one site. A member does not need a login or Supabase Auth identity.

## Brand Personality & Voice

- **Tone:** Calm, exact, operational, and direct.
- **Clarity over flair:** Show real names, site scope, member numbers, dates, and exact states. Never obscure operational status behind decorative copy.
- **Zero hedging:** UI labels, empty states, denials, and confirmations state what happened and what the operator can do next.
- **State precision:** Keep distinct concepts visibly separate:
  - **Member status** (`active` / `inactive`) is not membership validity.
  - **Membership validity** (`active`, `upcoming`, `expired`, `suspended`, `cancelled`, calculated in the site's timezone) is not payment status.
  - **Payment state** (payment periods, cash receipts, reversals) is separate from both.

## Core Capabilities

- **Internal notifications:** Owners can preview, publish and withdraw plain-text announcements for the whole team, selected sites, selected custom roles or selected people in their own organization, optionally set a Casablanca expiration time and consult their history; only Owners can do these. Every active staff member, including cashiers and custom roles, can open the dashboard bell to read active announcements: announcements for the whole team reach everyone, and the others reach Owners and, once each, the staff who currently have one of the chosen sites or roles or who were chosen by name. Before publishing, Owners see how many people receive it. Normal priority is the default. The dashboard home highlights the latest authorized active important message with expandable text. The bell and banner refresh together every minute in visible tabs and on return. The badge counts the announcements a person has not read; opening the full text marks that one as read for this person on every device. Owners see how many recipients have read each announcement and who, and staff are told so. Announcements published before readings existed are not tracked. There is no reminder and no "mark all as read".
- **Organizations & Sites:** Multi-tenant organization isolation with site-scoped operational data, site switching, and Owner site creation/editing.
- **Member Directory:** Live search (first name, last name, phone), authorized site and status filters, newest-first pagination (25 per page), and permission-gated creation, profile updates and private profile photos.
- **Personal profile:** Every signed-in account can manage its own photo on Mon profil. Staff detail shows that account photo to an authorized Owner.
- **Membership Plans:** Organization-scoped offers with exact decimal prices and active/inactive lifecycle.
- **Customer Memberships & Agreement Snapshots:** Site-scoped commercial agreements linking a member and a plan. Each agreement captures its price, interval, calendar rule, and currency at creation; future periods never drift when a plan is edited later.
- **Payment Periods & Front-Desk Cash:** Calendar period generation, full cash payment recording, reasoned payment reversals (protected by personal cash code), and financial read histories using exact integer minor units.
- **Membership Deadlines & Export:** Site-date views of agreements ending today or within seven days and overdue payment periods, with direct renewal checkout and CSV export.
- **Role-Based Access Control:** Live server-side authorization and PostgreSQL RLS enforcing Owner, Manager, custom-role, revoked-staff, and suspended-organization boundaries.
- **Demo Acquisition & Onboarding:** Public French landing page and `Demander une démo` intake (`POST /demo-requests`), Platform Admin approval and organization provisioning, temporary credential delivery with mandatory password change, and Owner first-site setup.

## Product Constraints

- **Tenant and site authority:** Organization is the tenant boundary; every member and membership belongs to one site. UI selectors express intent only; API and PostgreSQL RLS remain authoritative.
- **Suspended organizations:** Retain permitted historical reads; all writes are denied.
- **Revoked staff and unassigned managers:** Revoked staff have no business access. Active managers without assigned operational sites can enter the workspace and see honest no-site states; hiding a site filter never widens access.
- **Privacy minimization:** Display only the member fields needed for identification and the current task. Keep search queries scoped and out of unnecessary surfaces.
- **Explicit non-goals for UI passes:** Do not invent rules for customer login linking, physical deletion/retention, partial payments, refunds, or alternative billing calendars. Those require dedicated product and domain specifications.

## Pricing & Offer

- **Model:** Demo-led B2B onboarding for gym operators.
- **Acquisition:** Operators request access via the public `Demander une démo` form; Platform Administrators review and provision approved organizations.
- **Public Tiers:** Self-serve pricing tiers are not published in this repository.

## Source of Truth

- [CONTEXT.md](CONTEXT.md) — Detailed domain vocabulary, access matrix, and open domain decisions.
- [DESIGN.md](DESIGN.md) — Visual tokens, typography, component styling, layout, and UI guardrails.
- [AGENTS.md](AGENTS.md) — Engineering workflow, verification commands, and security boundaries.
- [docs/UI-UX.md](docs/UI-UX.md) — Web component architecture and shadcn/UI rules.
- [supabase/migrations/](supabase/migrations/) — Authoritative database schema, constraints, and RLS policies.
