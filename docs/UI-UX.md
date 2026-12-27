# UI/UX guide

Read this for web UI changes, alongside [web rules](../apps/web/AGENTS.md).

Write gym screens in French with the words of [the glossary](../CONTEXT.md#french-words-on-gym-screens),
including labels that only a screen reader reads, loading texts and errors. The page
declares French; Platform administration declares and uses English. Show a label for a
status, never the stored value. `screen-language.test.mjs` refuses English text in the
translated folders, and `frontend-screens.spec.ts` checks the opened pages.

Use the [official shadcn/ui docs](https://ui.shadcn.com/docs) and
[component catalog](https://ui.shadcn.com/docs/components) for current APIs.
shadcn/ui copies component source into this repository; we own that source.

## First Owner for a manually created organization

The Platform Admin organization detail offers **Create Owner account** while the organization is in setup and has no active Owner. The panel shows provisioning and credential delivery status and offers recovery for a pending operation. An existing email returns a conflict. The new Owner completes the temporary-password flow before setting up the first site.

## Where things belong

- `apps/web/components.json` owns CLI paths and style configuration.
- `apps/web/src/components/ui/` contains the shared shadcn components and local
  primitives. Use Button, FieldLabel, Input and NativeSelect for controls.
  Use Alert for messages, Badge for labelled status, Skeleton for loading and
  Table for tabular data. Use the shared Pagination for workspace lists.
- Use Dialog for forms and confirmations. Dialogs center on desktop. On mobile, short tasks open from the bottom
  and wide routed forms fill the available viewport. Use Sheet for the mobile
  navigation drawer. Provide an accessible title and verify initial focus,
  Escape and focus restoration to the initiating control.
  Form dialogs pass `focusFirstField` so typing can start immediately. When a
  workspace page or dialog cannot load, use `WorkspaceFailure`.
  Intercepted forms show a dialog skeleton only after 300 ms of pending
  content. The same dialog stays mounted as pending content is replaced by the
  form, preserving its backdrop and focus. Escape cancels the form even before
  the dialog appears. Ordinary navigation uses page loading.
- Registration from Dashboard or Members replaces the form with its receipt
  in the same dialog. **Inscrire un autre membre** starts a clean attempt.
  The direct URL supports refresh and recovery. There the receipt opens
  over a short confirmation with **Voir le reçu** for reopening it.
- Successful member, membership, plan and role creation in a dialog offers
  the record, another creation or a return to the original workspace.
  Site creation offers another site while quota permits. Dialog edits
  return to the previous screen with a brief live announcement. Direct
  form URLs keep their existing destinations after a save.
- Forms ask before discarding typed values, through
  `apps/web/src/components/unsaved-changes.tsx`. `useUnsavedChanges()` returns a
  guard: put its `track` ref on the element that holds the fields, send every
  way of leaving through `run(leave)`, render `DiscardChangesDialog`, and call
  `saved()` when a save succeeds without leaving the form. Forms inside a shared
  surface read the guard with `useSurroundingUnsavedChanges()`;
  `UnsavedChangesScope` adds one when none surrounds them and `UnsavedEntry`
  tracks a field that sits outside the form element. A form has changed when a
  named, non-hidden control differs from its value when it appeared, compared
  when the user leaves, so keep every user-entered value in such a control (with
  distinct `value` attributes on radio and checkbox inputs). A submitted change
  still asks after a refused or uncertain save, and the question never claims
  that nothing was saved. Dialog forms ask on Cancel, the close button and
  Escape, while clicking outside does nothing. Full-page workspace forms
  (**Nouveau membre et encaissement**, **Annonces**,
  **Modifier le rôle et les sites**, and the
  six dialog forms when opened directly as a page) share the workspace-shell
  guard (`useUnsavedChanges({ beforeUnload: true })`): internal links
  (sidebar, member search, organization switch, back links, registration **Annuler** and
  **Vérifier la liste des membres** during an uncertain registration) ask before
  leaving (closing the mobile navigation sheet first), modified/new-tab clicks
  and clicks on the already open page never ask, and `beforeunload` is armed
  on the first edit (zero work per keystroke, removed on save, discard, leave
  or unmount) so browser refresh and tab close show the browser's native
  warning where supported. The question reads *Abandonner vos modifications ?*,
  *Ce que vous avez saisi sera perdu.*, *Continuer la saisie*, *Abandonner*. A save, log out, session change
  and automatic workspace reload are never blocked (`bypass()` disarms
  `beforeunload` and closes any open discard dialog). Dashboard form popups
  arm the same refresh and tab-close warning, and the workspace-shell
  `bypass()` also reaches the open popup. **Accepted limit:**
  Browser Back and the Android Back gesture leave without asking; browser
  history is never modified or intercepted.
- Use AsyncCombobox for searchable options. Keep permissions, endpoint queries,
  result validation and option labels in the feature that owns the data.
- Use `TimeZoneCombobox` (`apps/web/src/components/time-zone-combobox.tsx`) for
  all organization and site time zone fields. It wraps `AsyncCombobox` over
  `Intl.supportedValuesOf("timeZone")`, omits UTC offsets from labels, supports
  case-insensitive and `Morocco`/`Maroc` search, pins the current value even
  when absent from the browser list (e.g. `UTC`), and submits the exact IANA
  identifier.
- Use 32px controls in dense rows, 40px controls for standard forms and 44px
  controls for primary operational or touch actions. Use tabular numbers for
  amounts, counts, dates and member numbers in tables and overview widgets.
- Use `apps/web/src/lib/format.ts` for site-local dates and timestamps and for
  MAD amounts in exact minor units. Format a calendar date as a date and
  use the record’s site time zone for timestamps.
- Write every amount as `12 000,00 MAD`, with no-break spaces so it never splits
  over two lines. `formatPrice` takes a plan price such as `12000.00` and
  `formatMad` takes minor units.
  `pnpm lint:standards` refuses a raw price in a workspace screen.
- `apps/web/src/lib/utils.ts` exports `cn()` for merging conditional or supplied
  class names without conflicting Tailwind utilities.
- `apps/web/src/app/globals.css` owns semantic theme tokens and radius.
- Feature components belong outside `components/ui/`. Existing shared components
  such as `actions.tsx` and `text-field.tsx` still have callers. Inspect those
  callers before replacing them; migrate a complete affected journey together.

## Before building a screen

1. Identify the user, task, permitted actions and relevant loading, empty, error,
   denied and success states. Keep existing authorization and retry behavior.
2. Inspect local components, then the official catalog. Compose installed
   components before creating another shared abstraction.
3. Add missing components with the CLI from `apps/web`, reviewing its changes
   to source, dependencies and global CSS before committing:

   ```sh
   cd apps/web
   pnpm dlx shadcn@latest add dialog
   ```

   Setup already exists. Do not rerun `init` or overwrite customized components
   during an ordinary feature task. Use the configured Radix style. Install only
   what the task needs; do not copy component implementations from memory or blogs.
4. Compose the screen with Tailwind layout utilities. Keep screen-specific behavior
   in feature components. Change `components/ui/` only for a shared requirement
   or a verified component defect, and check its callers.

## Visual and interaction rules

- The login form announces “Connexion…” while submitting credentials and
  “Ouverture de votre espace…” during navigation. After the first-time password change
  on `/start`, the browser clears the form and deadline copy, announces
  “Mot de passe modifié. Ouverture de votre espace…” while signing in with the new
  password against the API’s `sessionValidAfter` cutoff (retrying at most once
  when the first token falls in the cutoff second), and enters first-site setup
  or the Dashboard via the same post-sign-in handoff; if automatic sign-in
  fails or the cutoff is absent, it announces “Mot de passe modifié. Connectez-vous
  avec votre nouveau mot de passe.” with a link to `/login`. On password sign-in, the dashboard
  shows a loading shell while the browser checks for a pending staff invitation.
  On the normal streamed single-organization path, the login or bare dashboard
  overview supplies the workspace and permitted sections, or a route, without a
  separate context request; provisioning, non-streamed or unavailable fallback
  paths keep the context bootstrap. The browser renders protected content only
  after the invitation gate and a workspace frame for the signed-in user's
  single organization. The
  workspace navigation, shortcuts, and member search render while the overview
  streams authorized sections. Both
  deadline sections can finish while cash is loading. The two deadline
  previews render before the cash breakdown, and their loading skeletons match
  the final card geometry so late data does not move the search or actions.
  Each section has its own
  loading and failure state. Server-rendered deadlines remain ordered before
  cash; the active production deadline strategy stays sequential because the
  measured off-by-default paired candidate delays the first deadline widget
  (tiny API first-widget p50 102.94→132.24 ms) and loses both widgets on one
  paired timeout. Focused local Playwright checks at clean historical candidate
  revision `d9ff2ffe` passed 7/7 desktop and 7/7 mobile
  delayed-cash/login/order/action/refresh/logout/switch and multi-organization
  cashier-switch cases with one overview per organization, zero control
  geometry delta, and local timing marks within the 100 ms click-feedback and
  500 ms search-ready targets. With the proxy holding the previous organization's
  delayed cash stream across the switch, releasing it dropped all old-tenant
  content, kept focus/value and rounded control geometry stable, and added no
  duplicate overview or dashboard document (the test does not distinguish late
  delivery from a browser-aborted old request). The current branch adds focused
  local browser test source for a slow expired preview that keeps upcoming,
  search focus/value and the primary action usable while preserving geometry
  stability, plus targeted signed-proxy/trace correlation for delayed cash
  under `GYMTRACK_PERF_JOURNEY=1`; these new browser journeys were not executed
  on final HEAD and paired-default browser acceptance is unverified. Hosted
  acceptance is unverified.
  During
  a context outage, the outage screen still detects invitations if credential
  onboarding confirms access is ungated.

- Use semantic classes such as `bg-background`, `text-foreground`, `bg-primary`,
  `text-muted-foreground`, `border-border` and `ring-ring` for new or migrated UI.
  Change theme values in global CSS rather than scattering raw colors, inline
  styles or `!important` overrides. Do not reintroduce raw `slate-*`, `emerald-*`,
  `gray-*` or hex values in components; the theme owns both light and dark.
- Merge conditional or caller-supplied class names with `cn()` from `@/lib/utils`.
- Use `PageHeader` (`components/page-header.tsx`) for a screen's `h1`,
  description and primary actions, and `EmptyState` (`components/empty-state.tsx`)
  for a heading-plus-description empty result. Keep screen-specific layout in the
  screen; these components only encode the repeated, stable meaning.
- Use mobile-first flex/grid layouts and consistent spacing. Keep the main action
  clear; use secondary variants for supporting actions and destructive styling
  for destructive actions. Navigation stays a link; mutation stays a button/form.
- Label inputs, associate inline errors with their fields, and expose pending
  state without false success or duplicate submission. Reuse current validation;
  installing shadcn does not require React Hook Form or Zod.
- A member detail shows a private circular photo or the member's initial. Users with Member update permission at that site choose a JPEG, PNG or WebP picture of up to 25 MB, adjust a square crop by dragging or with labelled sliders, and save. They can also change or remove it. The dialog stays open with a French reason when a save fails. A staff detail shows the account photo to an Owner. The staff account owner edits it on **Mon profil**, reached from the account menu; the personal page is available even without a selected organization.
- Returning from a member profile with Back to Members
  restores the search, site, status and page carried from the Members list.
  Dashboard and Members search accept the displayed member number as well as
  names and phone numbers.
  A Members row shows the name and number, then the phone (or **Sans téléphone**) and
  the site, then the status. The member page shows the number beside the name and
  keeps the email. A site outside the reader's authorized sites is
  **Ancien site autorisé** on both pages.
  A profile opened directly returns to the default Members view.
- Members, Memberships, Plans and Caisse show **Réinitialiser**
  only while the address holds a filter or a search (`_lib/applied-filters.ts`).
  An unavailable list, an invalid filter or a site outside the reader's access keeps
  the action. A role that cannot open the page at all does not get it. Clearing shows the
  complete list and moves the focus to the first filter field. The fields never
  move when the action appears.
- Under 640 px, Échéances and Caisse show each table row as a card with its
  actions (`_components/phone-rows.ts`). The same elements are restyled, so a row
  and its actions exist once. A row carries explicit table roles and a name: the
  member and number, or the amount and date.
- In the Members action row, **Mon code de caisse** opens personal code setup and
  **Nouveau membre et encaissement** opens registration. The registration form uses
  the same setup label when it asks for a cash code.
- The dashboard invites an eligible staff member to set up a cash code when the
  gym requires one and they have none for it; the invitation disappears after
  setup and returns after an Owner reset or a policy change. A refused
  collection names the real cause and next action: a wrong code keeps the draft
  and refocuses the code field, a missing code offers setup in place without
  losing the operation, and a role without the collect grant points to the
  Owner instead of asking for a code. The same applies to an Owner reversal
  whose code was reset after the ledger page loaded: the refusal, not the
  loaded page, decides whether setup is offered.
- Membership details lists up to twelve recent payment periods under
  Règlements for roles that can collect cash or read receipts, so a period due
  today is collectable before Échéances shows it as overdue. Each period opens
  the same checkout dialog as Échéances. `/dashboard/caisse` redirects to the
  cash ledger.
- Échéances CSV export reports an empty export instead of downloading a
  header-only file.
- Date labels use one shared vocabulary across Dashboard, Échéances, CSV export,
  Membership details, registration preview, cash receipts, and shared receipt
  text: **Fin d'abonnement** (last included day),
  **Renouvellement à partir du** (first day a renewal can
  start, shown on registration/renewal receipts only when on or after the site
  collection day and never on late-payment receipts), and
  **Paiement dû le** (day a period should have been paid). Dashboard deadline
  cards use the payment statuses of Échéances (`paymentLabels`).
- **Équipe** shows the team first, then **Code de caisse**. The Owner is left out of the list. Each row is one link to the staff page with the name, role, first two site names (then "+N") and state. The email appears only when the name is missing or shared by two people on the page. A read-only gym shows the list without **Ajouter une personne** and without the cash code change.
- **Ajouter une personne**, in the header and in the empty list, opens the creation form in the shared dialog. Role options are read when the dialog opens. The dialog cannot be closed while an account is being created. A refused field keeps every value and takes the focus.
- The Staff creation form lists the Caissier preset even when there are no custom roles. Review its cashier permissions and choose at least one site before creating the account. The form identifies unavailable permissions and same-name role conflicts.
- Staff details shows organization-wide site access for the protected Owner.
  For other staff accounts, it shows their assigned site names or **Aucun accès à un site**.
  It shows the deactivation date only for a deactivated person.
- Staff and role pages never show an identifier, a permission key, a catalogue version or an unformatted date. The web application gives each permission key its French name and one-sentence explanation in `roles/permission-words.ts`; `permission-words.test.mjs` fails when the API catalogue has a key without them, and the screen then shows the API label. A key that left the catalogue reads "Cette autorisation n’est plus disponible". The role page says nothing about who has the role, because it does not read assignments. The role edit preview links to each affected staff member in a new tab and names their sites.
- After a confirmed staff creation, a success dialog titled **Compte créé** shows the person's name, email, role and sites, with the next step "Cette personne doit se connecter avec le mot de passe temporaire et le changer dans les 72 heures." It never shows a password. The form dialog closes first. Closing the success dialog returns focus to **Ajouter une personne**; **Créer un autre compte** opens an empty form with focus on **Nom**. A refused or uncertain creation keeps the form dialog open, keeps the entered name, email, role and sites, and shows its message with an error or warning style and icon. The role and site choices are restored after React resets the form, because they are controlled fields.
- **Destinataires** offers **Toute l’équipe**, **Sites**, **Rôles** and **Personnes** as stacked choices. Changing the choice keeps the title, the message and each selection. **Personnes** searches active staff by name, shows the email beside the name and keeps the chosen people in a removable list. The form and the review say how many people receive the announcement besides the Owner; the first change in the form starts this count, never the opening of the page. Zero is a warning, except for **Personnes**, which needs one active person, and **Publier** waits until the number is known. The history names the audience and folds a list longer than 10.
- The bell number and its accessible name count unread announcements. Each item says **Non lue** or **Lue** in words, with a dot and a light background for unread; an announcement without tracking shows neither. A short sentence in the bell and the banner tells staff that the Owner sees the readings; Owners do not see it. In the history, each tracked announcement shows "2 / 4 lues" and **Voir les lectures** opens the list below it, inside its own scroll: **Non lue** first, then **Lue** with date and time in Morocco. The names load only on that click. Other texts are "Lectures non suivies" and "Aucun destinataire".
- **Vérifier avant de publier** opens the announcement review; only **Publier** in that dialog publishes. A confirmed result shows "Annonce publiée : <title>" or "Annonce retirée : <title>" above the form and moves the focus to it. The next entry in the form or the next confirmation removes it. An unconfirmed result stays in the dialog, never shows this message, and a retry of the same text publishes once. A refused request says that nothing changed. Cancelling returns the focus to the button that opened the dialog.
- **Voir la modification exacte** opens a dialog "Modifier l’accès de <name> ?" with the role before and after, sites removed, sites added, then **Ne pourra plus** (danger tokens, icon) before **Pourra maintenant** (success tokens, icon). Permission keys are shown with the role editor's catalog labels. The proposal ID and expiry time are not shown. Removing the last site adds "<name> ne verra aucun site tant que vous n’en attribuez pas." An unchanged selection shows "Rien à modifier." without a confirm button. **Annuler**, **Fermer** or Escape keeps the selection and returns focus to **Voir la modification exacte**. Confirming sends only the reviewed proposal once; success changes the dialog to "Accès mis à jour" and leaves a success message on the page. A conflict or expired review closes the dialog and asks for a new preview; an unknown result stays in the dialog without a confirm button and blocks another preview until reload. Deactivation keeps its warning and confirmation steps; its result uses the same success or error style.
- **Créer un rôle** displays catalog task names, availability and prerequisites together.
  Requirements are explained beside the checkbox and never selected automatically.
- Preserve component accessibility props, ARIA relationships, keyboard handling,
  focus visibility and dialog focus restoration. Give icon-only buttons an
  accessible name. Use `lucide-react` icons with consistent sizing, normally
  `size-4`; decorative icons should be hidden from assistive technology.
- Payment and deadline rows use native table semantics at every width. Keep the
  column headers available to assistive technology when rows become mobile cards;
  do not replace native table roles with redundant ARIA roles. Announcement
  readings expand in the page flow so the full list scrolls with the keyboard;
  the load-more control keeps focus while loading and when the last page arrives.
- Use confirmation dialogs for consequential destructive actions. Use inline
  feedback or toasts where appropriate; do not add a toast dependency for every
  successful interaction. Add overlays, tables or form libraries only when needed.
- Keep the one self-hosted typeface ([DESIGN.md](../DESIGN.md#3-typography-rules)). The root layout restores the saved appearance
  before paint, with dark as the initial default. `ThemeSwitch` offers light and
  dark modes and stores the choice in browser local storage, synchronized across
  tabs. Use the semantic surface, foreground and status tokens in
  `globals.css` so forms, dialogs and feedback adapt to both modes.
- Start each popup with `DialogHeader` and end it with `DialogActions`. The
  header keeps the title and close button visible while the content scrolls.
  Pass `closeLabel={null}` only when a stray close is unsafe: the cash and
  reversal popups leave through their own **Annuler** or **Fermer**, which stay
  blocked while a payment is being recorded.
- Build list and detail pages from `dashboard/_components/record-ui.tsx`. A list
  has one filter tray above the rows, and the whole row opens the record. A
  detail page starts with a `PageHeader` that carries the back link and status.
- Wide payment and deadline tables keep their **Actions** column in view with
  `phoneRows.pinned`, so collecting never needs a sideways scroll.
- The Dashboard uses the [focal tokens](../DESIGN.md#focal-tokens). **Résumé de la caisse** shows only today,
  this week and this month; its loading state keeps the loaded height so the lists below do not move. **Détail de la
  caisse** holds **Par encaisseur**, and **Par site** as a cash ticket. Each row leads with
  today's amount and keeps the week and month below it. From 1408 px (`wide:`), late payments, ending memberships and
  ended memberships stand side by side; between 1024 and 1408 px, late payments take the full row above the other two.
- The Dashboard starts with the daily actions: gym name and **Nouveau
  membre et encaissement**, cash-code or gym-status messages, member search, the cash totals, **Paiements en retard**,
  the two membership-end lists, the cash details, then shortcuts and the closed **Votre accès** section. An
  Owner's shortcuts show only below 1024 px, where the sidebar is hidden. Other
  roles see less on this page, so they keep them as large tiles on wide screens.
  With no lists and no cash, **Votre accès** starts open, and a role without any
  page is told to ask the Owner. A new daily list goes beside the deadline lists, never above the
  search. **Paiements en retard** has one card per unpaid period with its payment
  due date, a reminder and a link to the membership, and no collection action.
  It is absent for a role that cannot read billing periods.
- No screen shows a breadcrumb. Pages below a list pass `back` to
  `PageHeader` or `WorkspaceShell`, and that link asks before typed values are lost.
- Every `/dashboard` workspace page shares one `WorkspaceHeader` holding the
  menu button, a compact member search, notification bell (with badge text
  hidden from screen readers so the button's accessible name matches WCAG 2.2
  Label in Name), `ThemeSwitch`, and keyboard-accessible `AccountMenu` (with
  **Changer d’organisation** only when the user belongs to multiple organizations,
  and `POST /logout` closing announcement realtime). The sidebar and mobile
  drawer hold navigation only.
- `dashboard-navigation-model.ts` owns the menu groups: **Au quotidien**,
  **Gestion** and **Administration**. Below 1024 px, `PhoneNavigation` shows up
  to four daily pages the role can open in a bottom bar. It uses the same
  unsaved-changes guard as the menu.
- After a tab return of 60 seconds or more, `SessionCheckScreen` covers the
  workspace while access is checked. The content is hidden from the first
  instant and the cover stays blank for 400 ms, so a quick check shows no text.
  Then it shows **Vérification de votre accès…**; after 8 seconds or a failed
  check it adds **Réessayer**. **Vous êtes hors connexion.** appears at once.
  The screen shows no name, gym or page data, and announces each state once.
  When access is confirmed, the open dialog, typed values, scroll position and
  focus are the same as before (`lib/ui/view-position.ts`).
- When the desktop sidebar is collapsed, each icon shows its page name beside
  it on pointer hover and keyboard focus (dismissed by `Escape`, leaving or
  selecting). Screen readers hear the name once; the expanded sidebar and the
  phone menu are unchanged.

### Session end warning

- Sessions end one hour after the last recorded activity and after 8 hours in
  any case ([limits and timing](agents/architecture.md#session-expiry)). Two
  minutes before the end, `SessionExpiryGuard` opens an alert dialog over the
  current page, which stays mounted with its typed values.
- After inactivity it asks **Êtes-vous toujours là ?** and offers **Rester
  connecté** or **Se déconnecter**. Moving the mouse or typing elsewhere does
  not close it. A failed extension keeps the dialog open with a reason.
- Before the 8-hour end it says **Votre session se termine bientôt**, asks the
  person to save their work, and offers **J’ai compris**. That end cannot be
  postponed.
- At the end the page content is removed before anything else is painted,
  **Votre session est terminée** covers the screen, and the normal logout runs.
  Offline, the cover stays until the connection returns. The same check runs
  when a tab is shown again, a computer wakes up or a page returns from the
  browser history. Extending or ending the session applies to every open tab.
- When the limits are unknown and the server does not answer, **Votre session
  n’a pas pu être vérifiée** covers the page with **Réessayer** and **Se
  déconnecter**. The page returns after a successful check. An outage alone
  never signs the person out.
- Admin pages show the same dialog in English.

## Vercel UI SDK pilot

`@ui-sdk/react` and `@ui-sdk/core` are approved for behaviours that the installed
shadcn/Radix controls do not provide cleanly. The asynchronous membership member
picker and cash-ledger collector picker use these headless controls. Style them
with the same semantic tokens and keep their CSS and additional component
libraries out of the app. Compare any further proposed use against the installed
shadcn/Radix component first, and keep server authorization and any Server Action
contract in the existing request path.

The cash ledger identifies the original collector by an authorized display name
or role, including Owners, with an unknown-author fallback. The collector filter
uses the same labels and includes deactivated accounts.
Returning to the first ledger page keeps the active filters and shows the
latest matching payments, including those recorded while browsing older pages.
The Caisse date shortcuts apply the complete filter row immediately and mark the
applied period. Dates entered by hand and other filter edits wait for **Appliquer
les filtres**; a message makes that pending state clear. The period above the
ledger and its empty state describe the applied dates, including on a shared URL.

The cash-ledger collector picker cancels a superseded search through the web
route to the API fetch. The picker displays results for the current search and
keeps the existing error and retry state for a failed current request.

In Add membership, a blank plan search with no active results prompts the Owner
to manage plans and asks other staff to contact an Owner. A search with no matches
offers **Effacer la recherche**, which keeps the dialog, selected site and member search.
A plan load failure uses the membership error state.

In Add and Edit plan, **Devise** is rendered as a fixed disabled MAD field with a
muted dashed surface, full-contrast text in both themes, Tab skipping from Price
to Status, and the explanation "Tous les prix sont en dirhams marocains (MAD)." The
server ignores any submitted currency and always saves MAD. Creating a plan
redirects with `RedirectType.replace` to the unfiltered plans list of the same
organization (`?organization=…&created=…`) so Browser Back never reopens the
finished form. When `created` matches a plan in the loaded organization list, a
focused `role="status"` confirmation banner (`Alert` with semantic success
tokens) is shown above the filters and `created` is removed from the address
with `window.history.replaceState` so a refresh does not repeat it. Editing a
plan still returns to its details page.

## Design context and optional Impeccable workflow

Root [PRODUCT.md](../PRODUCT.md) and [DESIGN.md](../DESIGN.md) summarize
Gymtrack's product scope, semantic tokens, typography, component styling, and
guardrails for design reviews. To use the optional
[Impeccable](https://github.com/pbakaus/impeccable) design review skills locally
without committing its generated vendor bundles or modifying `package.json`:

```sh
npx impeccable install --providers=codex,claude,gemini,antigravity --scope=project --no-hooks --yes
```

Installed Impeccable skill bundles are gitignored (shared repo skills live in `.agents/skills/`). Keep root `PRODUCT.md` and
`DESIGN.md` as the source of truth rather than overwriting them with generated
templates, and keep `pnpm lint:standards` green on all UI edits.

## Verify and hand off

Follow [focused checks](agents/testing.md#changed-test-runner-and-focused-checks) and the
[shipping gate](ci-cd.md), rather than duplicating their rules
here. For a changed journey, verify narrow and wide layouts, keyboard operation,
labels/focus, pending and failure behavior, and each theme the journey supports.
Record checks not run, including browser or shared-DEV acceptance. A successful
build does not prove accessibility or a working authenticated journey.
