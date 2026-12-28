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

[CONTEXT.md](CONTEXT.md#people-and-scopes) defines each person and the [access table](CONTEXT.md#initial-customer-business-access-contract).

- **Gym Owner (Primary):** Runs the organization across its sites: sites, members, plans, memberships, deadlines, staff, custom roles, announcements, cash and receipts. Only the Owner reverses a payment, reads the Caisse ledger and exports deadlines.
- **Gym Manager (Primary):** Runs reception at assigned sites: members, memberships, deadlines, renewals, cash collection and receipts. Reads plans without write access.
- **Custom-Role Staff (Primary, rollout-gated):** Holds an organization-defined role, such as the **Caissier** preset. Has only the actions the role grants and the deployment enables. Plan writes, payment reversals and staff or role administration are never grantable.
- **Platform Administrator (Internal Operator):** Reviews public free trial requests and provisions organizations, first Owners and additional sites. Has no implicit customer-business access.
- **Member (Domain Record, Not a User):** A gym customer belonging to one site. A member needs no login.

## Brand Personality & Voice

- **Tone:** Calm, exact, operational, and direct.
- **Clarity over flair:** Show real names, site scope, member numbers, dates, and exact states. Never obscure operational status behind decorative copy.
- **Zero hedging:** UI labels, empty states, denials, and confirmations state what happened and what the operator can do next.
- **State precision:** Keep distinct concepts visibly separate:
  - **Member status** (`active` / `inactive`) is not membership validity.
  - **Membership validity** (`active`, `upcoming`, `expired`, `suspended`, `cancelled`, calculated in the site's timezone) is not payment status.
  - **Payment state** (payment periods, cash receipts, reversals) is separate from both.

## Core Capabilities

- **Organizations & Sites:** Isolated organizations with site-scoped data and site switching. Owners create and edit up to two sites, including the first one.
- **Member Directory:** Live search by first name, last name, phone or member number, site and status filters, newest-first pages of 25, and permission-gated creation, profile updates and private profile photos.
- **Registration with collection:** One form creates the member, the membership and its first period, records the full cash payment and shows the receipt.
- **Membership Plans:** Organization-scoped offers with exact decimal prices and an active/inactive state.
- **Customer Memberships & Agreement Snapshots:** Site-scoped agreements linking a member and a plan. Each agreement keeps the price, interval, calendar rule and currency of its creation, so later plan edits never change it.
- **Payment Periods & Front-Desk Cash:** Calendar periods, full cash payments, immutable receipts and reasoned Owner-only reversals, with exact integer amounts. An Owner can require each person's personal cash code.
- **Caisse & Cash Summary:** An Owner ledger with site, date, collector and reversal filters. The Dashboard shows net cash for today, this week and this month, by site and collector, to Owners and to custom roles allowed to see it.
- **Membership Deadlines & Renewal:** Site-date views of memberships ending today or within seven days, expired memberships and overdue payments, with renewal and collection. Only the Owner can export them to CSV.
- **WhatsApp Reminders & Receipts:** Staff open a prepared French message in WhatsApp, from a deadline or a receipt, and send it themselves. Gymtrack sends nothing automatically and does not record whether it was sent. The text can also be copied.
- **Internal Announcements:** Owners preview, publish and withdraw plain-text announcements for the whole team, sites, roles or people, with an optional expiry in Casablanca time, and see who has read them. Active staff read theirs in the dashboard bell, and the home page highlights the latest important one. The bell refreshes every 5 minutes in a visible tab, and one minute after a failed read. There is no reminder and no "mark all as read".
- **Team & Access:** Owners create staff accounts, assign roles and sites, reset cash codes and deactivate access. Every action is checked live by the server and PostgreSQL RLS.
- **Accounts & Sessions:** New Owners and staff receive a temporary password by email, valid for 72 hours, and must change it. People with an active account can reset a forgotten password by email. A session ends one hour after the last recorded activity, and after 8 hours in any case; a warning appears two minutes before. Everyone manages their own photo on **Mon profil**.
- **Free Trial Requests & Onboarding:** Public French landing page and free trial request form, Platform Admin approval and provisioning, then Owner first-site setup.

## Product Constraints

- **Access:** The server decides access; a selector or hidden button never does. Suspended organizations keep permitted reads and refuse writes. Revoked staff have no access. An active Manager without a site can enter and sees honest no-site states.
- **Privacy minimization:** Display only the member fields needed for identification and the current task. Keep search queries scoped and out of unnecessary surfaces.
- **Explicit non-goals for UI passes:** Do not invent rules for customer login linking, physical deletion/retention, partial payments, refunds, or alternative billing calendars. Those require dedicated product and domain specifications.

## Pricing & Offer

- **Model:** B2B onboarding for gym operators, starting with a reviewed 14-day free trial request.
- **Acquisition:** Operators request access via the public free trial request form; Platform Administrators review and provision approved organizations.
- **Public Tiers:** Self-serve pricing tiers are not published in this repository.

## Source of Truth

- [CONTEXT.md](CONTEXT.md) — Detailed domain vocabulary, access matrix, and open domain decisions.
- [DESIGN.md](DESIGN.md) — Visual tokens, typography, component styling and layout.
- [AGENTS.md](AGENTS.md) — Engineering workflow, verification commands, and security boundaries.
- [docs/UI-UX.md](docs/UI-UX.md) — Screen behaviour, dialogs, copy and component rules.
- [docs/api-notes.md](docs/api-notes.md) — Server rules by domain and API contracts.
- [supabase/migrations/](supabase/migrations/) — Authoritative database schema, constraints, and RLS policies.
